import type { Ball, ChatMessage, LeaderboardEntry, MatchDTO, User } from '../types';

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const CACHE_KEY = 'krikbuzz:offline:match_snapshot:v1';

export const OFFLINE_STALE_MS = 15 * 60 * 1000;

export function saveCachedMatchSnapshot(match: MatchDTO, balls: Ball[]) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ match, balls: balls.slice(-60), savedAt: Date.now() }));
  } catch {
    // Ignore quota errors
  }
}

export function loadCachedMatchSnapshot(): { match: MatchDTO; balls: Ball[]; savedAt: number; isStale: boolean } | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof (parsed as { savedAt?: unknown }).savedAt !== 'number' ||
      !Number.isFinite((parsed as { savedAt: number }).savedAt) ||
      !(parsed as { match?: unknown }).match ||
      typeof (parsed as { match: unknown }).match !== 'object' ||
      !Array.isArray((parsed as { balls?: unknown }).balls)
    ) {
      return null;
    }
    const valid = parsed as { match: MatchDTO; balls: Ball[]; savedAt: number };
    return { ...valid, isStale: Date.now() - valid.savedAt > OFFLINE_STALE_MS };
  } catch {
    return null;
  }
}

async function requestJson<T>(path: string, init: RequestInit = {}, token?: string | null): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  const res = await fetch(path, { ...init, headers, credentials: 'include' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  signup: (email: string, password: string, name: string) =>
    requestJson<{ token: string; user: User }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ email, password, name }),
    }),
  login: (email: string, password: string) =>
    requestJson<{ token: string; user: User }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  demoFanLogin: () => requestJson<{ token: string; user: User }>('/api/auth/demo-fan', { method: 'POST' }),
  logout: () => requestJson<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  me: () => requestJson<{ user: User }>('/api/auth/me'),
  getMatches: () => requestJson<{ matches: MatchDTO[] }>('/api/matches'),
  getBalls: (matchId: string, since = 0) =>
    requestJson<{ balls: Ball[] }>(`/api/matches/${encodeURIComponent(matchId)}/balls?since=${since}`),
  placePrediction: (matchId: string, innings: number, over: number, bucket: '0-5' | '6-10' | '11+', token?: string | null) =>
    requestJson<{ prediction: unknown }>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions`,
      { method: 'POST', body: JSON.stringify({ innings, over, bucket }) },
      token
    ),
  getLeaderboard: (matchId: string) =>
    requestJson<{ leaderboard: LeaderboardEntry[] }>(`/api/matches/${encodeURIComponent(matchId)}/leaderboard`),
  getChat: (matchId: string) =>
    requestJson<{ messages: ChatMessage[] }>(`/api/matches/${encodeURIComponent(matchId)}/chat`),
  postChat: (matchId: string, text: string, token?: string | null) =>
    requestJson<{ message: ChatMessage }>(
      `/api/matches/${encodeURIComponent(matchId)}/chat`,
      { method: 'POST', body: JSON.stringify({ text }) },
      token
    ),
  askMatch: (matchId: string, question: string) =>
    requestJson<{ answer: string; grounded: boolean }>(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
      method: 'POST',
      body: JSON.stringify({ question }),
    }),
  simulateBall: (matchId: string, token?: string | null, body: Record<string, unknown> = {}) =>
    requestJson<{ ball: Ball }>(`/api/matches/${encodeURIComponent(matchId)}/simulate`, { method: 'POST', body: JSON.stringify(body) }, token),
  getVapidKey: () => requestJson<{ publicKey: string }>('/api/push/public-key'),
  subscribePush: (subscription: PushSubscriptionJSON, token?: string | null) =>
    requestJson<{ ok: boolean }>('/api/push/subscribe', { method: 'POST', body: JSON.stringify(subscription) }, token),
};
