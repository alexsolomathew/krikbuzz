import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPool } from '../src/db/pool.js';
import { runMigrationsAndSeed } from '../src/db/migrate.js';
import { InMemoryEventBus } from '../src/realtime/eventBus.js';
import {
  enqueueBallCommentary,
  enqueueInningsSummary,
  generateFallbackCommentary,
} from '../src/services/commentaryService.js';
import type { AIClient } from '../src/services/aiClient.js';
import type { BallRow } from '../src/domain/cricketEngine.js';

const dbUrl = process.env.DATABASE_URL ?? 'postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz';
const TEST_MATCH_ID = 'test-commentary';

describe('Commentary & Innings Summary', () => {
  const pool = createPool(dbUrl);
  const bus = new InMemoryEventBus();

  beforeAll(async () => {
    await runMigrationsAndSeed(pool);
    await pool.query(`DELETE FROM balls WHERE match_id = $1`, [TEST_MATCH_ID]);
    await pool.query(
      `INSERT INTO matches (id, title, team_a, team_b, overs_limit)
       VALUES ($1, 'Commentary Test Match', 'India', 'Australia', 5)
       ON CONFLICT (id) DO NOTHING`,
      [TEST_MATCH_ID]
    );
    await pool.query(
      `INSERT INTO balls (match_id, cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras, extra_type, total_runs, striker, non_striker, bowler)
       VALUES ($1, 1, 1, 1, 1, 1, true, 4, 0, 'none', 4, 'R. Sharma', 'Y. Jaiswal', 'M. Starc'),
              ($1, 1, 2, 1, 1, 2, true, 1, 0, 'none', 1, 'R. Sharma', 'Y. Jaiswal', 'M. Starc')`,
      [TEST_MATCH_ID]
    );
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM balls WHERE match_id = $1`, [TEST_MATCH_ID]);
    await pool.query(`DELETE FROM matches WHERE id = $1`, [TEST_MATCH_ID]);
    await bus.close();
    await pool.end();
  });

  it('persists 1-line commentary and publishes ball_commentary event', async () => {
    const events: unknown[] = [];
    const unsub = bus.subscribe(TEST_MATCH_ID, (ev) => events.push(ev));

    const ball: BallRow = {
      seq: 1,
      cycle: 1,
      innings: 1,
      over_num: 1,
      ball_in_over: 1,
      is_legal: true,
      runs_bat: 4,
      extras: 0,
      extra_type: 'none',
      total_runs: 4,
      is_wicket: false,
      wicket_kind: null,
      dismissed_player: null,
      striker: 'R. Sharma',
      non_striker: 'Y. Jaiswal',
      bowler: 'M. Starc',
      commentary: null,
    };

    await enqueueBallCommentary(pool, bus, TEST_MATCH_ID, ball);
    unsub();

    const row = await pool.query(`SELECT commentary, commentary_source FROM balls WHERE match_id = $1 AND seq = 1`, [TEST_MATCH_ID]);
    expect(row.rows[0].commentary).toContain('R. Sharma');
    expect(row.rows[0].commentary_source).toBe('template');
    expect(events.some((e) => (e as { type: string }).type === 'ball_commentary')).toBe(true);
  });

  it('uses AIClient on every ball by default (mode=all) and skips low-signal balls in high-signal mode', async () => {
    const ai: AIClient = {
      generateText: vi.fn().mockResolvedValue('0.1 Starc beaten! Sharma cracks a boundary through cover.'),
    };

    const fourBall: BallRow = {
      seq: 1,
      cycle: 1,
      innings: 1,
      over_num: 1,
      ball_in_over: 1,
      is_legal: true,
      runs_bat: 4,
      extras: 0,
      extra_type: 'none',
      total_runs: 4,
      is_wicket: false,
      wicket_kind: null,
      dismissed_player: null,
      striker: 'R. Sharma',
      non_striker: 'Y. Jaiswal',
      bowler: 'M. Starc',
      commentary: null,
    };

    await enqueueBallCommentary(pool, bus, TEST_MATCH_ID, fourBall, ai);
    expect(ai.generateText).toHaveBeenCalledTimes(1);

    const singleBall: BallRow = {
      ...fourBall,
      seq: 2,
      ball_in_over: 2,
      runs_bat: 1,
      total_runs: 1,
    };

    // Default mode ('all') calls AI even on routine 1-run deliveries
    await enqueueBallCommentary(pool, bus, TEST_MATCH_ID, singleBall, ai);
    expect(ai.generateText).toHaveBeenCalledTimes(2);

    const aiRow = await pool.query(`SELECT commentary, commentary_source FROM balls WHERE match_id = $1 AND seq = 2`, [TEST_MATCH_ID]);
    expect(aiRow.rows[0].commentary).toBe('0.1 Starc beaten! Sharma cracks a boundary through cover.');
    expect(aiRow.rows[0].commentary_source).toBe('ai');

    // Explicit 'high-signal' mode skips AI on routine 1-run deliveries and persists deterministic fallback
    await enqueueBallCommentary(pool, bus, TEST_MATCH_ID, singleBall, ai, 'high-signal');
    expect(ai.generateText).toHaveBeenCalledTimes(2);

    const fallbackRow = await pool.query(`SELECT commentary, commentary_source FROM balls WHERE match_id = $1 AND seq = 2`, [TEST_MATCH_ID]);
    expect(fallbackRow.rows[0].commentary).toBe(generateFallbackCommentary(singleBall));
    expect(fallbackRow.rows[0].commentary_source).toBe('template');
  });

  it('falls back immediately to deterministic commentary when AI returns null or throws', async () => {
    const nullAi: AIClient = {
      generateText: vi.fn().mockResolvedValue(null),
    };
    const throwingAi: AIClient = {
      generateText: vi.fn().mockRejectedValue(new Error('LLM timeout')),
    };
    const singleBall: BallRow = {
      seq: 2,
      cycle: 1,
      innings: 1,
      over_num: 1,
      ball_in_over: 2,
      is_legal: true,
      runs_bat: 1,
      extras: 0,
      extra_type: 'none',
      total_runs: 1,
      is_wicket: false,
      wicket_kind: null,
      dismissed_player: null,
      striker: 'R. Sharma',
      non_striker: 'Y. Jaiswal',
      bowler: 'M. Starc',
      commentary: null,
    };

    await enqueueBallCommentary(pool, bus, TEST_MATCH_ID, singleBall, nullAi);
    const nullRow = await pool.query(`SELECT commentary FROM balls WHERE match_id = $1 AND seq = 2`, [TEST_MATCH_ID]);
    expect(nullRow.rows[0].commentary).toBe(generateFallbackCommentary(singleBall));

    await enqueueBallCommentary(pool, bus, TEST_MATCH_ID, singleBall, throwingAi);
    const errRow = await pool.query(`SELECT commentary FROM balls WHERE match_id = $1 AND seq = 2`, [TEST_MATCH_ID]);
    expect(errRow.rows[0].commentary).toBe(generateFallbackCommentary(singleBall));

    const clippedAi: AIClient = {
      generateText: vi.fn().mockResolvedValue('P. Cummins bowls'),
    };
    await enqueueBallCommentary(pool, bus, TEST_MATCH_ID, singleBall, clippedAi);
    const clippedRow = await pool.query(`SELECT commentary, commentary_source FROM balls WHERE match_id = $1 AND seq = 2`, [TEST_MATCH_ID]);
    expect(clippedRow.rows[0].commentary).toBe(generateFallbackCommentary(singleBall));
    expect(clippedRow.rows[0].commentary_source).toBe('template');

    const skippedAi: AIClient = {
      generateText: vi.fn().mockResolvedValue('Should never be called with zero viewers.'),
    };
    await enqueueBallCommentary(pool, bus, TEST_MATCH_ID, singleBall, skippedAi, 'all', async () => false);
    expect(skippedAi.generateText).not.toHaveBeenCalled();
    const skippedRow = await pool.query(`SELECT commentary_source FROM balls WHERE match_id = $1 AND seq = 2`, [TEST_MATCH_ID]);
    expect(skippedRow.rows[0].commentary_source).toBe('template');
  });

  it('publishes 3 grounded highlights at innings end', async () => {
    const events: unknown[] = [];
    const unsub = bus.subscribe(TEST_MATCH_ID, (ev) => events.push(ev));
    await enqueueInningsSummary(pool, bus, TEST_MATCH_ID, 1, 1);
    unsub();

    const summary = events.find((e) => (e as { type: string }).type === 'innings_summary') as
      | { highlights: string[] }
      | undefined;
    expect(summary?.highlights).toHaveLength(3);
  });

  it('falls back to 3 grounded highlights when AI returns invalid JSON', async () => {
    const ai: AIClient = {
      generateText: vi.fn().mockResolvedValue('not-valid-json'),
    };
    const events: unknown[] = [];
    const unsub = bus.subscribe(TEST_MATCH_ID, (ev) => events.push(ev));
    await enqueueInningsSummary(pool, bus, TEST_MATCH_ID, 1, 1, ai);
    unsub();

    const summary = events.find((e) => (e as { type: string }).type === 'innings_summary') as
      | { highlights: string[] }
      | undefined;
    expect(summary?.highlights).toHaveLength(3);
    expect(summary?.highlights[0]).toContain('Innings 1 closed');
  });

  it('handles bye/legbye fallback commentary, strips JSON fences, and rejects ungrounded highlight numbers', async () => {
    const byeBall: BallRow = {
      seq: 3,
      cycle: 1,
      innings: 1,
      over_num: 1,
      ball_in_over: 3,
      is_legal: true,
      runs_bat: 0,
      extras: 1,
      extra_type: 'bye',
      total_runs: 1,
      is_wicket: false,
      wicket_kind: null,
      dismissed_player: null,
      striker: 'R. Sharma',
      non_striker: 'Y. Jaiswal',
      bowler: 'M. Starc',
      commentary: null,
    };
    const legByeBall: BallRow = { ...byeBall, extra_type: 'legbye', extras: 2, total_runs: 2 };
    expect(generateFallbackCommentary(byeBall)).toContain('Bye, 1 run');
    expect(generateFallbackCommentary(legByeBall)).toContain('Leg bye, 2 runs');

    const fencedAi: AIClient = {
      generateText: vi
        .fn()
        .mockResolvedValue('```json\n{"highlights":["Innings 1 finished at 5/0.","R. Sharma scored 5.","No wickets fell."]}\n```'),
    };
    const fencedEvents: unknown[] = [];
    const unsub1 = bus.subscribe(TEST_MATCH_ID, (ev) => fencedEvents.push(ev));
    await enqueueInningsSummary(pool, bus, TEST_MATCH_ID, 1, 1, fencedAi);
    unsub1();
    const fencedSummary = fencedEvents.find((e) => (e as { type: string }).type === 'innings_summary') as
      | { highlights: string[] }
      | undefined;
    expect(fencedSummary?.highlights[0]).toBe('Innings 1 finished at 5/0.');

    const hallucinatingAi: AIClient = {
      generateText: vi
        .fn()
        .mockResolvedValue(
          JSON.stringify({
            highlights: ['Team scored 999 runs!', 'R. Sharma scored 5.', 'No wickets fell.'],
          })
        ),
    };
    const fallbackEvents: unknown[] = [];
    const unsub2 = bus.subscribe(TEST_MATCH_ID, (ev) => fallbackEvents.push(ev));
    await enqueueInningsSummary(pool, bus, TEST_MATCH_ID, 1, 1, hallucinatingAi);
    unsub2();
    const fallbackSummary = fallbackEvents.find((e) => (e as { type: string }).type === 'innings_summary') as
      | { highlights: string[] }
      | undefined;
    expect(fallbackSummary?.highlights[0]).toContain('Innings 1 closed');

    const arrayAi: AIClient = {
      generateText: vi
        .fn()
        .mockResolvedValue(JSON.stringify(['Innings 1 ended at 5/0.', 'R. Sharma hit 5.', 'No wickets fell.'])),
    };
    const arrayEvents: unknown[] = [];
    const unsub3 = bus.subscribe(TEST_MATCH_ID, (ev) => arrayEvents.push(ev));
    await enqueueInningsSummary(pool, bus, TEST_MATCH_ID, 1, 1, arrayAi);
    unsub3();
    const arraySummary = arrayEvents.find((e) => (e as { type: string }).type === 'innings_summary') as
      | { highlights: string[] }
      | undefined;
    expect(arraySummary?.highlights).toEqual(['Innings 1 ended at 5/0.', 'R. Sharma hit 5.', 'No wickets fell.']);
  });
});
