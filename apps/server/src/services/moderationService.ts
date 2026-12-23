import { stripJsonCodeFence, type AIClient } from './aiClient.js';

const BLOCKLIST_PATTERNS = [
  /\b(fuck\w*|moth?e?r\s*f[\w*]*|shit\w*|bitch\w*|bastard\w*|asshole\w*|cunt\w*|dick\w*|slut\w*|whore\w*|wanker\w*)\b/i,
  /f[\s._*-]+u[\s._*-]+c[\s._*-]+k/i,
  /\b(sex|porn\w*|xxx|nsfw|nude|nudes|nudity|boobs|cock|pussy|blowjob|handjob|hentai|onlyfans|horny|rape)\b/i,
  /\b(madarchod|behenchod|bhenchod|bhosdike|chutiya|gandu|randi|lund|chut)\b/i,
  /\b(kill\s+yourself|kys|die\s+you|hate\s+you\s+all|go\s+die)\b/i,
  /\b(idiot|moron|stupid\s+dog|scumbag|retard)\b/i,
  /(https?:\/\/\S+.*){2,}/i, // spam link flood
];

export type ModerationFailMode = 'local-fallback' | 'strict';

export interface ModerationResult {
  allowed: boolean;
  reason?: string;
  unavailable?: boolean;
}

/**
 * Fast stage-1 local filter checking empty text, character spam, and explicit blocklist patterns.
 */
export function moderateLocalChatText(text: string): { allowed: boolean; reason?: string } {
  const trimmed = text.trim();
  if (!trimmed) return { allowed: false, reason: 'Empty message' };
  if (/(.)\1{11,}/.test(trimmed)) {
    return { allowed: false, reason: 'Repeated character spam blocked' };
  }
  for (const pattern of BLOCKLIST_PATTERNS) {
    if (pattern.test(trimmed)) {
      return { allowed: false, reason: 'Message violates community guidelines' };
    }
  }
  return { allowed: true };
}

/**
 * Stage-2 LLM moderation check honoring strict vs local-fallback fail modes.
 */
export async function moderateWithLLM(
  text: string,
  ai?: AIClient,
  failMode: ModerationFailMode = 'local-fallback'
): Promise<ModerationResult> {
  if (!ai) return { allowed: true };
  const raw = await ai.generateText(
    'You are a strict live-sports chat moderator. Reply ONLY in JSON: {"allowed": boolean, "reason": string}. Block hate speech, slurs, threats, profanity, sexual/explicit/NSFW content, harassment, or spam.',
    `Message: ${JSON.stringify(text.trim())}`,
    { json: true, maxTokens: 200, timeoutMs: 3500 }
  );
  if (!raw) {
    if (failMode === 'strict') {
      return { allowed: false, reason: 'Moderation service temporarily unavailable', unavailable: true };
    }
    return { allowed: true };
  }
  try {
    const parsed = JSON.parse(stripJsonCodeFence(raw)) as unknown;
    if (parsed && typeof parsed === 'object') {
      const result = parsed as { allowed?: unknown; reason?: unknown };
      if (result.allowed === false) {
        return {
          allowed: false,
          reason: typeof result.reason === 'string' && result.reason.trim() ? result.reason : 'Blocked by AI moderation',
        };
      }
    }
  } catch {
    if (failMode === 'strict') {
      return { allowed: false, reason: 'Moderation validation error', unavailable: true };
    }
  }
  return { allowed: true };
}

/**
 * Runs two-stage chat moderation (local blocklist/flood check followed by optional LLM review).
 */
export async function moderateChatText(
  text: string,
  ai?: AIClient,
  failMode: ModerationFailMode = 'local-fallback'
): Promise<ModerationResult> {
  const local = moderateLocalChatText(text);
  if (!local.allowed) return local;
  return moderateWithLLM(text, ai, failMode);
}
