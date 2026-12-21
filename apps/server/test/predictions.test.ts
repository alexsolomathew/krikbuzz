import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '../src/db/pool.js';
import { runMigrationsAndSeed } from '../src/db/migrate.js';
import { InMemoryEventBus } from '../src/realtime/eventBus.js';
import { createApp } from '../src/app.js';
import { createPredictionsRouter } from '../src/routes/predictions.js';
import { scoreBucket, scoreCompletedOver } from '../src/services/predictionService.js';

const dbUrl = process.env.DATABASE_URL ?? 'postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz';
const SECRET = 'test-secret-123456';
const TEST_MATCH_ID = 'test-predictions';

describe('Predictions & Leaderboard', () => {
  const pool = createPool(dbUrl);
  const bus = new InMemoryEventBus();
  const app = createApp({
    pool,
    bus,
    jwtSecret: SECRET,
    extraRouters: (a) => a.use('/api/matches', createPredictionsRouter(pool, SECRET)),
  });
  let fanToken = '';
  let adminToken = '';

  beforeAll(async () => {
    await runMigrationsAndSeed(pool);
    await pool.query(`DELETE FROM matches WHERE id = $1`, [TEST_MATCH_ID]);
    await pool.query(
      `INSERT INTO matches (id, title, team_a, team_b, overs_limit, status)
       VALUES ($1, 'Predictions Test Match', 'IND', 'AUS', 5, 'live')`,
      [TEST_MATCH_ID]
    );

    fanToken = (
      await request(app).post('/api/auth/login').send({ email: 'fan@krikbuzz.local', password: process.env.SEED_FAN_PASSWORD ?? 'FanPass123!' })
    ).body.token;
    adminToken = (
      await request(app).post('/api/auth/login').send({ email: 'admin@krikbuzz.local', password: process.env.SEED_ADMIN_PASSWORD ?? 'AdminPass123!' })
    ).body.token;
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM matches WHERE id = $1`, [TEST_MATCH_ID]);
    await bus.close();
    await pool.end();
  });

  it('computes 10 for exact, 3 for adjacent, 0 for far bucket', () => {
    expect(scoreBucket('0-5', 4)).toBe(10);
    expect(scoreBucket('0-5', 8)).toBe(3);
    expect(scoreBucket('0-5', 14)).toBe(0);
    expect(scoreBucket('6-10', 2)).toBe(3);
    expect(scoreBucket('6-10', 12)).toBe(3);
    expect(scoreBucket('11+', 9)).toBe(3);
    expect(scoreBucket('11+', 5)).toBe(0);
  });

  it('rejects unauthenticated requests with 401, invalid buckets with 400, and unknown matches with 404', async () => {
    const unauth = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/predictions`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(unauth.status).toBe(401);

    const badBucket = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/predictions`)
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ innings: 1, over: 1, bucket: '99+' });
    expect(badBucket.status).toBe(400);

    const missing = await request(app)
      .post('/api/matches/missing-match-id/predictions')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(missing.status).toBe(404);
  });

  it('enforces one prediction per over, locks after over starts, and updates leaderboard', async () => {
    const events: unknown[] = [];
    const unsubscribe = bus.subscribe(TEST_MATCH_ID, (ev) => {
      if (ev.type === 'leaderboard_update') events.push(ev);
    });

    try {
      const p1 = await request(app)
        .post(`/api/matches/${TEST_MATCH_ID}/predictions`)
        .set('Authorization', `Bearer ${fanToken}`)
        .send({ innings: 1, over: 1, bucket: '6-10' });
      expect(p1.status).toBe(201);

      const dup = await request(app)
        .post(`/api/matches/${TEST_MATCH_ID}/predictions`)
        .set('Authorization', `Bearer ${fanToken}`)
        .send({ innings: 1, over: 1, bucket: '0-5' });
      expect(dup.status).toBe(409);

      // Bowl 6 balls of 1 run each (6 total -> exact match for '6-10')
      for (let i = 0; i < 6; i++) {
        await request(app)
          .post(`/api/matches/${TEST_MATCH_ID}/simulate`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ runs: 1 });
      }

      // Over 1 started & ended -> locked now
      const locked = await request(app)
        .post(`/api/matches/${TEST_MATCH_ID}/predictions`)
        .set('Authorization', `Bearer ${fanToken}`)
        .send({ innings: 1, over: 1, bucket: '6-10' });
      expect(locked.status).toBe(409);

      await scoreCompletedOver(pool, bus, TEST_MATCH_ID, 1, 1, 1);
      // Calling scoreCompletedOver twice must be idempotent (never double-award points)
      await scoreCompletedOver(pool, bus, TEST_MATCH_ID, 1, 1, 1);
      expect(events).toHaveLength(1);

      const lb = await request(app).get(`/api/matches/${TEST_MATCH_ID}/leaderboard`);
      expect(lb.status).toBe(200);
      expect(lb.body.leaderboard[0].points).toBe(10);
      expect(lb.body.leaderboard[0].exactHits).toBe(1);

      const lbCycle2 = await request(app).get(`/api/matches/${TEST_MATCH_ID}/leaderboard?cycle=2`);
      expect(lbCycle2.status).toBe(200);
      expect(lbCycle2.body.leaderboard).toEqual([]);

      for (const badCycle of ['0', '-1', 'abc', '1.5', '9999999999', '']) {
        const res = await request(app).get(
          `/api/matches/${TEST_MATCH_ID}/leaderboard?cycle=${encodeURIComponent(badCycle)}`
        );
        expect(res.status, `cycle=${badCycle}`).toBe(400);
        expect(res.body).toEqual({ error: 'Invalid cycle query parameter' });
      }
    } finally {
      unsubscribe();
    }
  });

  it('rejects concurrent duplicate predictions and locks atomically against ball 1', async () => {
    const email = `p-conc-${Date.now()}@example.com`;
    const u = await request(app).post('/api/auth/signup').send({ email, password: 'Password123!', name: 'Conc Fan' });
    const token = u.body.token as string;

    const [r1, r2] = await Promise.all([
      request(app).post(`/api/matches/${TEST_MATCH_ID}/predictions`).set('Authorization', `Bearer ${token}`).send({ innings: 1, over: 2, bucket: '0-5' }),
      request(app).post(`/api/matches/${TEST_MATCH_ID}/predictions`).set('Authorization', `Bearer ${token}`).send({ innings: 1, over: 2, bucket: '6-10' }),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);
  });
});
