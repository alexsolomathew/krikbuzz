import http from 'node:http';
import WebSocket from 'ws';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPool } from '../src/db/pool.js';
import { runMigrationsAndSeed } from '../src/db/migrate.js';
import { InMemoryEventBus } from '../src/realtime/eventBus.js';
import { attachWebSocketHub } from '../src/realtime/wsHub.js';

const dbUrl = process.env.DATABASE_URL ?? 'postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz';
const TEST_MATCH_ID = 'test-ws-hub';

describe('WebSocket Hub zero-gap replay', () => {
  const pool = createPool(dbUrl);
  const bus = new InMemoryEventBus();
  let server: http.Server;
  let port: number;
  let hub: { close(): void };

  beforeAll(async () => {
    await runMigrationsAndSeed(pool);
    await pool.query(`DELETE FROM matches WHERE id = $1`, [TEST_MATCH_ID]);
    await pool.query(
      `INSERT INTO matches (id, title, team_a, team_b, overs_limit, status, current_cycle, current_innings, target_runs, next_seq)
       VALUES ($1, 'WS Hub Test T5', 'IND', 'AUS', 5, 'live', 1, 1, NULL, 3)`,
      [TEST_MATCH_ID]
    );
    for (let seq = 1; seq <= 3; seq++) {
      await pool.query(
        `INSERT INTO balls (match_id, cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras, extra_type, total_runs, striker, non_striker, bowler)
         VALUES ($1, 1, $2, 1, 1, $2, true, 1, 0, 'none', 1, 'R. Sharma', 'Y. Jaiswal', 'M. Starc')`,
        [TEST_MATCH_ID, seq]
      );
    }

    server = http.createServer();
    hub = attachWebSocketHub(server, pool, bus);
    await new Promise<void>((resolve) => server.listen(0, () => resolve()));
    port = (server.address() as { port: number }).port;
  });

  afterAll(async () => {
    hub.close();
    server.close();
    await bus.close();
    await pool.query(`DELETE FROM matches WHERE id = $1`, [TEST_MATCH_ID]);
    await pool.end();
  });

  it('replays balls after since=<seq> in ascending order before live events without duplicates', async () => {
    const received: number[] = [];
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${TEST_MATCH_ID}&since=1`);
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'ball') {
          received.push(msg.seq);
          if (received.length === 2) {
            void bus.publish(TEST_MATCH_ID, {
              type: 'ball',
              matchId: TEST_MATCH_ID,
              seq: 4,
              ball: { seq: 4 } as never,
            });
          }
          if (received.length === 3) {
            ws.close();
            resolve();
          }
        }
      });
      ws.on('error', reject);
    });

    expect(received).toEqual([2, 3, 4]);
  });

  it('handles simultaneous ball publication during replay and subsequent reconnect catch-up', async () => {
    const firstBatch: number[] = [];
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${TEST_MATCH_ID}&since=0`);
      ws.on('open', () => {
        // Publish duplicate seq 3 (already in DB snapshot) and new seq 5 concurrently as replay runs
        void bus.publish(TEST_MATCH_ID, { type: 'ball', matchId: TEST_MATCH_ID, seq: 3, ball: { seq: 3 } as never });
        void bus.publish(TEST_MATCH_ID, { type: 'ball', matchId: TEST_MATCH_ID, seq: 5, ball: { seq: 5 } as never });
      });
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'ball') {
          firstBatch.push(msg.seq);
          if (msg.seq >= 5) {
            ws.close();
            resolve();
          }
        }
      });
      ws.on('error', reject);
    });
    expect(firstBatch).toEqual([1, 2, 3, 5]);
  });

  it('delivers non-ball events such as commentary and chat after replay completes', async () => {
    const events: Array<{ type: string; seq?: number; commentary?: string }> = [];
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${TEST_MATCH_ID}&since=3`);
      ws.on('open', () => {
        void bus.publish(TEST_MATCH_ID, {
          type: 'ball_commentary',
          matchId: TEST_MATCH_ID,
          seq: 3,
          commentary: 'Driven smoothly through extra cover!',
        });
      });
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        events.push(msg);
        if (msg.type === 'ball_commentary') {
          ws.close();
          resolve();
        }
      });
      ws.on('error', reject);
    });

    expect(events).toEqual([
      {
        type: 'ball_commentary',
        matchId: TEST_MATCH_ID,
        seq: 3,
        commentary: 'Driven smoothly through extra cover!',
      },
    ]);
  });

  it('closes with 4004 when matchId does not exist', async () => {
    const closeResult = await new Promise<{ code: number; reason: string }>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=nonexistent`);
      ws.on('close', (code, reason) => {
        resolve({ code, reason: reason.toString() });
      });
      ws.on('error', reject);
    });

    expect(closeResult.code).toBe(4004);
    expect(closeResult.reason).toBe('Match not found');
  });

  it('closes with 1011 cleanly if pool.connect() rejects without unhandled rejection', async () => {
    const failingPool = {
      connect: async () => {
        throw new Error('DB connection failed');
      },
    } as never;
    const localBus = new InMemoryEventBus();
    const localServer = http.createServer();
    const localHub = attachWebSocketHub(localServer, failingPool, localBus);
    await new Promise<void>((resolve) => localServer.listen(0, () => resolve()));
    const localPort = (localServer.address() as { port: number }).port;

    let unhandled: unknown = null;
    const onUnhandled = (err: unknown) => {
      unhandled = err;
    };
    process.on('unhandledRejection', onUnhandled);

    try {
      const closeResult = await new Promise<{ code: number; reason: string }>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${localPort}/ws?matchId=${TEST_MATCH_ID}`);
        ws.on('close', (code, reason) => {
          resolve({ code, reason: reason.toString() });
        });
        ws.on('error', reject);
      });

      expect(closeResult.code).toBe(1011);
      expect(closeResult.reason).toBe('Replay failed');
      expect(unhandled).toBeNull();
    } finally {
      process.off('unhandledRejection', onUnhandled);
      localHub.close();
      localServer.close();
      await localBus.close();
    }
  });

  it('supports 12+ concurrent subscribers without MaxListenersExceededWarning', async () => {
    const warnings: Error[] = [];
    const onWarning = (w: Error) => warnings.push(w);
    process.on('warning', onWarning);

    const sockets: WebSocket[] = [];
    try {
      await Promise.all(
        Array.from({ length: 12 }, () => {
          return new Promise<void>((resolve, reject) => {
            const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${TEST_MATCH_ID}&since=3`);
            sockets.push(ws);
            ws.on('open', () => resolve());
            ws.on('error', reject);
          });
        })
      );
      expect(warnings.filter((w) => w.name === 'MaxListenersExceededWarning')).toHaveLength(0);
    } finally {
      process.off('warning', onWarning);
      for (const ws of sockets) ws.close();
    }
  });

  it('self-heals dropped pub/sub balls from DB when a raw WS client sees a seq gap', async () => {
    const gapMatchId = 'test-ws-gap-heal';
    await pool.query(`DELETE FROM matches WHERE id = $1`, [gapMatchId]);
    await pool.query(
      `INSERT INTO matches (id, title, team_a, team_b, overs_limit, status, current_cycle, current_innings, target_runs, next_seq)
       VALUES ($1, 'WS Gap Heal Test', 'IND', 'AUS', 5, 'live', 1, 1, NULL, 4)`,
      [gapMatchId]
    );
    for (let seq = 1; seq <= 4; seq += 1) {
      await pool.query(
        `INSERT INTO balls (match_id, cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras, extra_type, total_runs, striker, non_striker, bowler)
         VALUES ($1, 1, $2, 1, 1, $2, true, 1, 0, 'none', 1, 'R. Sharma', 'Y. Jaiswal', 'M. Starc')`,
        [gapMatchId, seq]
      );
    }

    const received: number[] = [];
    try {
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${gapMatchId}&since=0`);
        let triggered = false;
        const timeout = setTimeout(() => {
          ws.close();
          reject(new Error(`Timed out waiting for gap heal; received=${JSON.stringify(received)}`));
        }, 5000);

        ws.on('message', (raw) => {
          const msg = JSON.parse(raw.toString());
          if (msg.type === 'ball') {
            received.push(msg.seq);
            if (!triggered && received.length === 4) {
              triggered = true;
              // Simulate a dropped bus.publish: insert seq=5 in DB without publishing, then publish only seq=6
              void (async () => {
                await pool.query(
                  `INSERT INTO balls (match_id, cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras, extra_type, total_runs, striker, non_striker, bowler)
                   VALUES ($1, 1, 5, 1, 1, 5, true, 4, 0, 'none', 4, 'R. Sharma', 'Y. Jaiswal', 'M. Starc')`,
                  [gapMatchId]
                );
                await bus.publish(gapMatchId, {
                  type: 'ball',
                  matchId: gapMatchId,
                  seq: 6,
                  ball: { seq: 6 } as never,
                });
              })().catch(reject);
            }
            if (msg.seq === 6) {
              clearTimeout(timeout);
              ws.close();
              resolve();
            }
          }
        });
        ws.on('error', (err) => {
          clearTimeout(timeout);
          reject(err);
        });
      });

      expect(received).toEqual([1, 2, 3, 4, 5, 6]);
    } finally {
      await pool.query(`DELETE FROM matches WHERE id = $1`, [gapMatchId]);
    }
  });

  it('coalesces concurrent gap-fill queries across sockets and closes with 1011 on gap-query error', async () => {
    const coalesceMatchId = 'test-ws-gap-coalesce';
    await pool.query(`DELETE FROM matches WHERE id = $1`, [coalesceMatchId]);
    await pool.query(
      `INSERT INTO matches (id, title, team_a, team_b, overs_limit, status, current_cycle, current_innings, target_runs, next_seq)
       VALUES ($1, 'WS Gap Coalesce Test', 'IND', 'AUS', 5, 'live', 1, 1, NULL, 4)`,
      [coalesceMatchId]
    );
    for (let seq = 1; seq <= 4; seq += 1) {
      await pool.query(
        `INSERT INTO balls (match_id, cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras, extra_type, total_runs, striker, non_striker, bowler)
         VALUES ($1, 1, $2, 1, 1, $2, true, 1, 0, 'none', 1, 'R. Sharma', 'Y. Jaiswal', 'M. Starc')`,
        [coalesceMatchId, seq]
      );
    }

    const origQuery = pool.query.bind(pool);
    let gapQueryCount = 0;
    const querySpy = vi.spyOn(pool, 'query').mockImplementation((async (...args: unknown[]) => {
      const sql = typeof args[0] === 'string' ? args[0] : '';
      if (sql.includes('seq > $2 AND seq < $3')) {
        gapQueryCount += 1;
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      return (origQuery as (...a: unknown[]) => Promise<unknown>)(...args);
    }) as never);

    try {
      const connectClient = () => {
        const received: number[] = [];
        let readyResolve!: () => void;
        let doneResolve!: () => void;
        const ready = new Promise<void>((r) => (readyResolve = r));
        const done = new Promise<void>((r) => (doneResolve = r));
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${coalesceMatchId}&since=0`);
        ws.on('message', (raw) => {
          const msg = JSON.parse(raw.toString());
          if (msg.type === 'ball') {
            received.push(msg.seq);
            if (received.length === 4) readyResolve();
            if (msg.seq === 6) {
              ws.close();
              doneResolve();
            }
          }
        });
        return { received, ready, done };
      };

      const c1 = connectClient();
      const c2 = connectClient();
      await Promise.all([c1.ready, c2.ready]);

      await origQuery(
        `INSERT INTO balls (match_id, cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras, extra_type, total_runs, striker, non_striker, bowler)
         VALUES ($1, 1, 5, 1, 1, 5, true, 4, 0, 'none', 4, 'R. Sharma', 'Y. Jaiswal', 'M. Starc')`,
        [coalesceMatchId]
      );
      await bus.publish(coalesceMatchId, {
        type: 'ball',
        matchId: coalesceMatchId,
        seq: 6,
        ball: { seq: 6 } as never,
      });

      await Promise.all([c1.done, c2.done]);
      expect(c1.received).toEqual([1, 2, 3, 4, 5, 6]);
      expect(c2.received).toEqual([1, 2, 3, 4, 5, 6]);
      expect(gapQueryCount).toBe(1);

      // Now simulate a DB failure during gap fill: socket must close with 1011 and NOT deliver seq 6
      querySpy.mockImplementation((async (...args: unknown[]) => {
        const sql = typeof args[0] === 'string' ? args[0] : '';
        if (sql.includes('seq > $2 AND seq < $3')) {
          throw new Error('PG gap query failed');
        }
        return (origQuery as (...a: unknown[]) => Promise<unknown>)(...args);
      }) as never);

      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const receivedOnErr: number[] = [];
        const closeInfo = await new Promise<{ code: number; reason: string }>((resolve, reject) => {
          const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${coalesceMatchId}&since=0`);
          let triggered = false;
          ws.on('message', (raw) => {
            const msg = JSON.parse(raw.toString());
            if (msg.type === 'ball') {
              receivedOnErr.push(msg.seq);
              if (!triggered && receivedOnErr.length === 5) {
                triggered = true;
                void bus.publish(coalesceMatchId, {
                  type: 'ball',
                  matchId: coalesceMatchId,
                  seq: 7,
                  ball: { seq: 7 } as never,
                });
              }
            }
          });
          ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() }));
          ws.on('error', reject);
        });
        expect(receivedOnErr).toEqual([1, 2, 3, 4, 5]);
        expect(closeInfo.code).toBe(1011);
        expect(closeInfo.reason).toBe('Gap recovery failed');
      } finally {
        errSpy.mockRestore();
      }
    } finally {
      querySpy.mockRestore();
      await pool.query(`DELETE FROM matches WHERE id = $1`, [coalesceMatchId]);
    }
  });
});
