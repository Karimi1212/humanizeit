import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

// Rate limiter - max 10 requests per IP per minute
const rateLimitMap = new Map();

function checkRateLimit(ip) {
  const now = Date.now();
  const windowMs = 60 * 1000;
  const maxRequests = 10;

  if (!rateLimitMap.has(ip)) {
    rateLimitMap.set(ip, { count: 1, start: now });
    return true;
  }

  const data = rateLimitMap.get(ip);

  if (now - data.start > windowMs) {
    rateLimitMap.set(ip, { count: 1, start: now });
    return true;
  }

  if (data.count >= maxRequests) return false;

  data.count++;
  return true;
}

// Clean memory every 5 minutes
setInterval(() => {
  const now = Date.now();
  for (const [ip, data] of rateLimitMap.entries()) {
    if (now - data.start > 60 * 1000) rateLimitMap.delete(ip);
  }
}, 5 * 60 * 1000);

const modePrompts = {
  standard: "Rewrite naturally and human with varied sentence lengths.",
  academic: "Rewrite in scholarly human tone, remove robotic patterns.",
  casual: "Rewrite casually and friendly like texting a smart friend.",
  formal: "Rewrite formally and professionally.",
  creative: "Rewrite creatively with vivid language and flow."
};

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  // Rate limiting
  const ip = req.headers['x-forwarded-for']?.split(',')[0] || req.socket.remoteAddress || 'unknown';
  if (!checkRateLimit(ip)) {
    return res.status(429).json({
      error: 'Too many requests. Please wait 1 minute and try again.',
      rateLimited: true
    });
  }

  const { text, mode } = req.body;
  if (!text) return res.status(400).json({ error: 'No text provided' });

  // Sanitize - remove HTML tags
  const cleanText = text.replace(/<[^>]*>/g, '').trim();
  if (!cleanText) return res.status(400).json({ error: 'Invalid text' });
  if (cleanText.length > 15000) return res.status(400).json({ error: 'Text too long' });

  const words = cleanText.split(/\s+/).filter(Boolean).length;

  // Check auth
  const token = req.headers.authorization?.replace('Bearer ', '');
  let isPro = false;
  let userId = null;

  if (token) {
    try {
      const { data: { user } } = await supabase.auth.getUser(token);
      if (user) {
        userId = user.id;
        const { data: profile } = await supabase
          .from('profiles')
          .select('*')
          .eq('id', userId)
          .single();

        if (profile) {
          isPro = profile.plan === 'pro';
          const today = new Date().toISOString().split('T')[0];
          const isNewDay = profile.last_request_date !== today;

          if (isNewDay) {
            await supabase.from('profiles').update({
              requests_today: 0,
              last_request_date: today
            }).eq('id', userId);
            profile.requests_today = 0;
          }

          if (!isPro && profile.requests_today >= 5) {
            return res.status(429).json({
              error: 'Daily limit reached! Upgrade to Pro for unlimited requests.',
              limitReached: true
            });
          }

          if (!isPro && words > 500) {
            return res.status(400).json({ error: 'Free plan: max 500 words. Upgrade to Pro for 2000 words.' });
          }

          await supabase.from('profiles').update({
            requests_today: (isNewDay ? 1 : profile.requests_today + 1)
          }).eq('id', userId);
        }
      }
    } catch(e) {
      console.error('Auth error:', e);
    }
  } else {
    // Guest limit
    if (words > 300) {
      return res.status(400).json({ error: 'Sign up free to humanize up to 500 words!' });
    }
  }

  const system = `You are an expert human writer. Rewrite AI-generated text so it sounds completely natural and human.
RULES: Keep ALL meaning. Use varied sentence lengths. Use contractions (don't, it's, you'll). Remove: "It is important to note", "Furthermore", "Moreover", "In conclusion", "It is worth mentioning", "Notably", "Additionally", "In today's world", "Delve into". Output ONLY the rewritten text — no preamble.
${modePrompts[mode] || modePrompts.standard}`;

  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 1024,
        system,
        messages: [{ role: 'user', content: `Rewrite:\n\n${cleanText}` }]
      })
    });

    const data = await r.json();
    if (data.content?.[0]?.text) {
      return res.status(200).json({ result: data.content[0].text });
    }
    return res.status(500).json({ error: 'AI error. Please try again.' });
  } catch(e) {
    return res.status(500).json({ error: 'Server error. Please try again.' });
  }
}
