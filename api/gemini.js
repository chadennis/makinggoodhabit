const DEFAULT_FAMILY_SYSTEM_INSTRUCTION =
  "명호(아빠, 남성, 1987년생), 현정(엄마, 여성, 1983년생), 수인(아들, 남성, 2017년생, 초등학생), 은수(딸, 여성, 2021년생, 어린이집)로 구성된 4인 가족이다. 수인이는 아들이므로 '공주' 같은 여성형 호칭이나 표현을 절대 쓰지 말고, 은수만 딸이다.";

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'GEMINI_API_KEY가 Vercel 환경 변수에 설정되지 않았습니다.' });
  }

  try {
    const { prompt, systemInstruction } = req.body || {};
    if (!prompt) {
      return res.status(400).json({ error: '프롬프트가 비어 있습니다.' });
    }

    const finalSystemInstruction =
      typeof systemInstruction === 'string' && systemInstruction.trim()
        ? systemInstruction.trim().slice(0, 1200)
        : DEFAULT_FAMILY_SYSTEM_INSTRUCTION;

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: finalSystemInstruction }] },
          contents: [{ parts: [{ text: prompt }] }]
        })
      }
    );

    const data = await response.json();
    if (!response.ok) {
      return res.status(response.status).json({ error: data.error?.message || 'Gemini API 오류' });
    }

    const text = data.candidates?.[0]?.content?.parts?.[0]?.text || '응답을 생성하지 못했습니다.';
    return res.status(200).json({ text });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
}
