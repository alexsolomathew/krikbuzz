import type http from 'node:http';
import type { Duplex } from 'node:stream';
import { URL } from 'node:url';
import type { Pool, PoolClient } from 'pg';
import { WebSocketServer, WebSocket } from 'ws';
import type { EventBus, MatchEvent } from './eventBus.js';
import type { BallRow } from '../domain/cricketEngine.js';

const HEARTBEAT_INTERVAL_MS = 25_000;
const MAX_BUFFERED_BYTES = 1_048_576;
const MAX_INT32 = 2_147_483_647;

const BALL_SELECT_COLUMNS = `cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras, extra_type, total_runs,
  is_wicket, wicket_kind, dismissed_player, striker, non_striker, bowler, commentary, created_at`;

/**
 * Attaches the `/ws` WebSocket server to an HTTP server with zero-gap
 * buffer-then-flush snapshot replay, 25s ping heartbeat, and 1MB backpressure cutoff.
 */
export function attachWebSocketHub(server: http.Server, pool: Pool, bus: EventBus): { close(): void } {
  const wss = new WebSocketServer({ noServer: true });
  const aliveMap = new WeakMap<WebSocket, boolean>();

  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      if (aliveMap.get(client) === false) {
        client.terminate();
        continue;
      }
      aliveMap.set(client, false);
      if (client.readyState === WebSocket.OPEN) {
        client.ping();
      }
    }
  }, HEARTBEAT_INTERVAL_MS);

  const onUpgrade = (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    const parsedUrl = new URL(req.url ?? '/', 'http://localhost');
    if (parsedUrl.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, parsedUrl);
    });
  };

  server.on('upgrade', onUpgrade);

  wss.on('connection', async (ws: WebSocket, parsedUrl: URL) => {
    aliveMap.set(ws, true);
    ws.on('pong', () => aliveMap.set(ws, true));

    const matchId = parsedUrl.searchParams.get('matchId') ?? 'demo';
    const sinceParam = Number(parsedUrl.searchParams.get('since') ?? '0');
    const since =
      Number.isFinite(sinceParam) && sinceParam > 0 ? Math.min(MAX_INT32, Math.floor(sinceParam)) : 0;

    // Subscribe BEFORE any DB await so no live event or cycle transition is ever missed.
    let closed = false;
    let replaying = true;
    const liveBuffer: MatchEvent[] = [];
    let lastSentSeq = since;

    const sendEvent = (ev: MatchEvent) => {
      if (closed || ws.readyState !== WebSocket.OPEN) return;
      if (ws.bufferedAmount > MAX_BUFFERED_BYTES) {
        ws.terminate();
        return;
      }
      if (ev.type === 'ball') {
        if (ev.seq <= lastSentSeq) return;
        lastSentSeq = ev.seq;
        ws.send(
          JSON.stringify({
            ...ev.ball,
            type: 'ball',
            seq: ev.seq,
            ...(ev.scorecard ? { scorecard: ev.scorecard } : {}),
          })
        );
        return;
      }
      ws.send(JSON.stringify(ev));
    };

    const unsubscribe = bus.subscribe(matchId, (ev) => {
      if (closed) return;
      if (replaying) {
        liveBuffer.push(ev);
      } else {
        sendEvent(ev);
      }
    });

    const cleanup = () => {
      if (closed) return;
      closed = true;
      liveBuffer.length = 0;
      unsubscribe();
    };
    ws.on('close', cleanup);
    ws.on('error', cleanup);

    let client: PoolClient | undefined;
    try {
      client = await pool.connect();
      if (closed) return;
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const matchCheck = await client.query<{ current_cycle: number }>(
        `SELECT current_cycle FROM matches WHERE id = $1`,
        [matchId]
      );
      if (matchCheck.rows.length === 0) {
        await client.query('COMMIT');
        cleanup();
        ws.close(4004, 'Match not found');
        return;
      }
      const currentCycle = matchCheck.rows[0].current_cycle;

      const rowsRes =
        since > 0
          ? await client.query<BallRow>(
              `SELECT ${BALL_SELECT_COLUMNS}
               FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC`,
              [matchId, since]
            )
          : await client.query<BallRow>(
              `SELECT ${BALL_SELECT_COLUMNS}
               FROM balls WHERE match_id = $1 AND cycle = $2 ORDER BY seq ASC`,
              [matchId, currentCycle]
            );
      await client.query('COMMIT');

      if (closed) return;
      for (const row of rowsRes.rows) {
        sendEvent({ type: 'ball', matchId, seq: row.seq, ball: row });
      }
      for (const buffered of liveBuffer) {
        sendEvent(buffered);
      }
      liveBuffer.length = 0;
      replaying = false;
    } catch {
      if (client) await client.query('ROLLBACK').catch(() => {});
      cleanup();
      if (ws.readyState === WebSocket.OPEN) ws.close(1011, 'Replay failed');
    } finally {
      client?.release();
    }
  });

  return {
    close() {
      clearInterval(heartbeat);
      server.off('upgrade', onUpgrade);
      for (const client of wss.clients) client.terminate();
      wss.close();
    },
  };
}
