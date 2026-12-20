import crypto from 'node:crypto';
import type { Pool } from 'pg';
import type { EventBus } from '../realtime/eventBus.js';

export type Bucket = '0-5' | '6-10' | '11+';

export interface LeaderboardRow {
  userId: string;
  name: string;
  points: number;
  exactHits: number;
}

const BUCKET_INDEX: Record<Bucket, number> = {
  '0-5': 0,
  '6-10': 1,
  '11+': 2,
};

/** Maps total runs scored in an over to its prediction bucket. */
export function actualBucketForRuns(runs: number): Bucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

/** Awards 10 points for an exact bucket match, 3 for an adjacent bucket, and 0 otherwise. */
export function scoreBucket(predicted: Bucket, actualRuns: number): number {
  const actual = actualBucketForRuns(actualRuns);
  const diff = Math.abs(BUCKET_INDEX[predicted] - BUCKET_INDEX[actual]);
  if (diff === 0) return 10;
  if (diff === 1) return 3;
  return 0;
}

/** HTTP-mapped domain error thrown during prediction validation or locking. */
export class PredictionError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'PredictionError';
  }
}

/**
 * Places a single over prediction for a fan, acquiring a shared row lock on the match
 * so over-start locking is atomic with concurrent ball emissions.
 */
export async function placePrediction(
  pool: Pool,
  matchId: string,
  userId: string,
  innings: number,
  over: number,
  bucket: Bucket
) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // FOR SHARE blocks until any concurrent emitBall (FOR UPDATE) commits
    const matchRes = await client.query(
      `SELECT current_cycle, current_innings, overs_limit FROM matches WHERE id = $1 FOR SHARE`,
      [matchId]
    );
    if (matchRes.rows.length === 0) {
      throw new PredictionError(404, 'Match not found');
    }
    const m = matchRes.rows[0];
    if (over < 1 || over > m.overs_limit) {
      throw new PredictionError(400, `Over must be between 1 and ${m.overs_limit}`);
    }
    if (innings < m.current_innings) {
      throw new PredictionError(409, 'Innings already completed');
    }

    const startedRes = await client.query(
      `SELECT 1 FROM balls WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over_num = $4 LIMIT 1`,
      [matchId, m.current_cycle, innings, over]
    );
    if (startedRes.rows.length > 0) {
      throw new PredictionError(409, `Predictions locked: over ${over} has already started`);
    }

    const id = crypto.randomUUID();
    const res = await client.query(
      `INSERT INTO predictions (id, match_id, cycle, user_id, innings, over_num, bucket)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, match_id, cycle, innings, over_num AS "over", bucket, points_awarded, created_at`,
      [id, matchId, m.current_cycle, userId, innings, over, bucket]
    );
    await client.query('COMMIT');
    return res.rows[0];
  } catch (err: unknown) {
    await client.query('ROLLBACK').catch(() => {});
    if ((err as { code?: string })?.code === '23505') {
      throw new PredictionError(409, 'You have already predicted this over');
    }
    throw err;
  } finally {
    client.release();
  }
}

/** Aggregates scored predictions into the match leaderboard, optionally scoped to one cycle. */
export async function getLeaderboard(pool: Pool, matchId: string, cycleFilter?: number): Promise<LeaderboardRow[]> {
  const params: Array<string | number> = [matchId];
  let cycleClause = '';
  if (cycleFilter !== undefined) {
    params.push(cycleFilter);
    cycleClause = ` AND p.cycle = $${params.length}`;
  }

  const res = await pool.query<{ user_id: string; name: string; points: string; exact_hits: string }>(
    `SELECT p.user_id, u.name,
            COALESCE(SUM(p.points_awarded), 0) AS points,
            COUNT(*) FILTER (WHERE p.points_awarded = 10) AS exact_hits
     FROM predictions p
     JOIN users u ON u.id = p.user_id
     WHERE p.match_id = $1${cycleClause} AND p.points_awarded IS NOT NULL
     GROUP BY p.user_id, u.name
     ORDER BY points DESC, exact_hits DESC, u.name ASC`,
    params
  );

  return res.rows.map((r) => ({
    userId: r.user_id,
    name: r.name,
    points: Number(r.points),
    exactHits: Number(r.exact_hits),
  }));
}

/**
 * Idempotently scores all pending predictions for a completed over and broadcasts
 * a `leaderboard_update` event if any predictions were scored.
 */
export async function scoreCompletedOver(
  pool: Pool,
  bus: EventBus,
  matchId: string,
  cycle: number,
  innings: number,
  overNum: number
): Promise<void> {
  const client = await pool.connect();
  let updatedCount = 0;

  try {
    await client.query('BEGIN');
    const runsRes = await client.query<{ total: string }>(
      `SELECT COALESCE(SUM(total_runs), 0) AS total
       FROM balls WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over_num = $4`,
      [matchId, cycle, innings, overNum]
    );
    const actualRuns = Number(runsRes.rows[0]?.total ?? 0);

    const pendingRes = await client.query<{ id: string; bucket: Bucket }>(
      `SELECT id, bucket FROM predictions
       WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over_num = $4 AND points_awarded IS NULL
       FOR UPDATE SKIP LOCKED`,
      [matchId, cycle, innings, overNum]
    );

    for (const row of pendingRes.rows) {
      const pts = scoreBucket(row.bucket, actualRuns);
      const upd = await client.query(
        `UPDATE predictions SET points_awarded = $2 WHERE id = $1 AND points_awarded IS NULL`,
        [row.id, pts]
      );
      updatedCount += upd.rowCount ?? 0;
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  if (updatedCount > 0) {
    const leaderboard = await getLeaderboard(pool, matchId);
    await bus.publish(matchId, { type: 'leaderboard_update', matchId, leaderboard });
  }
}
