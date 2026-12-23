import { afterEach, describe, expect, it, vi } from 'vitest';
import { moderateChatText } from '../src/services/moderationService.js';
import { createAIClient, type AIClient } from '../src/services/aiClient.js';

describe('moderateChatText', () => {
  it('blocks explicit abuse via local filter without calling LLM', async () => {
    const generateText = vi.fn();
    const mockAi: AIClient = { generateText };
    const res = await moderateChatText('you are an idiot and bastard', mockAi);
    expect(res.allowed).toBe(false);
    expect(generateText).not.toHaveBeenCalled();
  });

  it('blocks empty messages, repeated character spam, and link floods locally', async () => {
    expect((await moderateChatText('   ')).allowed).toBe(false);
    expect((await moderateChatText('goooooooooooooal')).allowed).toBe(false);
    expect((await moderateChatText('visit https://a.com and https://b.com now')).allowed).toBe(false);
  });

  it('blocks subtle harassment flagged by LLM moderation', async () => {
    const mockAi: AIClient = {
      async generateText() {
        return JSON.stringify({ allowed: false, reason: 'Targeted harassment' });
      },
    };
    const res = await moderateChatText('nobody wants you here loser', mockAi);
    expect(res.allowed).toBe(false);
    expect(res.reason).toBe('Targeted harassment');
  });

  it('allows clean cricket banter', async () => {
    const mockAi: AIClient = {
      async generateText() {
        return JSON.stringify({ allowed: true });
      },
    };
    const res = await moderateChatText('What a yorker by Bumrah!', mockAi);
    expect(res.allowed).toBe(true);
  });

  it('respects local-fallback vs strict failMode when LLM fails or returns invalid JSON', async () => {
    const nullAi: AIClient = { async generateText() { return null; } };
    expect(await moderateChatText('Great six!', nullAi, 'local-fallback')).toEqual({ allowed: true });
    expect(await moderateChatText('Great six!', nullAi, 'strict')).toEqual({
      allowed: false,
      reason: 'Moderation service temporarily unavailable',
      unavailable: true,
    });

    const badJsonAi: AIClient = { async generateText() { return 'not-json'; } };
    expect(await moderateChatText('Great six!', badJsonAi, 'local-fallback')).toEqual({ allowed: true });
    expect(await moderateChatText('Great six!', badJsonAi, 'strict')).toEqual({
      allowed: false,
      reason: 'Moderation validation error',
      unavailable: true,
    });

    const fencedAi: AIClient = {
      async generateText() {
        return '```json\n{"allowed": false, "reason": "Coded abuse"}\n```';
      },
    };
    expect(await moderateChatText('Subtle insult', fencedAi)).toEqual({
      allowed: false,
      reason: 'Coded abuse',
    });

    const nullJsonAi: AIClient = { async generateText() { return 'null'; } };
    expect(await moderateChatText('Great six!', nullJsonAi)).toEqual({ allowed: true });
  });
});

describe('createAIClient', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('returns Gemini response when Gemini succeeds', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: '  Clean response  ' }] } }],
      }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const client = createAIClient({
      geminiApiKey: 'gemini-key',
      llmFallbackUrl: 'https://fallback.example/v1/chat/completions',
      llmFallbackKey: 'fallback-key',
      llmFallbackModel: 'llama-3.1-8b-instant',
    });

    const out = await client.generateText('sys', 'usr', { json: true, maxTokens: 80 });
    expect(out).toBe('Clean response');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite');

    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: 'India is currently' }] } }],
      }),
    });
    fetchMock.mockResolvedValueOnce({ ok: false });
    expect(await client.generateText('sys', 'usr')).toBeNull();
  });

  it('falls back to OpenAI-compatible endpoint when Gemini fails', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('network error'))
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          choices: [{ message: { content: 'Fallback response' } }],
        }),
      });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const client = createAIClient({
      geminiApiKey: 'gemini-key',
      llmFallbackUrl: 'https://fallback.example/v1/chat/completions',
      llmFallbackKey: 'fallback-key',
      llmFallbackModel: 'llama-3.1-8b-instant',
    });

    const out = await client.generateText('sys', 'usr', { json: true });
    expect(out).toBe('Fallback response');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe('https://fallback.example/v1/chat/completions');
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toMatchObject({
      response_format: { type: 'json_object' },
    });
  });

  it('returns null when neither provider is configured or both fail', async () => {
    const unconfigured = createAIClient({
      geminiApiKey: '',
      llmFallbackUrl: '',
      llmFallbackKey: '',
      llmFallbackModel: 'llama-3.1-8b-instant',
    });
    expect(await unconfigured.generateText('sys', 'usr')).toBeNull();

    const fetchMock = vi.fn().mockResolvedValue({ ok: false });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const failing = createAIClient({
      geminiApiKey: 'gemini-key',
      llmFallbackUrl: 'https://fallback.example/v1/chat/completions',
      llmFallbackKey: 'fallback-key',
      llmFallbackModel: 'llama-3.1-8b-instant',
    });
    expect(await failing.generateText('sys', 'usr')).toBeNull();
  });

  it('blocks explicit NSFW and Hindi/English slurs while avoiding Scunthorpe false positives', async () => {
    const { moderateLocalChatText } = await import('../src/services/moderationService.js');
    expect(moderateLocalChatText('sex').allowed).toBe(false);
    expect(moderateLocalChatText('porn').allowed).toBe(false);
    expect(moderateLocalChatText('desi porn').allowed).toBe(false);
    expect(moderateLocalChatText('moher fucker').allowed).toBe(false);
    expect(moderateLocalChatText('f u c k you').allowed).toBe(false);
    expect(moderateLocalChatText('desi fan').allowed).toBe(true);
    expect(moderateLocalChatText('what a win for Essex!').allowed).toBe(true);
    expect(moderateLocalChatText('sixth over coming up').allowed).toBe(true);
  });
});
