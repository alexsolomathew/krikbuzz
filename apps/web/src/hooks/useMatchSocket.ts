import { useCallback, useEffect, useRef, useState } from 'react';
import { api, loadCachedMatchSnapshot, saveCachedMatchSnapshot } from '../api/client';
import type { Ball, ChatMessage, LeaderboardEntry, MatchDTO } from '../types';

export type ConnectionState = 'connecting' | 'live' | 'reconnecting' | 'offline';

function mergeBallsSorted(existing: Ball[], incoming: Ball[], cycleHint: number | null) {
  const map = new Map<number, Ball>();
  for (const b of existing) map.set(b.seq, b);
  for (const b of incoming) map.set(b.seq, b);
  const all = Array.from(map.values()).sort((a, b) => a.seq - b.seq);
  const latestCycle = all[all.length - 1]?.cycle ?? cycleHint;
  const filtered = latestCycle !== null ? all.filter((b) => b.cycle === latestCycle) : all;
  return { all, balls: filtered, latestCycle };
}

function advanceContiguousSeq(currentContiguous: number, sortedAllBalls: Ball[]): number {
  let cursor = currentContiguous;
  for (const b of sortedAllBalls) {
    if (b.seq <= cursor) continue;
    if (cursor === 0 || b.seq === cursor + 1) {
      cursor = b.seq;
    } else {
      break;
    }
  }
  return cursor;
}

