import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { computeScorecard, type BallRow, type MatchScorecard } from '../domain/cricketEngine.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import type { EventBus } from '../realtime/eventBus.js';
import { emitBall, MatchNotFoundError, type EmitBallHooks } from '../services/ballService.js';

const MAX_INT32 = 2_147_483_647;
const SCORECARD_CACHE_MAX = 50;

interface MatchListRow {
  id: string;
  title: string;
  team_a: string;
  team_b: string;
  overs_limit: number;
  status: string;
  current_cycle: number;
  current_innings: number;
  target_runs: number | null;
  next_seq: number;
}

const BALL_SELECT_COLUMNS = `cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras, extra_type, total_runs,
  is_wicket, wicket_kind, dismissed_player, striker, non_striker, bowler, commentary, commentary_source, created_at`;

const simulateSchema = z
  .object({
    runs: z.number().int().min(0).max(6).optional(),
    isWicket: z.boolean().optional(),
    extraType: z.enum(['none', 'wide', 'noball', 'bye', 'legbye']).optional(),
    wicketKind: z.string().max(40).optional(),
    dismissedEnd: z.enum(['striker', 'non_striker']).optional(),
  })
  .optional();

/** Creates the `/api/matches` router for match listing, ball replay, and admin simulation. */
export function createMatchesRouter(
  pool: Pool,
  bus: EventBus,
  jwtSecret: string,
  hooks?: EmitBallHooks
): Router {
  const router = Router();
  const scorecardCache = new Map<string, MatchScorecard>();

  const getCachedScorecard = async (m: MatchListRow): Promise<MatchScorecard> => {
    const cacheKey = `${m.id}:${m.current_cycle}:${m.next_seq}`;
    const cached = scorecardCache.get(cacheKey);
    if (cached) {
      scorecardCache.delete(cacheKey);
      scorecardCache.set(cacheKey, cached);
      return cached;
    }

    const ballsRes = await pool.query<BallRow>(
      `SELECT ${BALL_SELECT_COLUMNS}
       FROM balls WHERE match_id = $1 AND cycle = $2 AND seq <= $3 ORDER BY seq ASC`,
      [m.id, m.current_cycle, m.next_seq]
    );
    const scorecard = computeScorecard(ballsRes.rows, m.overs_limit, m.current_innings, m.target_runs);

    if (!scorecardCache.has(cacheKey) && scorecardCache.size >= SCORECARD_CACHE_MAX) {
      const oldestKey = scorecardCache.keys().next().value;
      if (oldestKey !== undefined) scorecardCache.delete(oldestKey);
    }
    scorecardCache.set(cacheKey, scorecard);
    return scorecard;
  };

  router.get(
    '/',
    asyncHandler(async (_req, res) => {
      const matchesRes = await pool.query<MatchListRow>(`SELECT * FROM matches ORDER BY id`);
      const matches = await Promise.all(
        matchesRes.rows.map(async (m) => {
          const scorecard = await getCachedScorecard(m);
          return {
            id: m.id,
            title: m.title,
            teamA: m.team_a,
            teamB: m.team_b,
            oversLimit: m.overs_limit,
            status: m.status,
            currentCycle: m.current_cycle,
            currentInnings: m.current_innings,
            targetRuns: m.target_runs,
            nextSeq: m.next_seq,
            scorecard,
          };
        })
      );
      res.json({ matches });
    })
  );

  router.get(
    '/:id/balls',
    asyncHandler(async (req, res) => {
      const matchId = req.params.id;
      const sinceParam = Number(req.query.since ?? '0');
      const since =
        Number.isFinite(sinceParam) && sinceParam > 0 ? Math.min(MAX_INT32, Math.floor(sinceParam)) : 0;

      const matchRes = await pool.query(`SELECT current_cycle FROM matches WHERE id = $1`, [matchId]);
      if (matchRes.rows.length === 0) {
        res.status(404).json({ error: 'Match not found' });
        return;
      }

      const ballsRes =
        since > 0
          ? await pool.query<BallRow>(
              `SELECT ${BALL_SELECT_COLUMNS}
               FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC`,
              [matchId, since]
            )
          : await pool.query<BallRow>(
              `SELECT ${BALL_SELECT_COLUMNS}
               FROM balls WHERE match_id = $1 AND cycle = $2 ORDER BY seq ASC`,
              [matchId, matchRes.rows[0].current_cycle]
            );

      res.json({ balls: ballsRes.rows });
    })
  );

  router.post(
    '/:id/simulate',
    requireAuth(jwtSecret),
    requireRole('admin'),
    asyncHandler(async (req, res) => {
      const parsed = simulateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid simulate payload' });
        return;
      }
      try {
        const result = await emitBall(pool, bus, req.params.id, parsed.data, hooks);
        res.status(201).json({ ball: result.ball, cycle: result.cycle, scorecard: result.scorecard });
      } catch (err) {
        if (err instanceof MatchNotFoundError) {
          res.status(404).json({ error: 'Match not found' });
          return;
        }
        throw err;
      }
    })
  );

  return router;
}
