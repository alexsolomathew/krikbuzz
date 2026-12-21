import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '../src/db/pool.js';
import { runMigrationsAndSeed } from '../src/db/migrate.js';
import { InMemoryEventBus, type MatchEvent } from '../src/realtime/eventBus.js';
import { emitBall } from '../src/services/ballService.js';
import { tickSimulator } from '../src/simulator.js';

const dbUrl = process.env.DATABASE_URL ?? 'postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz';
const TEST_MATCH_ID = 'test-simulator';

describe('Simulator continuous loop', () => {
  const pool = createPool(dbUrl);
  const bus = new InMemoryEventBus();

  beforeAll(async () => {
    await runMigrationsAndSeed(pool);
    await pool.query(`DELETE FROM balls WHERE match_id = $1`, [TEST_MATCH_ID]);
    await pool.query(
      `INSERT INTO matches (id, title, team_a, team_b, overs_limit, status, current_cycle, current_innings, target_runs, next_seq)
       VALUES ($1, 'Simulator Test T5', 'IND', 'AUS', 5, 'live', 1, 1, NULL, 0)
       ON CONFLICT (id) DO UPDATE
       SET overs_limit = 5, status = 'live', current_cycle = 1, current_innings = 1, target_runs = NULL, next_seq = 0`,
      [TEST_MATCH_ID]
    );
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM balls WHERE match_id = $1`, [TEST_MATCH_ID]);
    await pool.query(`DELETE FROM matches WHERE id = $1`, [TEST_MATCH_ID]);
    await bus.close();
    await pool.end();
  });

  it('increments seq monotonically across cycle rollover', async () => {
    // 10 wickets per innings -> 20 balls finishes cycle 1; 21st ball starts cycle 2 innings 1
    let lastSeq = 0;
    for (let i = 0; i < 21; i++) {
      const res = await emitBall(pool, bus, TEST_MATCH_ID, { isWicket: true, wicketKind: 'bowled' });
      expect(res.ball.seq).toBe(lastSeq + 1);
      lastSeq = res.ball.seq;
    }
    const m = await pool.query(`SELECT current_cycle, current_innings, next_seq FROM matches WHERE id = $1`, [
      TEST_MATCH_ID,
    ]);
    expect(m.rows[0].current_cycle).toBe(2);
    expect(m.rows[0].current_innings).toBe(1);
    expect(m.rows[0].next_seq).toBe(21);
  });

  it('tickSimulator emits a ball and publishes a match event without resetting seq', async () => {
    const events: MatchEvent[] = [];
    const unsubscribe = bus.subscribe(TEST_MATCH_ID, (ev) => events.push(ev));
    try {
      await tickSimulator(pool, bus, undefined, TEST_MATCH_ID, {});
    } finally {
      unsubscribe();
    }

    const ballEvents = events.filter((ev) => ev.type === 'ball');
    expect(ballEvents).toHaveLength(1);
    if (ballEvents[0]?.type === 'ball') {
      expect(ballEvents[0].ball.seq).toBe(22);
    }

    const m = await pool.query(`SELECT next_seq FROM matches WHERE id = $1`, [TEST_MATCH_ID]);
    expect(m.rows[0].next_seq).toBe(22);
  });
});
