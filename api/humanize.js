import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { text, mode } = req.body;
  if (!text) return res.status(400).json({ error: 'No text provided' });

  const words = text.trim().split(/\s+/).filter(Boolean).length;

  // Check auth token
  const token = req.headers.authorization?.replace('Bearer ', '');
  let userId = null;
  let isPro = false;

  if (token) {
    const { data: { user } } = await supabase.auth.getUser(token);
    if (user) {
      userId = user.id;
      // Get user profile
      const { data: profile } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', userId)
        .single();

      if (profile) {
        isPro = profile.plan === 'pro';
        const today = new Date().toISOString().split('T')[0];
        const isNewDay = profile.last_request_date !== today;

        // Reset daily count if new day
        if (isNewDay) {
          await supabase.from('profiles').update({
            requests_today: 0,
            last_request_date: today
          }).eq('id', userId);
          profile.requests_today = 0;
        }

        // Check limits
        if (!isPro && profile.requests_today >= 5) {
          return res.status(429).json({ 
            error: 'Daily limit reached! Upgrade to Pro for unlimited requests.',
            limitReached: true
          });
        }

        if (!isPro && words > 500) {
          return res.status(400).json({ error: 'Free plan: max 500 words. Upgrade to Pro for 2000 words.' });
        }

        // Increment usage
        await supabase.from('profiles').update({
          requests_today: (isNewDay ? 0 : profile.requests_today) + 1
        }).eq('id', userId);
      }
    }
  } else {
    // Guest user limits
    if (words > 300) {
      return res.status(400).json({ error: 'Sign up free to humanize up to 500 words!' });
    }
  }

  const modePrompts = {
    standard: "Rewrite naturally and human with varied sentence lengths.",
    academic: "Rewrite in scholarly human tone, remove robotic patterns.",
    casual: "Rewrite casually and friendly like texting a smart friend.",
    formal: "Rewrite formally and professionally.",
    creative: "Rewrite creatively with vivid language and flow."
  };

  const system = `You are an expert human writer. Rewrite AI-generated text so it sounds completely natural and human.
RULES: Keep ALL meaning. Use varied sentence lengths. Use contractions. Remove: "It is important to note", "Furthermore", "Moreover", "In conclusion", "It is worth mentioning", "Notably", "Additionally", "In today's world", "Delve into". Output ONLY the rewritten text — no preamble.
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
        messages: [{ role: 'user', content: `Rewrite:\n\n${text}` }]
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
