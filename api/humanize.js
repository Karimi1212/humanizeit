export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const ip = req.headers['x-forwarded-for'] || 'unknown';
  const now = Date.now();
  if (!global.rateLimit) global.rateLimit = {};
  if (!global.rateLimit[ip]) global.rateLimit[ip] = { count: 0, start: now };
  if (now - global.rateLimit[ip].start > 60000) global.rateLimit[ip] = { count: 0, start: now };
  global.rateLimit[ip].count++;
  if (global.rateLimit[ip].count > 10) return res.status(429).json({ error: 'Too many requests. Wait 1 minute.' });

  const { text, mode } = req.body;
  if (!text) return res.status(400).json({ error: 'No text provided' });

  const system = `You are an expert human writer. Rewrite AI-generated text to sound completely natural and human. Keep ALL meaning. Use contractions. Remove robotic phrases. Output ONLY the rewritten text.`;

  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: 'claude-haiku-4-5-20251001', max_tokens: 1024, system, messages: [{ role: 'user', content: `Rewrite:\n\n${text}` }] })
    });
    const data = await r.json();
    if (data.content?.[0]?.text) return res.status(200).json({ result: data.content[0].text });
    return res.status(500).json({ error: 'AI error' });
  } catch(e) {
    return res.status(500).json({ error: 'Server error' });
  }
}
