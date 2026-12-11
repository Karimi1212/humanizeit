import admin from 'firebase-admin';

if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert({
      projectId: process.env.FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n')
    })
  });
}
const db = admin.firestore();

if (!global.rateLimit) global.rateLimit = {};

function checkRate(ip) {
  const now = Date.now();
  if (!global.rateLimit[ip] || now - global.rateLimit[ip].start > 60000) {
    global.rateLimit[ip] = { count: 1, start: now };
    return true;
  }
  if (global.rateLimit[ip].count >= 10) return false;
  global.rateLimit[ip].count++;
  return true;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const ip = req.headers['x-forwarded-for']?.split(',')[0] || 'unknown';
  if (!checkRate(ip)) return res.status(429).json({ error: 'Too many requests. Wait 1 minute.', rateLimited: true });

  const { text, mode } = req.body;
  if (!text) return res.status(400).json({ error: 'No text provided' });
  const clean = text.replace(/<[^>]*>/g, '').trim();
  if (!clean) return res.status(400).json({ error: 'Invalid text' });
  const words = clean.split(/\s+/).filter(Boolean).length;

  const token = req.headers.authorization?.replace('Bearer ', '');
  let isPro = false;

  if (token) {
    try {
      const decoded = await admin.auth().verifyIdToken(token);
      const userId = decoded.uid;
      const profileRef = db.collection('profiles').doc(userId);
      const snap = await profileRef.get();

      if (snap.exists) {
        const profile = snap.data();
        isPro = profile.plan === 'pro';
        const today = new Date().toISOString().split('T')[0];
        const isNewDay = profile.last_request_date !== today;
        const todayCount = isNewDay ? 0 : (profile.requests_today || 0);
        if (!isPro && todayCount >= 5) return res.status(429).json({ error: 'Daily limit reached! Upgrade to Pro.', limitReached: true });
        if (!isPro && words > 500) return res.status(400).json({ error: 'Free plan: max 500 words.' });
        await profileRef.update({ requests_today: todayCount + 1, last_request_date: today });
      } else {
        /* No profile yet (shouldn't normally happen) — create a default free one */
        await profileRef.set({
          email: decoded.email || '',
          plan: 'free',
          is_pro: false,
          requests_today: 1,
          last_request_date: new Date().toISOString().split('T')[0],
          created_at: admin.firestore.FieldValue.serverTimestamp()
        });
      }
    } catch (e) { console.error('Auth error:', e); }
  } else {
    if (words > 300) return res.status(400).json({ error: 'Sign up free for up to 500 words!' });
  }

  const modes = { standard: "Rewrite naturally.", academic: "Rewrite scholarly.", casual: "Rewrite casually.", formal: "Rewrite formally.", creative: "Rewrite creatively." };
  const system = `You are an expert human writer. Rewrite AI text to sound completely natural. Keep ALL meaning. Use contractions. Remove robotic phrases. Output ONLY the rewritten text. ${modes[mode] || modes.standard}`;

  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: 'claude-haiku-4-5-20251001', max_tokens: 1024, system, messages: [{ role: 'user', content: `Rewrite:\n\n${clean}` }] })
    });
    const data = await r.json();
    if (data.content?.[0]?.text) return res.status(200).json({ result: data.content[0].text });
    return res.status(500).json({ error: 'AI error' });
  } catch(e) {
    return res.status(500).json({ error: 'Server error' });
  }
}
