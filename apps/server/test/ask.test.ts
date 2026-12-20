import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '../src/db/pool.js';
import { runMigrationsAndSeed } from '../src/db/migrate.js';
import { InMemoryEventBus } from '../src/realtime/eventBus.js';
import { createApp } from '../src/app.js';
import { createAskRouter } from '../src/routes/ask.js';

const dbUrl = process.env.DATABASE_URL ?? 'postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz';
const SECRET = 'test-secret-123456';
const TEST_MATCH_ID = 'test-ask';

describe('Ask the match grounding & refusal', () => {
  const pool = createPool(dbUrl);
  const bus = new InMemoryEventBus();
  const app = createApp({
    pool,
    bus,
    jwtSecret: SECRET,
    extraRouters: (a) => a.use('/api/matches', createAskRouter(pool)),
  });

  beforeAll(async () => {
    await runMigrationsAndSeed(pool);
    await pool.query(`DELETE FROM matches WHERE id = $1`, [TEST_MATCH_ID]);
    await pool.query(
      `INSERT INTO matches (id, title, team_a, team_b, overs_limit, status)
       VALUES ($1, 'Ask Test Match', 'IND', 'AUS', 5, 'live')`,
      [TEST_MATCH_ID]
    );
    await pool.query(
      `INSERT INTO balls (match_id, cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras, extra_type, total_runs, striker, non_striker, bowler)
       VALUES
       ($1, 1, 1, 1, 1, 1, true, 6, 0, 'none', 6, 'R. Sharma', 'Y. Jaiswal', 'M. Starc'),
       ($1, 1, 2, 1, 1, 2, true, 2, 0, 'none', 2, 'R. Sharma', 'Y. Jaiswal', 'M. Starc')`,
      [TEST_MATCH_ID]
    );
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM matches WHERE id = $1`, [TEST_MATCH_ID]);
    await bus.close();
    await pool.end();
  });

  it('answers top scorer accurately from stored DB data and refuses unavailable facts', async () => {
    const topRes = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/ask`)
      .send({ question: 'Who is the top scorer?' });
    expect(topRes.status).toBe(200);
    expect(topRes.body.grounded).toBe(true);
    expect(topRes.body.answer).toContain('R. Sharma');
    expect(topRes.body.answer).toContain('8');

    const refuseRes = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/ask`)
      .send({ question: 'What is the stadium weather temperature right now?' });
    expect(refuseRes.status).toBe(200);
    expect(refuseRes.body.answer.toLowerCase()).toMatch(/not available|cannot answer|recorded match data/);
  });

  it('rejects hallucinated LLM numbers not present in verified match snapshot', async () => {
    const hallucinatingAi = {
      async generateText() {
        return 'R. Sharma has scored 142 runs off 55 balls at a strike rate of 258.18.';
      },
    };
    const guardedApp = createApp({
      pool,
      bus,
      jwtSecret: SECRET,
      extraRouters: (a) => a.use('/api/matches', createAskRouter(pool, hallucinatingAi)),
    });
    const res = await request(guardedApp)
      .post(`/api/matches/${TEST_MATCH_ID}/ask`)
      .send({ question: 'Who is the top scorer?' });
    expect(res.status).toBe(200);
    expect(res.body.grounded).toBe(true);
    // Must fall back to verified DB stats (8 runs), never return invented 142
    expect(res.body.answer).toContain('8');
    expect(res.body.answer).not.toContain('142');
  });

  it('accepts grounded LLM replies and handles unknown matches and invalid payloads', async () => {
    const groundedAi = {
      async generateText() {
        return 'R. Sharma leads the scoring with 8 runs off 2 balls.';
      },
    };
    const aiApp = createApp({
      pool,
      bus,
      jwtSecret: SECRET,
      extraRouters: (a) => a.use('/api/matches', createAskRouter(pool, groundedAi)),
    });

    const okRes = await request(aiApp)
      .post(`/api/matches/${TEST_MATCH_ID}/ask`)
      .send({ question: 'Who is the top scorer?' });
    expect(okRes.status).toBe(200);
    expect(okRes.body).toEqual({
      answer: 'R. Sharma leads the scoring with 8 runs off 2 balls.',
      grounded: true,
    });

    const missingRes = await request(app)
      .post('/api/matches/nonexistent-match-id/ask')
      .send({ question: 'What is the current score?' });
    expect(missingRes.status).toBe(200);
    expect(missingRes.body.grounded).toBe(false);

    const badRes = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/ask`)
      .send({ question: 'a' });
    expect(badRes.status).toBe(400);
  });
});
