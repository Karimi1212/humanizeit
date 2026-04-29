// api/gumroad-webhook.js
import { createClient } from '@supabase/supabase-js';
import crypto from 'crypto';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

// Verify the request actually came from Gumroad
function verifyGumroadSignature(req) {
  const signature = req.headers['x-gumroad-signature'];
  if (!signature) return false;

  const secret = process.env.GUMROAD_SECRET;
  if (!secret) return false;

  // Gumroad signs the raw body with HMAC-SHA256
  const rawBody = JSON.stringify(req.body);
  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(rawBody)
    .digest('hex');

  // Use timingSafeEqual to prevent timing attacks
  try {
    return crypto.timingSafeEqual(
      Buffer.from(signature),
      Buffer.from(expectedSig)
    );
  } catch {
    return false;
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // ── Signature verification ──
  const sigValid = verifyGumroadSignature(req);
  if (!sigValid) {
    console.warn('⚠️ Invalid Gumroad signature — possible fake request');
    return res.status(401).json({ error: 'Unauthorized' });
  }

  // ── Seller ID check (double verification) ──
  const data = req.body;
  if (data.seller_id !== process.env.GUMROAD_SELLER_ID) {
    console.warn('⚠️ Invalid seller_id:', data.seller_id);
    return res.status(401).json({ error: 'Unauthorized' });
  }

  // ── Email check ──
  const email = data.email;
  if (!email) {
    return res.status(400).json({ error: 'No email in webhook data' });
  }

  try {
    // ✅ CASE 1: Successful sale → upgrade to Pro
    if (data.sale_id && !data.refunded && !data.subscription_ended_at) {
      const { error } = await supabase
        .from('profiles')
        .update({ plan: 'pro', is_pro: true })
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
        .update({ plan: 'free', is_pro: false })
        .eq('email', email);

      if (error) {
        console.error('Supabase downgrade error:', error);
        return res.status(500).json({ error: 'Failed to downgrade user' });
      }
      console.log(`⬇️ Downgraded ${email} to Free (refund)`);
      return res.status(200).json({ success: true, message: `Downgraded ${email} to Free (refund)` });
    }

    // ❌ CASE 3: Subscription cancelled or ended → downgrade to Free
    if (data.subscription_ended_at || data.cancelled) {
      const { error } = await supabase
        .from('profiles')
        .update({ plan: 'free', is_pro: false })
        .eq('email', email);

      if (error) {
        console.error('Supabase downgrade error:', error);
        return res.status(500).json({ error: 'Failed to downgrade user' });
      }
      console.log(`⬇️ Downgraded ${email} to Free (subscription ended/cancelled)`);
      return res.status(200).json({ success: true, message: `Downgraded ${email} to Free` });
    }

    // Any other webhook event — just acknowledge
    return res.status(200).json({ success: true, message: 'Event received' });

  } catch (err) {
    console.error('Webhook error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
}
