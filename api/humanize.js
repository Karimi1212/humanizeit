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

/* ─── Plan limits — the ONE place they are defined ───────────────────────────
   The website reads these through { action: 'status' }, so the page, the FAQ
   copy and the server can no longer disagree.
   anon = signed out. Its daily count is kept in the visitor's browser (we do not
          store anything about anonymous visitors); the server enforces the word cap
          and a per-minute rate limit.
   free = signed-in free account, counted on the server (Firestore).
   pro  = paid plan: no daily limit.
   dailyLimit: null means unlimited. */
const PLANS = {
  anon: { label: 'Free', maxWords: 300,  dailyLimit: 3 },
  free: { label: 'Free', maxWords: 500,  dailyLimit: 5 },
  pro:  { label: 'Pro',  maxWords: 2000, dailyLimit: null }
};

const todayUTC = () => new Date().toISOString().split('T')[0];

/* Verifies the login token and loads (or creates) the user's profile.
   Throws if the token is invalid or expired. */
async function resolveUser(token) {
  const decoded = await admin.auth().verifyIdToken(token);
  const ref = db.collection('profiles').doc(decoded.uid);
  const snap = await ref.get();
  let profile;
  if (snap.exists) {
    profile = snap.data();
  } else {
    profile = {
      email: decoded.email || '',
      plan: 'free',
      is_pro: false,
      requests_today: 0,
      last_request_date: '',
      created_at: admin.firestore.FieldValue.serverTimestamp()
    };
    await ref.set(profile);
  }
  const day = todayUTC();
  const used = profile.last_request_date === day ? (profile.requests_today || 0) : 0;
  return { kind: profile.plan === 'pro' ? 'pro' : 'free', ref, used, day };
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const body = req.body || {};
  const token = req.headers.authorization?.replace('Bearer ', '');

  /* A token that is present but invalid is rejected — it must never skip the limits. */
  let user = null;
  if (token) {
    try {
      user = await resolveUser(token);
    } catch (e) {
      console.error('Auth error:', e);
      return res.status(401).json({ error: 'Your session has expired. Please sign in again.', authError: true });
    }
  }
  const kind = user ? user.kind : 'anon';
  const plan = PLANS[kind];

  /* The page asks for its limits when it loads. This does not use up a request. */
  if (body.action === 'status') {
    return res.status(200).json({
      plan: kind,
      label: plan.label,
      maxWords: plan.maxWords,
      dailyLimit: plan.dailyLimit,
      used: user ? user.used : null,
      limits: PLANS
    });
  }

  const ip = req.headers['x-forwarded-for']?.split(',')[0] || 'unknown';
  if (!checkRate(ip)) return res.status(429).json({ error: 'Too many requests. Wait 1 minute.', rateLimited: true });

  const { text, mode } = body;
  if (!text) return res.status(400).json({ error: 'No text provided' });
  const clean = String(text).replace(/<[^>]*>/g, '').trim();
  if (!clean) return res.status(400).json({ error: 'Invalid text' });
  const words = clean.split(/\s+/).filter(Boolean).length;

  if (words > plan.maxWords) {
    const error = kind === 'anon'
      ? `Without an account the limit is ${plan.maxWords} words. Sign in free for up to ${PLANS.free.maxWords}.`
      : `Your plan allows up to ${plan.maxWords} words per request.`;
    return res.status(400).json({ error, maxWords: plan.maxWords });
  }

  if (user && plan.dailyLimit !== null && user.used >= plan.dailyLimit) {
    return res.status(429).json({
      error: 'Daily limit reached! Upgrade to Pro.',
      limitReached: true,
      used: user.used,
      dailyLimit: plan.dailyLimit
    });
  }

  const modes = { standard: "Rewrite naturally.", academic: "Rewrite scholarly.", casual: "Rewrite casually.", formal: "Rewrite formally.", creative: "Rewrite creatively." };
  const system = `You are an expert human writer. Rewrite AI text to sound completely natural. Keep ALL meaning. Use contractions. Remove robotic phrases. Output ONLY the rewritten text. ${modes[mode] || modes.standard}`;

  /* Room for the rewrite scales with the input (about 2 tokens per word plus headroom),
     so long Pro texts are no longer cut off at a fixed 1,024 tokens. */
  const maxTokens = Math.min(4096, Math.ceil(words * 2) + 256);

  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: 'claude-haiku-4-5-20251001', max_tokens: maxTokens, system, messages: [{ role: 'user', content: `Rewrite:\n\n${clean}` }] })
    });
    const data = await r.json();
    const out = data.content?.[0]?.text;
    if (!out) return res.status(500).json({ error: 'AI error' });

    /* Count the use only after it succeeded, so a failed request never costs a use. */
    let used = null;
    if (user) {
      used = user.used + 1;
      try {
        await user.ref.update({ requests_today: used, last_request_date: user.day });
      } catch (e) { console.error('Usage update failed:', e); }
    }

    return res.status(200).json({
      result: out,
      plan: kind,
      used,
      dailyLimit: plan.dailyLimit,
      truncated: data.stop_reason === 'max_tokens'
    });
  } catch (e) {
    return res.status(500).json({ error: 'Server error' });
  }
}
