import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '../src/db/pool.js';
import { runMigrationsAndSeed } from '../src/db/migrate.js';
import { InMemoryEventBus } from '../src/realtime/eventBus.js';
import { createApp } from '../src/app.js';
import { createAskRouter } from '../src/routes/ask.js';
import { signToken } from '../src/services/authService.js';
import { InMemoryRateLimiter } from '../src/services/rateLimitService.js';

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

    const clippedAi = {
      async generateText() {
        return 'India is currently';
      },
    };
    const clippedApp = createApp({
      pool,
      bus,
      jwtSecret: SECRET,
      extraRouters: (a) => a.use('/api/matches', createAskRouter(pool, clippedAi)),
    });
    const clippedRes = await request(clippedApp)
      .post(`/api/matches/${TEST_MATCH_ID}/ask`)
      .send({ question: 'Who is the top scorer?' });
    expect(clippedRes.status).toBe(200);
    expect(clippedRes.body.grounded).toBe(true);
    expect(clippedRes.body.answer).toContain('R. Sharma');
    expect(clippedRes.body.answer).toContain('8 runs');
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

  it('routes specific batter/bowler lookups, target, wickets, boundaries, and rain out-of-scope refusal', async () => {
    const batterRes = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/ask`)
      .send({ question: 'How many runs has Sharma scored?' });
    expect(batterRes.status).toBe(200);
    expect(batterRes.body.grounded).toBe(true);
    expect(batterRes.body.answer).toContain('R. Sharma');
    expect(batterRes.body.answer).toContain('8');
    expect(batterRes.body.answer).toContain('SR');

    const bowlerRes = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/ask`)
      .send({ question: 'How has Starc bowled so far?' });
    expect(bowlerRes.status).toBe(200);
    expect(bowlerRes.body.grounded).toBe(true);
    expect(bowlerRes.body.answer).toContain('M. Starc');
    expect(bowlerRes.body.answer).toContain('0.2');

    const inn1TargetRes = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/ask`)
      .send({ question: 'What is the target?' });
    expect(inn1TargetRes.status).toBe(200);
    expect(inn1TargetRes.body.answer).toContain('Innings 1 is still in progress');

    const boundaryRes = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/ask`)
      .send({ question: 'How many sixes have been hit?' });
    expect(boundaryRes.status).toBe(200);
    expect(boundaryRes.body.answer).toContain('1 six(es)');

    const rainRes = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/ask`)
      .send({ question: 'Is there rain expected today?' });
    expect(rainRes.status).toBe(200);
    expect(rainRes.body.answer.toLowerCase()).toMatch(/cannot answer|recorded match data/);

    const chaseMatchId = 'test-ask-chase';
    await pool.query(`DELETE FROM matches WHERE id = $1`, [chaseMatchId]);
    await pool.query(
      `INSERT INTO matches (id, title, team_a, team_b, overs_limit, status, current_cycle, current_innings, target_runs, next_seq)
       VALUES ($1, 'Ask Chase Test', 'IND', 'AUS', 5, 'live', 1, 2, 20, 3)`,
      [chaseMatchId]
    );
    await pool.query(
      `INSERT INTO balls (match_id, cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras, extra_type, total_runs, is_wicket, wicket_kind, dismissed_player, striker, non_striker, bowler)
       VALUES
       ($1, 1, 1, 1, 1, 1, true, 6, 0, 'none', 6, false, NULL, NULL, 'R. Sharma', 'Y. Jaiswal', 'M. Starc'),
       ($1, 1, 2, 2, 1, 1, true, 4, 0, 'none', 4, false, NULL, NULL, 'T. Head', 'M. Marsh', 'J. Bumrah'),
       ($1, 1, 3, 2, 1, 2, true, 0, 0, 'none', 0, true, 'bowled', 'T. Head', 'T. Head', 'M. Marsh', 'J. Bumrah')`,
      [chaseMatchId]
    );
    try {
      const targetRes = await request(app)
        .post(`/api/matches/${chaseMatchId}/ask`)
        .send({ question: 'How many runs needed to win?' });
      expect(targetRes.status).toBe(200);
      expect(targetRes.body.answer).toContain('20');
      expect(targetRes.body.answer).toContain('16');

      const wicketsRes = await request(app)
        .post(`/api/matches/${chaseMatchId}/ask`)
        .send({ question: 'What is the fall of wickets?' });
      expect(wicketsRes.status).toBe(200);
      expect(wicketsRes.body.answer).toContain('T. Head');
      expect(wicketsRes.body.answer).toContain('1-4');

      const headRes = await request(app)
        .post(`/api/matches/${chaseMatchId}/ask`)
        .send({ question: 'How did Head do?' });
      expect(headRes.status).toBe(200);
      expect(headRes.body.answer).toContain('T. Head');
      expect(headRes.body.answer).toContain('out (bowled)');
    } finally {
      await pool.query(`DELETE FROM matches WHERE id = $1`, [chaseMatchId]);
    }
  });

  it('enforces 30 requests per 60s rate limit when rateLimiter is configured', async () => {
    const limiter = new InMemoryRateLimiter();
    const limitedApp = createApp({
      pool,
      bus,
      jwtSecret: SECRET,
      extraRouters: (a) => a.use('/api/matches', createAskRouter(pool, undefined, limiter, SECRET)),
    });

    // Rotating :id segments must NOT bypass the actor-scoped rate limit (ratelimit:ask:<actor>)
    for (let i = 0; i < 30; i += 1) {
      const res = await request(limitedApp)
        .post(`/api/matches/${i === 0 ? TEST_MATCH_ID : `fake-match-${i}`}/ask`)
        .set('X-Forwarded-For', '203.0.113.10')
        .send({ question: 'What is the score?' });
      expect(res.status).toBe(200);
    }

    const blocked = await request(limitedApp)
      .post(`/api/matches/${TEST_MATCH_ID}/ask`)
      .set('X-Forwarded-For', '203.0.113.10')
      .send({ question: 'What is the score?' });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toBe('Rate limit exceeded for Ask the Match. Please wait a minute.');

    // Different forwarded IP (trust proxy = 1) gets its own quota
    const otherIp = await request(limitedApp)
      .post(`/api/matches/${TEST_MATCH_ID}/ask`)
      .set('X-Forwarded-For', '203.0.113.11')
      .send({ question: 'What is the score?' });
    expect(otherIp.status).toBe(200);

    // Authenticated Bearer user gets a separate req.user.id bucket even from the blocked IP
    const userToken = signToken({ id: 'fan-rate-test', email: 'fan@test.local', name: 'Fan', role: 'fan' }, SECRET);
    const authed = await request(limitedApp)
      .post(`/api/matches/${TEST_MATCH_ID}/ask`)
      .set('X-Forwarded-For', '203.0.113.10')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ question: 'What is the score?' });
    expect(authed.status).toBe(200);
  });

  it('refuses out-of-scope questions even at 0 balls and uses word boundaries for all-rounder clues', async () => {
    const emptyMatchId = 'test-ask-empty';
    const allRounderMatchId = 'test-ask-allrounder';
    await pool.query(`DELETE FROM matches WHERE id IN ($1, $2)`, [emptyMatchId, allRounderMatchId]);
    await pool.query(
      `INSERT INTO matches (id, title, team_a, team_b, overs_limit, status, current_cycle, current_innings, next_seq)
       VALUES ($1, 'Empty Match', 'IND', 'AUS', 5, 'live', 1, 1, 0),
              ($2, 'Allrounder Match', 'IND', 'AUS', 5, 'live', 1, 2, 2)`,
      [emptyMatchId, allRounderMatchId]
    );
    await pool.query(
      `INSERT INTO balls (match_id, cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras, extra_type, total_runs, is_wicket, wicket_kind, dismissed_player, striker, non_striker, bowler)
       VALUES
       ($1, 1, 1, 1, 1, 1, true, 6, 0, 'none', 6, false, NULL, NULL, 'H. Pandya', 'R. Jadeja', 'M. Starc'),
       ($1, 1, 2, 2, 1, 1, true, 0, 0, 'none', 0, true, 'bowled', 'T. Head', 'T. Head', 'M. Marsh', 'H. Pandya')`,
      [allRounderMatchId]
    );

    try {
      const rainEmpty = await request(app)
        .post(`/api/matches/${emptyMatchId}/ask`)
        .send({ question: 'Will it rain today?' });
      expect(rainEmpty.status).toBe(200);
      expect(rainEmpty.body.answer.toLowerCase()).toMatch(/cannot answer|recorded match data/);

      // "overall" contains "over" — must NOT falsely trigger wantsBowling
      const overallBat = await request(app)
        .post(`/api/matches/${allRounderMatchId}/ask`)
        .send({ question: 'How did Pandya do overall?' });
      expect(overallBat.status).toBe(200);
      expect(overallBat.body.answer).toContain('H. Pandya: 6 runs');

      // "outside" contains "out" — must NOT falsely trigger wantsBatting when bowling keyword is present
      const bowlRes = await request(app)
        .post(`/api/matches/${allRounderMatchId}/ask`)
        .send({ question: 'How did Pandya bowl outside the powerplay?' });
      expect(bowlRes.status).toBe(200);
      expect(bowlRes.body.answer).toContain('H. Pandya: 1/0');

      const centuryRes = await request(app)
        .post(`/api/matches/${allRounderMatchId}/ask`)
        .send({ question: 'How many centuries has Pandya scored?' });
      expect(centuryRes.status).toBe(200);
      expect(centuryRes.body.answer.toLowerCase()).toMatch(/cannot answer|recorded match data/);

      const doingRes = await request(app)
        .post(`/api/matches/${allRounderMatchId}/ask`)
        .send({ question: 'How is the batting team doing right now?' });
      expect(doingRes.status).toBe(200);
      expect(doingRes.body.answer).toContain('Current score');
    } finally {
      await pool.query(`DELETE FROM matches WHERE id IN ($1, $2)`, [emptyMatchId, allRounderMatchId]);
    }
  });

  it('falls back to previous cycle stats when current cycle just rolled over to 0 balls', async () => {
    const rolloverMatchId = 'test-ask-cycle-rollover';
    await pool.query(`DELETE FROM matches WHERE id = $1`, [rolloverMatchId]);
    await pool.query(
      `INSERT INTO matches (id, title, team_a, team_b, overs_limit, status, current_cycle, current_innings, next_seq)
       VALUES ($1, 'Rollover Ask Match', 'IND', 'AUS', 5, 'live', 2, 1, 2)`,
      [rolloverMatchId]
    );
    await pool.query(
      `INSERT INTO balls (match_id, cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras, extra_type, total_runs, striker, non_striker, bowler)
       VALUES
       ($1, 1, 1, 1, 1, 1, true, 6, 0, 'none', 6, 'R. Sharma', 'Y. Jaiswal', 'M. Starc'),
       ($1, 1, 2, 1, 1, 2, true, 4, 0, 'none', 4, 'R. Sharma', 'Y. Jaiswal', 'M. Starc')`,
      [rolloverMatchId]
    );

    try {
      const topRes = await request(app)
        .post(`/api/matches/${rolloverMatchId}/ask`)
        .send({ question: 'Who is the top scorer?' });
      expect(topRes.status).toBe(200);
      expect(topRes.body.grounded).toBe(true);
      expect(topRes.body.answer).toContain('New match cycle just started');
      expect(topRes.body.answer).toContain('R. Sharma');
      expect(topRes.body.answer).toContain('10');

      const rainRes = await request(app)
        .post(`/api/matches/${rolloverMatchId}/ask`)
        .send({ question: 'Will it rain today?' });
      expect(rainRes.status).toBe(200);
      expect(rainRes.body.answer.toLowerCase()).toMatch(/cannot answer|recorded match data/);
    } finally {
      await pool.query(`DELETE FROM matches WHERE id = $1`, [rolloverMatchId]);
    }
  });

  it('handles "who would win", "top wiket scorer", and "who hit last six" accurately in deterministic fallback', async () => {
    const matchId = 'test-ask-routing-fixes';
    await pool.query(`DELETE FROM matches WHERE id = $1`, [matchId]);
    await pool.query(
      `INSERT INTO matches (id, title, team_a, team_b, overs_limit, status, current_cycle, current_innings, next_seq)
       VALUES ($1, 'Routing Fixes Match', 'IND', 'AUS', 5, 'live', 1, 1, 2)`,
      [matchId]
    );
    await pool.query(
      `INSERT INTO balls (match_id, cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras, extra_type, total_runs, is_wicket, wicket_kind, dismissed_player, striker, non_striker, bowler)
       VALUES
       ($1, 1, 1, 1, 1, 1, true, 6, 0, 'none', 6, false, NULL, NULL, 'R. Sharma', 'Y. Jaiswal', 'M. Starc'),
       ($1, 1, 2, 1, 1, 2, true, 0, 0, 'none', 0, true, 'bowled', 'R. Sharma', 'R. Sharma', 'Y. Jaiswal', 'M. Starc')`,
      [matchId]
    );

    try {
      const wouldWin = await request(app)
        .post(`/api/matches/${matchId}/ask`)
        .send({ question: 'who would win' });
      expect(wouldWin.status).toBe(200);
      expect(wouldWin.body.answer.toLowerCase()).toMatch(/cannot answer|recorded match data/);

      const wiketScorer = await request(app)
        .post(`/api/matches/${matchId}/ask`)
        .send({ question: 'top wiket scorer' });
      expect(wiketScorer.status).toBe(200);
      expect(wiketScorer.body.answer).toContain('Leading bowler is M. Starc');
      expect(wiketScorer.body.answer).toContain('1 wicket(s)');

      const lastSix = await request(app)
        .post(`/api/matches/${matchId}/ask`)
        .send({ question: 'who hit last six' });
      expect(lastSix.status).toBe(200);
      expect(lastSix.body.answer).toContain('Last six was hit by R. Sharma off M. Starc');

      const typoTop = await request(app)
        .post(`/api/matches/${matchId}/ask`)
        .send({ question: 'wh ois top scrorer' });
      expect(typoTop.status).toBe(200);
      expect(typoTop.body.answer).toContain('Top scorer is R. Sharma');

      const typoWeather = await request(app)
        .post(`/api/matches/${matchId}/ask`)
        .send({ question: 'wether in adelaide?' });
      expect(typoWeather.status).toBe(200);
      expect(typoWeather.body.answer.toLowerCase()).toMatch(/cannot answer|recorded match data/);

      const typoPlayer = await request(app)
        .post(`/api/matches/${matchId}/ask`)
        .send({ question: 'how many rns did shrma get' });
      expect(typoPlayer.status).toBe(200);
      expect(typoPlayer.body.answer).toContain('R. Sharma: 6 runs');

      const bestEach = await request(app)
        .post(`/api/matches/${matchId}/ask`)
        .send({ question: 'best player from each team' });
      expect(bestEach.status).toBe(200);
      expect(bestEach.body.answer).toContain('IND: R. Sharma');
      expect(bestEach.body.answer).toContain('AUS: not batted yet');
    } finally {
      await pool.query(`DELETE FROM matches WHERE id = $1`, [matchId]);
    }
  });
});
