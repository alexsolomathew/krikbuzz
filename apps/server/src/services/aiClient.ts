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
const BACKUP_GEMINI_MODEL = 'gemini-3.1-flash-lite';
const RATE_LIMIT_COOLDOWN_MS = 60_000;

async function fetchJsonWithTimeout<T>(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<{ status: number; data: T | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    if (!res.ok) return { status: res.status, data: null };
    return { status: res.status, data: (await res.json()) as T };
  } catch {
    return { status: 0, data: null };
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
  const cooldownUntil = new Map<string, number>();

  function isCoolingDown(key: string): boolean {
    const until = cooldownUntil.get(key) ?? 0;
    return Date.now() < until;
  }

  function markRateLimited(key: string): void {
    cooldownUntil.set(key, Date.now() + RATE_LIMIT_COOLDOWN_MS);
  }

  async function callGemini(model: string, system: string, user: string, opts: GenerateOptions, budgetMs: number) {
    if (isCoolingDown(model)) return { status: 429, text: null };
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(cfg.geminiApiKey)}`;
    const maxTokens = opts.maxTokens ?? 220;
    const { status, data } = await fetchJsonWithTimeout<{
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
      budgetMs
    );
    if (status === 429) markRateLimited(model);
    const candidate = data?.candidates?.[0];
    const finishReason = candidate?.finishReason;
    const text = candidate?.content?.parts?.[0]?.text?.trim();
    return {
      status,
      text: text && (!finishReason || finishReason === 'STOP') ? text : null,
    };
  }

  return {
    async generateText(system, user, opts = {}) {
      const timeoutMs = opts.timeoutMs ?? 6000;
      const maxTokens = opts.maxTokens ?? 220;
      const startedAt = Date.now();

      if (cfg.geminiApiKey) {
        const primary = await callGemini(geminiModel, system, user, opts, timeoutMs);
        if (primary.text) return primary.text;

        const remainingMs = timeoutMs - (Date.now() - startedAt);
        if (primary.status === 429 && geminiModel !== BACKUP_GEMINI_MODEL && remainingMs >= 500) {
          const backup = await callGemini(BACKUP_GEMINI_MODEL, system, user, opts, remainingMs);
          if (backup.text) return backup.text;
        }
      }

      if (cfg.llmFallbackUrl && cfg.llmFallbackKey) {
        const { data } = await fetchJsonWithTimeout<{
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
