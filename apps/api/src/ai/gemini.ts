// Gemini Flash through Cloudflare AI Gateway.
//
// `AI_GATEWAY_BASE_URL` is the gateway's google-ai-studio endpoint:
//   https://gateway.ai.cloudflare.com/v1/<account_id>/<gateway>/google-ai-studio
// The path below is the Google Generative Language API path the gateway proxies.
//
// Deliberately dependency-free: one fetch, one narrow parse. If the response
// does not have the shape we expect we return null and the caller falls back to
// the rule softener — see softener.ts.

const REQUEST_TIMEOUT_MS = 4000;

const SYSTEM_INSTRUCTION = [
  '你是一個中文貼文的「降溫器」。使用者會給你一段可能帶有火藥味的貼文。',
  '請把它改寫成語氣柔和、不引戰、台灣人日常口語的版本。',
  '規則：',
  '1. 保留原本想表達的意思與事實，不要新增任何原文沒有的資訊、數字、地點或評價。',
  '2. 移除人身攻擊、政治對立、性別對立、情緒勒索的用詞。',
  '3. 不要連續使用兩個以上的驚嘆號。',
  '4. 只輸出改寫後的貼文本身，不要解釋，不要加引號，不要加前綴。',
  '5. 如果原文已經很平和，就原樣輸出。',
].join('\n');

export interface GeminiRewriteInput {
  base: string;
  apiKey: string;
  model: string;
  text: string;
}

interface GeminiResponse {
  candidates?: { content?: { parts?: { text?: string }[] } }[];
}

/** Returns the rewritten text, or `null` if the call failed or came back empty. */
export async function geminiRewrite({
  base,
  apiKey,
  model,
  text,
}: GeminiRewriteInput): Promise<string | null> {
  const url = `${base.replace(/\/+$/, '')}/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
      contents: [{ role: 'user', parts: [{ text }] }],
      generationConfig: {
        // Zero, not "low": the most literal rewrite is the one least likely to
        // drift from what the author meant. Preview-equals-stored does not rely
        // on this any more — publishing adopts this exact output through the
        // signed soften token instead of calling the model again, because even
        // at 0 a model is not a guarantee of the same words twice.
        temperature: 0,
        maxOutputTokens: 512,
        responseMimeType: 'text/plain',
      },
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) return null;

  const body = (await response.json()) as GeminiResponse;
  const rewritten = body.candidates?.[0]?.content?.parts?.[0]?.text;
  return typeof rewritten === 'string' && rewritten.trim() ? rewritten : null;
}
