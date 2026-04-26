export default async function handler(req, res) {
  // Allow requests from your website only
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { text, mode } = req.body;

  if (!text) return res.status(400).json({ error: 'No text provided' });
  if (text.split(/\s+/).filter(Boolean).length > 500) {
    return res.status(400).json({ error: 'Text exceeds 500 words limit' });
  }

  const modePrompts = {
    standard: "Rewrite this AI-generated text to sound natural and human. Use varied sentence lengths, contractions, and conversational flow. Remove all robotic filler phrases.",
    academic: "Rewrite this AI-generated text to sound like a knowledgeable human academic. Keep scholarly tone but remove robotic patterns. Sound thoughtful and genuine.",
    casual: "Rewrite this in a very casual, friendly, conversational tone. Like texting a smart friend. Short punchy sentences, contractions, informal but clear.",
    formal: "Rewrite this in a polished, professional, formal tone. Like a senior expert writing a report. Sophisticated but not robotic.",
    creative: "Rewrite this with creative flair. Vivid language, unique expressions, rhythm and flow. Make it memorable while keeping the original meaning."
  };

  const systemPrompt = `You are an expert human writer. Rewrite AI-generated text so it sounds completely natural and human.

RULES:
- Keep ALL original meaning and facts
- Use varied sentence lengths
- Use natural contractions (don't, it's, you'll, we've)
- REMOVE: "It is important to note", "Furthermore", "Moreover", "In conclusion", "It is worth mentioning", "In today's world", "Delve into", "It is essential to", "Notably", "Additionally"
- Never add preamble — output the rewritten text directly

${modePrompts[mode] || modePrompts.standard}`;

  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 1024,
        system: systemPrompt,
        messages: [{ role: 'user', content: `Rewrite this:\n\n${text}` }]
      })
    });

    const data = await response.json();

    if (data.content?.[0]?.text) {
      return res.status(200).json({ result: data.content[0].text });
    } else {
      return res.status(500).json({ error: 'AI error. Please try again.' });
    }
  } catch (error) {
    return res.status(500).json({ error: 'Server error. Please try again.' });
  }
}
