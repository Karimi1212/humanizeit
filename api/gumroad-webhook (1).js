// api/gumroad-webhook.js
// This file goes in your GitHub at: api/gumroad-webhook.js
// It listens for payments from Gumroad and upgrades users to Pro

import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

export default async function handler(req, res) {
  // Only allow POST requests
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const data = req.body;

    // Security: check the seller_id matches your Gumroad account
    const YOUR_GUMROAD_SELLER_ID = process.env.GUMROAD_SELLER_ID;

    if (data.seller_id !== YOUR_GUMROAD_SELLER_ID) {
      console.log('Invalid seller_id:', data.seller_id);
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const email = data.email;

    if (!email) {
      return res.status(400).json({ error: 'No email in webhook data' });
    }

    // ✅ CASE 1: Successful sale → upgrade to Pro
    if (data.sale_id && !data.refunded && !data.subscription_ended_at) {
      const { error } = await supabase
        .from('profiles')
        .update({ plan: 'pro' })
        .eq('email', email);

      if (error) {
        console.error('Supabase update error:', error);
        return res.status(500).json({ error: 'Failed to upgrade user' });
      }

      console.log(`✅ Upgraded ${email} to Pro`);
      return res.status(200).json({ success: true, message: `Upgraded ${email} to Pro` });
    }

    // ❌ CASE 2: Refund → downgrade to Free
    if (data.refunded) {
      const { error } = await supabase
        .from('profiles')
        .update({ plan: 'free' })
        .eq('email', email);

      if (error) {
        console.error('Supabase downgrade error:', error);
        return res.status(500).json({ error: 'Failed to downgrade user' });
      }

      console.log(`⬇️ Downgraded ${email} to Free (refund)`);
      return res.status(200).json({ success: true, message: `Downgraded ${email} to Free (refund)` });
    }

    // ❌ CASE 3: Subscription cancelled or ended → downgrade to Free
    // This fires when someone cancels their $9/month subscription
    if (data.subscription_ended_at || data.cancelled) {
      const { error } = await supabase
        .from('profiles')
        .update({ plan: 'free' })
        .eq('email', email);

      if (error) {
        console.error('Supabase downgrade error:', error);
        return res.status(500).json({ error: 'Failed to downgrade user' });
      }

      console.log(`⬇️ Downgraded ${email} to Free (subscription ended/cancelled)`);
      return res.status(200).json({ success: true, message: `Downgraded ${email} to Free (subscription ended)` });
    }

    // For any other webhook events, just acknowledge
    return res.status(200).json({ success: true, message: 'Event received' });

  } catch (err) {
    console.error('Webhook error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
}
