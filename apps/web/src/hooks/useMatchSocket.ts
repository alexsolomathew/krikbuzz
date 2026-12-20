import { useCallback, useEffect, useRef, useState } from 'react';
import { api, loadCachedMatchSnapshot, saveCachedMatchSnapshot } from '../api/client';
import type { Ball, ChatMessage, LeaderboardEntry, MatchDTO } from '../types';

export type ConnectionState = 'connecting' | 'live' | 'reconnecting' | 'offline';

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
  const gapFetchInFlightRef = useRef(false);

  const mergeBallsSorted = useCallback((existing: Ball[], incoming: Ball[]) => {
    const map = new Map<number, Ball>();
    for (const b of existing) map.set(b.seq, b);
    for (const b of incoming) map.set(b.seq, b);
    const all = Array.from(map.values()).sort((a, b) => a.seq - b.seq);
    const latestCycle = all[all.length - 1]?.cycle ?? activeCycleRef.current;
    activeCycleRef.current = latestCycle;
    const filtered = latestCycle !== null ? all.filter((b) => b.cycle === latestCycle) : all;
    if (all.length > 0) {
      lastSeqRef.current = Math.max(lastSeqRef.current, all[all.length - 1].seq);
    }
    return filtered;
  }, []);

  const refreshSnapshots = useCallback(async () => {
    try {
      const [mRes, lbRes, chRes] = await Promise.all([
        api.getMatches(),
        api.getLeaderboard(matchId),
        api.getChat(matchId),
      ]);
      const found = mRes.matches.find((m) => m.id === matchId) ?? null;
      if (found) {
        setMatch(found);
        activeCycleRef.current = found.currentCycle;
      }
      setLeaderboard(lbRes.leaderboard);
      setChat(chRes.messages);
      setOfflineMeta(null);
    } catch {
      const cached = loadCachedMatchSnapshot();
      if (cached && cached.match.id === matchId) {
        setMatch(cached.match);
        setBalls(cached.balls);
        setOfflineMeta({ savedAt: cached.savedAt, isStale: cached.isStale });
        setConnectionState('offline');
      }
    }
  }, [matchId]);

  const recoverSequenceGap = useCallback(
    async (fromSeq: number) => {
      if (gapFetchInFlightRef.current) return;
      gapFetchInFlightRef.current = true;
      try {
        const [{ balls: missed }, matchesRes] = await Promise.all([
          api.getBalls(matchId, fromSeq),
          api.getMatches(),
        ]);
        if (missed.length > 0) {
          setBalls((prev) => mergeBallsSorted(prev, missed));
        }
        const m = matchesRes.matches.find((x) => x.id === matchId);
        if (m) setMatch(m);
      } catch {
        // Will retry on next reconnect
      } finally {
        gapFetchInFlightRef.current = false;
      }
    },
    [matchId, mergeBallsSorted]
  );

  useEffect(() => {
    let closed = false;
    let ws: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    lastSeqRef.current = 0;
    activeCycleRef.current = null;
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

          // Detect sequence gap caused by transient Redis Pub/Sub loss and recover via HTTP
          if (lastSeqRef.current > 0 && ball.seq > lastSeqRef.current + 1) {
            const gapStart = lastSeqRef.current;
            setBalls((prev) => mergeBallsSorted(prev, [ball]));
            void recoverSequenceGap(gapStart);
          } else {
            lastSeqRef.current = ball.seq;
            setBalls((prev) => mergeBallsSorted(prev, [ball]));
          }

          if (ball.scorecard) {
            const sc = ball.scorecard;
            setMatch((prev) =>
              prev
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
          setBalls((prev) =>
            prev.map((b) => (b.seq === msg.seq ? { ...b, commentary: msg.commentary } : b))
          );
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
      if (retryTimer) clearTimeout(retryTimer);
      ws?.close();
    };
  }, [matchId, mergeBallsSorted, recoverSequenceGap, refreshSnapshots]);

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
