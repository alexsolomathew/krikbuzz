export interface GenerateOptions {
  maxTokens?: number;
  json?: boolean;
  timeoutMs?: number;
}

export interface AIClient {
  generateText(system: string, user: string, opts?: GenerateOptions): Promise<string | null>;
}

/** Strips surrounding Markdown code fences (e.g. ```json ... ```) from an LLM response. */
export function stripJsonCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : trimmed;
}

/**
 * Fetches JSON with an AbortController timeout, returning null on network, timeout, or non-OK status.
 */
async function fetchJsonWithTimeout<T>(url: string, init: RequestInit, timeoutMs: number): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Creates a unified AI client that tries Gemini first and falls back to an OpenAI-compatible endpoint.
 */
export function createAIClient(cfg: {
  geminiApiKey: string;
  geminiModel?: string;
  llmFallbackUrl: string;
  llmFallbackKey: string;
  llmFallbackModel: string;
}): AIClient {
  const geminiModel = cfg.geminiModel?.trim() || 'gemini-3.5-flash-lite';
  return {
    async generateText(system, user, opts = {}) {
      const timeoutMs = opts.timeoutMs ?? 6000;
      const maxTokens = opts.maxTokens ?? 220;

      if (cfg.geminiApiKey) {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent?key=${encodeURIComponent(cfg.geminiApiKey)}`;
        const data = await fetchJsonWithTimeout<{
          candidates?: Array<{ finishReason?: string; content?: { parts?: Array<{ text?: string }> } }>;
        }>(
          url,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: system }] },
              contents: [{ role: 'user', parts: [{ text: user }] }],
              generationConfig: {
                maxOutputTokens: maxTokens,
                temperature: 0.2,
                ...(opts.json ? { responseMimeType: 'application/json' } : {}),
              },
            }),
          },
          timeoutMs
        );
        const candidate = data?.candidates?.[0];
        const finishReason = candidate?.finishReason;
        const text = candidate?.content?.parts?.[0]?.text?.trim();
        if (text && (!finishReason || finishReason === 'STOP')) return text;
      }

      if (cfg.llmFallbackUrl && cfg.llmFallbackKey) {
        const data = await fetchJsonWithTimeout<{
          choices?: Array<{ finish_reason?: string; message?: { content?: string } }>;
        }>(
          cfg.llmFallbackUrl,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${cfg.llmFallbackKey}`,
            },
            body: JSON.stringify({
              model: cfg.llmFallbackModel,
              messages: [
                { role: 'system', content: system },
                { role: 'user', content: user },
              ],
              max_tokens: maxTokens,
              temperature: 0.2,
              ...(opts.json ? { response_format: { type: 'json_object' } } : {}),
            }),
          },
          timeoutMs
        );
        const choice = data?.choices?.[0];
        const finishReason = choice?.finish_reason;
        const text = choice?.message?.content?.trim();
        if (text && (!finishReason || finishReason === 'stop')) return text;
      }

      return null;
    },
  };
}
