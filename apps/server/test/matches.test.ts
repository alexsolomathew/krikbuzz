import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPool } from '../src/db/pool.js';
import { runMigrationsAndSeed } from '../src/db/migrate.js';
import { InMemoryEventBus, type MatchEvent } from '../src/realtime/eventBus.js';
import { createApp } from '../src/app.js';
import { emitBall, type EmitBallHooks } from '../src/services/ballService.js';

const dbUrl = process.env.DATABASE_URL ?? 'postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz';
const SECRET = 'test-secret-123456';
const TEST_MATCH_ID = 'test-matches';

describe('Matches & Simulate contract', () => {
  const pool = createPool(dbUrl);
  const bus = new InMemoryEventBus();
  const app = createApp({ pool, bus, jwtSecret: SECRET });
  let adminToken = '';
  let fanToken = '';

  beforeAll(async () => {
    await runMigrationsAndSeed(pool);
    await pool.query(`DELETE FROM matches WHERE id = $1`, [TEST_MATCH_ID]);
    await pool.query(
      `INSERT INTO matches (id, title, team_a, team_b, overs_limit, status, current_cycle, current_innings, target_runs, next_seq)
       VALUES ($1, 'Matches Test T5', 'IND', 'AUS', 5, 'live', 1, 1, NULL, 0)`,
      [TEST_MATCH_ID]
    );

    const adminRes = await request(app).post('/api/auth/login').send({
      email: 'admin@krikbuzz.local',
      password: process.env.SEED_ADMIN_PASSWORD ?? 'AdminPass123!',
    });
    adminToken = adminRes.body.token;

    const fanRes = await request(app).post('/api/auth/login').send({
      email: 'fan@krikbuzz.local',
      password: process.env.SEED_FAN_PASSWORD ?? 'FanPass123!',
    });
    fanToken = fanRes.body.token;
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM matches WHERE id = $1`, [TEST_MATCH_ID]);
    await pool.query(`DELETE FROM matches WHERE id = 'test-rollover'`);
    await bus.close();
    await pool.end();
  });

  it('returns { status: "ok" } on /api/health', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('enforces admin-only POST /api/matches/:id/simulate and returns balls after seq', async () => {
    expect((await request(app).post(`/api/matches/${TEST_MATCH_ID}/simulate`).send({})).status).toBe(401);
    expect(
      (await request(app).post(`/api/matches/${TEST_MATCH_ID}/simulate`).set('Authorization', `Bearer ${fanToken}`).send({})).status
    ).toBe(403);

    const b1 = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/simulate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runs: 4 });
    expect(b1.status).toBe(201);
    expect(b1.body.ball.seq).toBe(1);

    const b2 = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/simulate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runs: 6 });
    expect(b2.status).toBe(201);
    expect(b2.body.ball.seq).toBe(2);

    const replay = await request(app).get(`/api/matches/${TEST_MATCH_ID}/balls?since=1`);
    expect(replay.status).toBe(200);
    expect(replay.body.balls).toHaveLength(1);
    expect(replay.body.balls[0].seq).toBe(2);
  });

  it('allocates strictly monotonic seq under 10 concurrent simulate requests', async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        request(app)
          .post(`/api/matches/${TEST_MATCH_ID}/simulate`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ runs: 1 })
      )
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    const seqs = results.map((r) => r.body.ball.seq as number).sort((a, b) => a - b);
    expect(seqs).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it('returns matches with computed scorecard and validates unknown match / bad payload', async () => {
    const listRes = await request(app).get('/api/matches');
    expect(listRes.status).toBe(200);
    const testMatch = listRes.body.matches.find((m: { id: string }) => m.id === TEST_MATCH_ID);
    expect(testMatch).toBeDefined();
    expect(testMatch.nextSeq).toBe(12);
    expect(testMatch.scorecard.innings1.runs).toBe(20);

    const missingBalls = await request(app).get('/api/matches/does-not-exist/balls');
    expect(missingBalls.status).toBe(404);

    const missingSim = await request(app)
      .post('/api/matches/does-not-exist/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runs: 1 });
    expect(missingSim.status).toBe(404);

    const badPayload = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/simulate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runs: 99 });
    expect(badPayload.status).toBe(400);
  });

  it('rolls over innings and cycles without resetting seq, broadcasts events, and invokes hooks', async () => {
    await pool.query(`DELETE FROM matches WHERE id = 'test-rollover'`);
    await pool.query(
      `INSERT INTO matches (id, title, team_a, team_b, overs_limit, status)
       VALUES ('test-rollover', 'Test 1-Over Match', 'IND', 'AUS', 1, 'live')`
    );

    const hooks: EmitBallHooks = {
      onOverCompleted: vi.fn(async () => {}),
      onInningsCompleted: vi.fn(),
      onBallCreated: vi.fn(),
    };
    const hookBus = new InMemoryEventBus();
    const events: MatchEvent[] = [];
    const unsubscribe = hookBus.subscribe('test-rollover', (ev) => events.push(ev));
    const hookApp = createApp({ pool, bus: hookBus, jwtSecret: SECRET, ballHooks: hooks });

    try {
      // Complete 1st innings (6 legal balls of 1 run => total 6, target 7)
      for (let i = 0; i < 6; i += 1) {
        const res = await request(hookApp)
          .post('/api/matches/test-rollover/simulate')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ runs: 1 });
        expect(res.status).toBe(201);
        expect(res.body.ball.seq).toBe(i + 1);
        expect(res.body.ball.innings).toBe(1);
      }

      // 2nd innings: 2 balls of 4 runs => total 8 >= 7 (chased down, completes match & rolls to cycle 2)
      const chase1 = await request(hookApp)
        .post('/api/matches/test-rollover/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ runs: 4 });
      expect(chase1.status).toBe(201);
      expect(chase1.body.ball.seq).toBe(7);
      expect(chase1.body.ball.innings).toBe(2);

      const chase2 = await request(hookApp)
        .post('/api/matches/test-rollover/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ runs: 4 });
      expect(chase2.status).toBe(201);
      expect(chase2.body.ball.seq).toBe(8);
      expect(chase2.body.ball.innings).toBe(2);
      expect(chase2.body.scorecard.resultText).toContain('Chasing side won');

      // Cycle 2 starts at seq 9 without resetting seq
      const nextCycleBall = await request(hookApp)
        .post('/api/matches/test-rollover/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ runs: 2 });
      expect(nextCycleBall.status).toBe(201);
      expect(nextCycleBall.body.cycle).toBe(2);
      expect(nextCycleBall.body.ball.seq).toBe(9);
      expect(nextCycleBall.body.ball.innings).toBe(1);

      // Replay since=5 spans across cycle boundary; no since returns only current cycle
      const sinceRes = await request(hookApp).get('/api/matches/test-rollover/balls?since=5');
      expect(sinceRes.status).toBe(200);
      expect(sinceRes.body.balls.map((b: { seq: number }) => b.seq)).toEqual([6, 7, 8, 9]);

      const currentCycleRes = await request(hookApp).get('/api/matches/test-rollover/balls');
      expect(currentCycleRes.status).toBe(200);
      expect(currentCycleRes.body.balls.map((b: { seq: number }) => b.seq)).toEqual([9]);

      expect(events).toHaveLength(9);
      expect(events[0].type).toBe('ball');
      expect(hooks.onOverCompleted).toHaveBeenCalledTimes(2);
      expect(hooks.onOverCompleted).toHaveBeenNthCalledWith(1, 'test-rollover', 1, 1, 1);
      expect(hooks.onOverCompleted).toHaveBeenNthCalledWith(2, 'test-rollover', 1, 2, 1);
      expect(hooks.onInningsCompleted).toHaveBeenCalledTimes(2);
      expect(hooks.onBallCreated).toHaveBeenCalledTimes(9);
    } finally {
      unsubscribe();
      await hookBus.close();
      await pool.query(`DELETE FROM matches WHERE id = 'test-rollover'`);
    }
  });

  it('caches GET /api/matches scorecards per match:cycle:nextSeq and invalidates on new ball', async () => {
    const cacheApp = createApp({ pool, bus, jwtSecret: SECRET });
    const querySpy = vi.spyOn(pool, 'query');
    const ballsQueriesForMatch = () =>
      querySpy.mock.calls.filter(
        (call) =>
          typeof call[0] === 'string' &&
          call[0].includes('FROM balls') &&
          Array.isArray(call[1]) &&
          call[1][0] === TEST_MATCH_ID
      ).length;
    try {
      const first = await request(cacheApp).get('/api/matches');
      expect(first.status).toBe(200);
      expect(ballsQueriesForMatch()).toBe(1);
      const matchBallQuery = querySpy.mock.calls.find(
        (call) =>
          typeof call[0] === 'string' &&
          call[0].includes('FROM balls') &&
          Array.isArray(call[1]) &&
          call[1][0] === TEST_MATCH_ID
      );
      expect(String(matchBallQuery?.[0])).toContain('seq <= $3');
      expect((matchBallQuery?.[1] as unknown[])?.[2]).toBe(12);

      querySpy.mockClear();
      const second = await request(cacheApp).get('/api/matches');
      expect(second.status).toBe(200);
      expect(ballsQueriesForMatch()).toBe(0);

      const simRes = await request(cacheApp)
        .post(`/api/matches/${TEST_MATCH_ID}/simulate`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ runs: 4 });
      expect(simRes.status).toBe(201);

      querySpy.mockClear();
      const third = await request(cacheApp).get('/api/matches');
      expect(third.status).toBe(200);
      expect(ballsQueriesForMatch()).toBe(1);
      const updated = third.body.matches.find((m: { id: string }) => m.id === TEST_MATCH_ID);
      expect(updated.nextSeq).toBe(13);
      expect(updated.scorecard.innings1.runs).toBe(24);
    } finally {
      querySpy.mockRestore();
    }
  });

  it('publishes ball events strictly in seq order under concurrent emitBall calls with jittered publish latency', async () => {
    const orderMatchId = 'test-publish-order';
    await pool.query(`DELETE FROM matches WHERE id = $1`, [orderMatchId]);
    await pool.query(
      `INSERT INTO matches (id, title, team_a, team_b, overs_limit, status, current_cycle, current_innings, target_runs, next_seq)
       VALUES ($1, 'Publish Order Test', 'IND', 'AUS', 5, 'live', 1, 1, NULL, 0)`,
      [orderMatchId]
    );

    const publishedSeqs: number[] = [];
    const delayedBus = {
      async publish(_matchId: string, ev: MatchEvent) {
        if (ev.type === 'ball') {
          // Make earlier seqs slower so missing advisory lock would publish out of order
          const delayMs = Math.max(0, (8 - ev.seq) * 15);
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          publishedSeqs.push(ev.seq);
        }
      },
      subscribe() {
        return () => {};
      },
      async close() {},
    };

    try {
      await Promise.all(
        Array.from({ length: 8 }, () => emitBall(pool, delayedBus, orderMatchId, { runs: 1 }))
      );
      expect(publishedSeqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    } finally {
      await pool.query(`DELETE FROM matches WHERE id = $1`, [orderMatchId]);
    }
  });

  it('times out a stalled bus.publish cleanly so advisory lock and PG client are released', async () => {
    const stallMatchId = 'test-publish-timeout';
    await pool.query(`DELETE FROM matches WHERE id = $1`, [stallMatchId]);
    await pool.query(
      `INSERT INTO matches (id, title, team_a, team_b, overs_limit, status, current_cycle, current_innings, target_runs, next_seq)
       VALUES ($1, 'Publish Timeout Test', 'IND', 'AUS', 5, 'live', 1, 1, NULL, 0)`,
      [stallMatchId]
    );

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const stallingBus = {
      publish() {
        return new Promise<void>(() => {});
      },
      subscribe() {
        return () => {};
      },
      async close() {},
    };

    try {
      const start = Date.now();
      const res = await emitBall(pool, stallingBus, stallMatchId, { runs: 2 });
      const elapsedMs = Date.now() - start;
      expect(res.ball.seq).toBe(1);
      expect(elapsedMs).toBeLessThan(3000);
      expect(errSpy).toHaveBeenCalled();

      // Advisory lock must be released so a subsequent emitBall succeeds quickly
      const fastBus = new InMemoryEventBus();
      const res2 = await emitBall(pool, fastBus, stallMatchId, { runs: 1 });
      expect(res2.ball.seq).toBe(2);
      await fastBus.close();
    } finally {
      errSpy.mockRestore();
      await pool.query(`DELETE FROM matches WHERE id = $1`, [stallMatchId]);
    }
  });
});