export function useMatchSocket(matchId: string) {
  const [match, setMatch] = useState<MatchDTO | null>(null);
  const [balls, setBalls] = useState<Ball[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [inningsSummary, setInningsSummary] = useState<{ innings: number; highlights: string[] } | null>(null);
  const [connectionState, setConnectionState] = useState<ConnectionState>('connecting');
  const [offlineMeta, setOfflineMeta] = useState<{ savedAt: number; isStale: boolean } | null>(null);

  const lastSeqRef = useRef(0);
  const activeCycleRef = useRef<number | null>(null);
  const ballsRef = useRef<Ball[]>([]);
  const gapFetchInFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const refreshGenRef = useRef(0);
  const gapGenRef = useRef(0);

  const refreshSnapshots = useCallback(async () => {
    const gen = ++refreshGenRef.current;
    try {
      const [mRes, lbRes, chRes] = await Promise.all([
        api.getMatches(),
        api.getLeaderboard(matchId),
        api.getChat(matchId),
      ]);
      if (!mountedRef.current || gen !== refreshGenRef.current) return;
      const found = mRes.matches.find((m) => m.id === matchId) ?? null;
      if (found) {
        if (activeCycleRef.current !== null && found.currentCycle > activeCycleRef.current) {
          setInningsSummary(null);
        }
        if (activeCycleRef.current === null || found.currentCycle >= activeCycleRef.current) {
          activeCycleRef.current = found.currentCycle;
        }
        setMatch((prev) => (!prev || found.nextSeq >= prev.nextSeq ? found : prev));
      }
      setLeaderboard(lbRes.leaderboard);
      setChat(chRes.messages);
      setOfflineMeta(null);
    } catch {
      if (!mountedRef.current || gen !== refreshGenRef.current) return;
      const cached = loadCachedMatchSnapshot();
      if (cached && cached.match.id === matchId) {
        setMatch((prev) => prev ?? cached.match);
        if (ballsRef.current.length === 0) {
          ballsRef.current = cached.balls;
          setBalls(cached.balls);
        }
        setOfflineMeta({ savedAt: cached.savedAt, isStale: cached.isStale });
        setConnectionState('offline');
      }
    }
  }, [matchId]);

  const recoverSequenceGap = useCallback(
    async (fromSeq: number) => {
      if (gapFetchInFlightRef.current) return;
      gapFetchInFlightRef.current = true;
      const gen = ++gapGenRef.current;
      try {
        const [{ balls: missed }, matchesRes] = await Promise.all([
          api.getBalls(matchId, fromSeq),
          api.getMatches(),
        ]);
        if (!mountedRef.current || gen !== gapGenRef.current) return;
        if (missed.length > 0) {
          const prevCycle = activeCycleRef.current;
          const merged = mergeBallsSorted(ballsRef.current, missed, prevCycle);
          if (merged.latestCycle !== null && prevCycle !== null && merged.latestCycle > prevCycle) {
            setInningsSummary(null);
          }
          activeCycleRef.current = merged.latestCycle;
          ballsRef.current = merged.balls;
          const nextContiguous = advanceContiguousSeq(lastSeqRef.current, merged.all);
          // Trust authoritative HTTP catch-up ceiling if older cycles were pruned by retention
          const maxMissedSeq = missed[missed.length - 1].seq;
          lastSeqRef.current = Math.max(nextContiguous, maxMissedSeq);
          setBalls(merged.balls);
        }
        const m = matchesRes.matches.find((x) => x.id === matchId);
        if (m) {
          setMatch((prev) => (!prev || m.nextSeq >= prev.nextSeq ? m : prev));
        }
      } catch {
        // Keep lastSeqRef at last contiguous sequence so next reconnect retries from the gap
      } finally {
        if (gen === gapGenRef.current) {
          gapFetchInFlightRef.current = false;
        }
      }
    },
    [matchId]
  );

  useEffect(() => {
    let closed = false;
    let ws: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    mountedRef.current = true;
    lastSeqRef.current = 0;
    activeCycleRef.current = null;
    ballsRef.current = [];
    gapFetchInFlightRef.current = false;
    setMatch(null);
    setBalls([]);
    setLeaderboard([]);
    setChat([]);
    setInningsSummary(null);
    setOfflineMeta(null);

    void refreshSnapshots();

    const connect = () => {
      if (closed) return;
      if (!navigator.onLine) {
        setConnectionState('offline');
        retryTimer = setTimeout(connect, 3000);
        return;
      }

      setConnectionState(attempt === 0 ? 'connecting' : 'reconnecting');
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${window.location.host}/ws?matchId=${encodeURIComponent(matchId)}&since=${lastSeqRef.current}`;
      ws = new WebSocket(wsUrl);

      ws.onopen = () => {
        if (closed) return;
        const wasReconnect = attempt > 0;
        attempt = 0;
        setConnectionState('live');
        setOfflineMeta(null);
        // Immediately sync scorecard on reconnect without waiting for the next ball
        if (wasReconnect) {
          void refreshSnapshots();
        }
      };

      ws.onmessage = (ev) => {
        if (closed) return;
        let msg: any;
        try {
          msg = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'ball') {
          const ball = msg as Ball & { type: string; scorecard?: MatchDTO['scorecard'] };
          if (ball.seq <= lastSeqRef.current) return;
          if (ballsRef.current.some((b) => b.seq === ball.seq)) return;

          const prevCycle = activeCycleRef.current;
          const prevContiguous = lastSeqRef.current;
          const merged = mergeBallsSorted(ballsRef.current, [ball], prevCycle);
          const isCycleRollover = prevCycle !== null && merged.latestCycle !== prevCycle;
          const isGap = !isCycleRollover && prevContiguous > 0 && ball.seq > prevContiguous + 1;

          if (merged.latestCycle !== null && prevCycle !== null && merged.latestCycle > prevCycle) {
            setInningsSummary(null);
          }
          activeCycleRef.current = merged.latestCycle;
          ballsRef.current = merged.balls;

          if (isGap) {
            // Leave lastSeqRef at the last contiguous sequence until HTTP gap recovery succeeds
            setBalls(merged.balls);
            void recoverSequenceGap(prevContiguous);
          } else {
            lastSeqRef.current =
              isCycleRollover || prevContiguous === 0
                ? advanceContiguousSeq(0, merged.balls)
                : advanceContiguousSeq(prevContiguous, merged.all);
            setBalls(merged.balls);
          }

          if (ball.scorecard) {
            const sc = ball.scorecard;
            setMatch((prev) =>
              prev && ball.seq >= prev.nextSeq
                ? {
                    ...prev,
                    currentCycle: ball.cycle,
                    currentInnings: sc.currentInnings,
                    targetRuns: sc.targetRuns,
                    nextSeq: ball.seq,
                    scorecard: sc,
                  }
                : prev
            );
          }
        } else if (msg.type === 'ball_commentary') {
          ballsRef.current = ballsRef.current.map((b) =>
            b.seq === msg.seq ? { ...b, commentary: msg.commentary } : b
          );
          setBalls(ballsRef.current);
        } else if (msg.type === 'chat_message') {
          setChat((prev) => (prev.some((c) => c.id === msg.message.id) ? prev : [...prev.slice(-49), msg.message]));
        } else if (msg.type === 'leaderboard_update') {
          setLeaderboard(msg.leaderboard);
        } else if (msg.type === 'innings_summary') {
          setInningsSummary({ innings: msg.innings, highlights: msg.highlights });
        }
      };

      ws.onclose = () => {
        if (closed) return;
        attempt += 1;
        const delay = Math.min(8000, 500 * Math.pow(2, attempt));
        setConnectionState(navigator.onLine ? 'reconnecting' : 'offline');
        retryTimer = setTimeout(connect, delay);
      };
    };

    connect();

    return () => {
      closed = true;
      mountedRef.current = false;
      refreshGenRef.current += 1;
      gapGenRef.current += 1;
      gapFetchInFlightRef.current = false;
      if (retryTimer) clearTimeout(retryTimer);
      ws?.close();
    };
  }, [matchId, recoverSequenceGap, refreshSnapshots]);

  useEffect(() => {
    if (match && offlineMeta === null) {
      saveCachedMatchSnapshot(match, balls);
    }
  }, [match, balls, offlineMeta]);

  return {
    match,
    balls,
    leaderboard,
    chat,
    inningsSummary,
    connectionState,
    offlineMeta,
    isOfflineCache: offlineMeta !== null,
    reload: refreshSnapshots,
  };
}
