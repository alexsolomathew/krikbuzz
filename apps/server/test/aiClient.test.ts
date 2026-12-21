import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAIClient } from '../src/services/aiClient.js';

describe('createAIClient', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fails over to backup Gemini lite model when primary returns 429', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 429 } }), { status: 429 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Backup model succeeded.' }] } }],
          }),
          { status: 200 }
        )
      );
    vi.stubGlobal('fetch', fetchMock);

    const ai = createAIClient({
      geminiApiKey: 'test-key',
      geminiModel: 'gemini-3.5-flash-lite',
      llmFallbackUrl: '',
      llmFallbackKey: '',
      llmFallbackModel: '',
    });

    const out = await ai.generateText('sys', 'user', { timeoutMs: 4000 });
    expect(out).toBe('Backup model succeeded.');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('gemini-3.5-flash-lite');
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('gemini-3.1-flash-lite');
  });
});
