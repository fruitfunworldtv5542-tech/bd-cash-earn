import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { action, user_id, username, first_name, referred_by, method, wallet_address, amount } = req.body;

  if (!user_id) {
    return res.status(400).json({ error: 'User ID প্রয়োজন।' });
  }

  try {
    // ১. সেটিংস লোড করা
    const { data: settings, error: setErr } = await supabase
      .from('settings')
      .select('*')
      .eq('id', 1)
      .single();

    if (setErr || !settings) {
      return res.status(500).json({ error: 'সেটিংস লোড করা যায়নি।' });
    }

    const today = new Date().toISOString().split('T')[0];

    // ২. ইউজার ডাটা আনা বা নতুন ইউজার তৈরি করা
    if (action === 'init') {
      let { data: user } = await supabase
        .from('users')
        .select('*')
        .eq('id', user_id)
        .single();

      if (!user) {
        const refId = referred_by && String(referred_by) !== String(user_id) ? Number(referred_by) : null;
        const { data: newUser, error: insertErr } = await supabase
          .from('users')
          .insert([{
            id: user_id,
            username: username || '',
            first_name: first_name || 'User',
            referred_by: refId,
            last_ad_date: today
          }])
          .select()
          .single();

        if (insertErr) throw insertErr;
        user = newUser;

        // রেফারেল বোনাস যোগ করা
        if (refId) {
          const { data: referrer } = await supabase
            .from('users')
            .select('balance, referral_count')
            .eq('id', refId)
            .single();

          if (referrer) {
            await supabase
              .from('users')
              .update({
                balance: Number(referrer.balance) + Number(settings.referral_bonus),
                referral_count: Number(referrer.referral_count) + 1
              })
              .eq('id', refId);
          }
        }
      } else if (user.last_ad_date !== today) {
        // নতুন দিন হলে আজকের অ্যাড কাউন্ট ০ করা
        const { data: updated } = await supabase
          .from('users')
          .update({ ads_watched_today: 0, last_ad_date: today })
          .eq('id', user_id)
          .select()
          .single();
        if (updated) user = updated;
      }

      return res.status(200).json({ user, settings });
    }

    // ৩. অ্যাড দেখে আয় করা
    if (action === 'watch_ad') {
      const { data: user } = await supabase
        .from('users')
        .select('*')
        .eq('id', user_id)
        .single();

      if (!user) return res.status(404).json({ error: 'ইউজার পাওয়া যায়নি।' });

      const currentAds = user.last_ad_date === today ? Number(user.ads_watched_today) : 0;
      if (currentAds >= Number(settings.daily_ad_limit)) {
        return res.status(400).json({ error: 'আজকের অ্যাড দেখার লিমিট শেষ হয়েছে!' });
      }

      const newBalance = Number(user.balance) + Number(settings.ad_reward);
      const newAdsToday = currentAds + 1;

      await supabase
        .from('users')
        .update({
          balance: newBalance,
          ads_watched_today: newAdsToday,
          total_ads_watched: Number(user.total_ads_watched) + 1,
          last_ad_date: today
        })
        .eq('id', user_id);

      return res.status(200).json({ balance: newBalance, ads_watched_today: newAdsToday });
    }

    // ৪. টাকা উত্তোলন (Withdraw)
    if (action === 'withdraw') {
      const withdrawAmount = Number(amount);
      if (isNaN(withdrawAmount) || withdrawAmount < Number(settings.min_withdraw)) {
        return res.status(400).json({ error: `সর্বনিম্ন উত্তোলন $${settings.min_withdraw}` });
      }

      const { data: user } = await supabase
        .from('users')
        .select('balance')
        .eq('id', user_id)
        .single();

      if (!user || Number(user.balance) < withdrawAmount) {
        return res.status(400).json({ error: 'আপনার পর্যাপ্ত ব্যালেন্স নেই!' });
      }

      const newBalance = Number(user.balance) - withdrawAmount;

      await supabase.from('withdrawals').insert([{
        user_id,
        method,
        wallet_address,
        amount: withdrawAmount,
        status: 'pending'
      }]);

      await supabase
        .from('users')
        .update({ balance: newBalance })
        .eq('id', user_id);

      return res.status(200).json({ balance: newBalance });
    }

    return res.status(400).json({ error: 'Invalid action' });
  } catch (err) {
    return res.status(500).json({ error: 'সার্ভার এরর: ' + err.message });
  }
}
