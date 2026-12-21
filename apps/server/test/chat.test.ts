import crypto from 'node:crypto';
import { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { runMigrationsAndSeed } from '../src/db/migrate.js';
import { createPool } from '../src/db/pool.js';
import { InMemoryEventBus, type MatchEvent } from '../src/realtime/eventBus.js';
import { createChatRouter } from '../src/routes/chat.js';
import type { AIClient } from '../src/services/aiClient.js';
import { createRedisRateLimiter, InMemoryRateLimiter } from '../src/services/rateLimitService.js';

const dbUrl = process.env.DATABASE_URL ?? 'postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz';
const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
const SECRET = 'test-secret-123456';
const TEST_MATCH_ID = 'test-chat';

describe('Fan Chat rate limit and 422 moderation', () => {
  const pool = createPool(dbUrl);
  const bus = new InMemoryEventBus();
  const rateLimiter = new InMemoryRateLimiter();
  const app = createApp({
    pool,
    bus,
    jwtSecret: SECRET,
    extraRouters: (a) => a.use('/api/matches', createChatRouter(pool, bus, rateLimiter, SECRET)),
  });
  let fanToken = '';

  beforeAll(async () => {
    await runMigrationsAndSeed(pool);
    await pool.query(`DELETE FROM matches WHERE id = $1`, [TEST_MATCH_ID]);
    await pool.query(
      `INSERT INTO matches (id, title, team_a, team_b, overs_limit, status)
       VALUES ($1, 'Chat Test Match', 'IND', 'AUS', 5, 'live')`,
      [TEST_MATCH_ID]
    );
    fanToken = (
      await request(app)
        .post('/api/auth/login')
        .send({ email: 'fan@krikbuzz.local', password: process.env.SEED_FAN_PASSWORD ?? 'FanPass123!' })
    ).body.token;
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM matches WHERE id = $1`, [TEST_MATCH_ID]);
    await bus.close();
    await pool.end();
  });

  it('rejects unauthenticated requests with 401, invalid payloads with 400, and unknown matches with 404', async () => {
    const unauth = await request(app).post(`/api/matches/${TEST_MATCH_ID}/chat`).send({ text: 'Hello' });
    expect(unauth.status).toBe(401);

    const empty = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/chat`)
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: '   ' });
    expect(empty.status).toBe(400);

    const tooLong = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/chat`)
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'a'.repeat(301) });
    expect(tooLong.status).toBe(400);

    const missing = await request(app)
      .post('/api/matches/missing-match-id/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'Hello' });
    expect(missing.status).toBe(404);
  });

  it('returns 422 on abusive chat without consuming rate limit, enforces 5/10s (429 on 6th), publishes event, and lists history', async () => {
    const events: MatchEvent[] = [];
    const unsubscribe = bus.subscribe(TEST_MATCH_ID, (ev) => {
      if (ev.type === 'chat_message') events.push(ev);
    });

    try {
      const abused = await request(app)
        .post(`/api/matches/${TEST_MATCH_ID}/chat`)
        .set('Authorization', `Bearer ${fanToken}`)
        .send({ text: 'you are an idiot' });
      expect(abused.status).toBe(422);

      for (let i = 1; i <= 5; i++) {
        const ok = await request(app)
          .post(`/api/matches/${TEST_MATCH_ID}/chat`)
          .set('Authorization', `Bearer ${fanToken}`)
          .send({ text: `Go India #${i}` });
        expect(ok.status).toBe(201);
        expect(ok.body.message.text).toBe(`Go India #${i}`);
        expect(typeof ok.body.message.createdAt).toBe('string');
      }

      const limited = await request(app)
        .post(`/api/matches/${TEST_MATCH_ID}/chat`)
        .set('Authorization', `Bearer ${fanToken}`)
        .send({ text: 'Message 6' });
      expect(limited.status).toBe(429);

      expect(events).toHaveLength(5);
      expect(events[0].type === 'chat_message' && events[0].message.text).toBe('Go India #1');

      const history = await request(app).get(`/api/matches/${TEST_MATCH_ID}/chat`);
      expect(history.status).toBe(200);
      expect(history.body.messages).toHaveLength(5);
      expect(history.body.messages.map((m: { text: string }) => m.text)).toEqual([
        'Go India #1',
        'Go India #2',
        'Go India #3',
        'Go India #4',
        'Go India #5',
      ]);
    } finally {
      unsubscribe();
    }
  });

  it('returns 422 when LLM moderation flags a message and 503 when strict mode AI is unavailable', async () => {
    const flaggingAi: AIClient = {
      async generateText() {
        return JSON.stringify({ allowed: false, reason: 'Targeted harassment' });
      },
    };
    const strictUnavailableAi: AIClient = {
      async generateText() {
        return null;
      },
    };

    const llmApp = createApp({
      pool,
      bus,
      jwtSecret: SECRET,
      extraRouters: (a) =>
        a.use('/api/matches', createChatRouter(pool, bus, new InMemoryRateLimiter(), SECRET, flaggingAi)),
    });

    const blocked = await request(llmApp)
      .post(`/api/matches/${TEST_MATCH_ID}/chat`)
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'Subtle toxic remark' });
    expect(blocked.status).toBe(422);
    expect(blocked.body.error).toBe('Targeted harassment');

    const strictApp = createApp({
      pool,
      bus,
      jwtSecret: SECRET,
      extraRouters: (a) =>
        a.use(
          '/api/matches',
          createChatRouter(pool, bus, new InMemoryRateLimiter(), SECRET, strictUnavailableAi, 'strict')
        ),
    });

    const unavailable = await request(strictApp)
      .post(`/api/matches/${TEST_MATCH_ID}/chat`)
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'Clean cheering message' });
    expect(unavailable.status).toBe(503);
  });

  it('enforces sliding-window 5/10s rate limit via Redis', async () => {
    const redis = new Redis(redisUrl);
    const limiter = createRedisRateLimiter(redis);
    const key = `ratelimit:test-chat:${crypto.randomUUID()}`;

    try {
      for (let i = 0; i < 5; i++) {
        expect(await limiter.allow(key, 5, 10_000)).toBe(true);
      }
      expect(await limiter.allow(key, 5, 10_000)).toBe(false);
    } finally {
      await redis.del(key);
      await redis.quit();
    }
  });
});
