import type { Pool } from 'pg';
import { computeScorecard, planNextDelivery, type BallRow, type DeliveryOverride, type MatchScorecard } from '../domain/cricketEngine.js';
import type { EventBus, MatchEvent } from '../realtime/eventBus.js';

const PUBLISH_TIMEOUT_MS = 1500;

async function publishWithTimeout(bus: EventBus, matchId: string, event: MatchEvent): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      bus.publish(matchId, event),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`bus.publish timed out after ${PUBLISH_TIMEOUT_MS}ms`)),
          PUBLISH_TIMEOUT_MS
        );
      }),
    ]);
  } catch (err) {
    console.error('[ballService] bus.publish error:', err);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface EmitBallHooks {
  onOverCompleted?: (matchId: string, cycle: number, innings: number, overNum: number) => Promise<void>;
  onBallCreated?: (matchId: string, ball: BallRow) => void;
  onInningsCompleted?: (matchId: string, cycle: number, innings: number) => void;
}

export interface EmitBallResult {
  ball: BallRow;
  cycle: number;
  completesOver: boolean;
  completesInnings: boolean;
  completedInningsNum: number;
  scorecard: MatchScorecard;
}

/** Error thrown when `emitBall` targets a match ID that does not exist. */
export class MatchNotFoundError extends Error {
  constructor(matchId: string) {
    super(`Match ${matchId} not found`);
    this.name = 'MatchNotFoundError';
  }
}

/**
 * Atomically plans, persists, and broadcasts the next delivery for a match,
 * advancing innings and cycles without resetting monotonic `seq`.
 */
export async function emitBall(
  pool: Pool,
  bus: EventBus,
  matchId: string,
  override?: DeliveryOverride,
  hooks?: EmitBallHooks
): Promise<EmitBallResult> {
  const client = await pool.connect();
  const lockKey = `emit:${matchId}`;
  let lockHeld = false;
  let inTransaction = false;
  let releaseErr: Error | undefined;
  let insertedBall!: BallRow;
  let scorecard!: MatchScorecard;
  let cycle = 1;
  let completesOver = false;
  let completesInnings = false;
  let completedInningsNum = 1;

  try {
    // Session-level advisory lock keeps commit order and bus.publish order identical across replicas
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [lockKey]);
    lockHeld = true;

    await client.query('BEGIN');
    inTransaction = true;
    const matchRes = await client.query(
      `SELECT id, team_a, team_b, overs_limit, current_cycle, current_innings, target_runs, next_seq
       FROM matches WHERE id = $1 FOR UPDATE`,
      [matchId]
    );
    if (matchRes.rows.length === 0) {
      throw new MatchNotFoundError(matchId);
    }
    const m = matchRes.rows[0];
    cycle = m.current_cycle;
    const seq = m.next_seq + 1;

    const cycleBallsRes = await client.query<BallRow>(
      `SELECT cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras, extra_type, total_runs,
              is_wicket, wicket_kind, dismissed_player, striker, non_striker, bowler, commentary
       FROM balls WHERE match_id = $1 AND cycle = $2 ORDER BY seq ASC`,
      [matchId, cycle]
    );

    const plan = planNextDelivery(
      cycleBallsRes.rows,
      {
        oversLimit: m.overs_limit,
        currentInnings: m.current_innings,
        targetRuns: m.target_runs,
        teamA: m.team_a,
        teamB: m.team_b,
      },
      override
    );

    const insertRes = await client.query<BallRow>(
      `INSERT INTO balls (
         match_id, cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras,
         extra_type, total_runs, is_wicket, wicket_kind, dismissed_player, striker, non_striker, bowler
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
       RETURNING cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras,
                 extra_type, total_runs, is_wicket, wicket_kind, dismissed_player, striker, non_striker, bowler, commentary, commentary_source, created_at`,
      [
        matchId, cycle, seq, plan.innings, plan.overNum, plan.ballInOver, plan.isLegal,
        plan.runsBat, plan.extras, plan.extraType, plan.totalRuns, plan.isWicket,
        plan.wicketKind, plan.dismissedPlayer, plan.striker, plan.nonStriker, plan.bowler,
      ]
    );
    insertedBall = insertRes.rows[0];
    completesOver = plan.completesOver;
    completesInnings = plan.completesInnings;
    completedInningsNum = plan.innings;

    const updatedInnings = plan.completesMatch ? 1 : plan.completesInnings ? 2 : m.current_innings;
    const updatedTarget = plan.completesMatch ? null : plan.completesInnings ? plan.newTargetRuns : m.target_runs;
    scorecard = computeScorecard(
      [...cycleBallsRes.rows, insertedBall],
      m.overs_limit,
      plan.completesMatch ? 2 : updatedInnings,
      plan.completesMatch ? m.target_runs : updatedTarget
    );

    if (plan.completesMatch) {
      await client.query(
        `UPDATE matches SET next_seq = $2, current_cycle = current_cycle + 1, current_innings = 1, target_runs = NULL WHERE id = $1`,
        [matchId, seq]
      );
      // Retain last 100 cycles (~4+ hours at 2.5s/ball) so long-disconnected clients can still replay cleanly
      await client.query(`DELETE FROM balls WHERE match_id = $1 AND cycle < $2`, [matchId, cycle - 100]);
    } else if (plan.completesInnings) {
      await client.query(
        `UPDATE matches SET next_seq = $2, current_innings = 2, target_runs = $3 WHERE id = $1`,
        [matchId, seq, plan.newTargetRuns]
      );
    } else {
      await client.query(`UPDATE matches SET next_seq = $2 WHERE id = $1`, [matchId, seq]);
    }

    await client.query('COMMIT');
    inTransaction = false;

    // Broadcast immediately (<50ms) with precomputed scorecard while advisory lock is still held;
    // bound publish time so a stalled Redis connection cannot pin the advisory lock or PG client.
    await publishWithTimeout(bus, matchId, { type: 'ball', matchId, seq: insertedBall.seq, ball: insertedBall, scorecard });
  } catch (err) {
    if (inTransaction) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackErr) {
        console.error('[ballService] ROLLBACK error:', rollbackErr);
      }
    }
    throw err;
  } finally {
    if (lockHeld) {
      try {
        await client.query('SELECT pg_advisory_unlock(hashtext($1))', [lockKey]);
      } catch (unlockErr) {
        console.error('[ballService] pg_advisory_unlock error:', unlockErr);
        releaseErr = unlockErr instanceof Error ? unlockErr : new Error(String(unlockErr));
      }
    }
    client.release(releaseErr);
  }

  // Score completed over OR partial final over when innings ends early
  if ((completesOver || completesInnings) && hooks?.onOverCompleted) {
    try {
      await hooks.onOverCompleted(matchId, cycle, completedInningsNum, insertedBall.over_num);
    } catch (err) {
      console.error('[ballService] onOverCompleted hook error:', err);
    }
  }
  if (completesInnings && hooks?.onInningsCompleted) {
    try {
      hooks.onInningsCompleted(matchId, cycle, completedInningsNum);
    } catch (err) {
      console.error('[ballService] onInningsCompleted hook error:', err);
    }
  }
  if (hooks?.onBallCreated) {
    try {
      hooks.onBallCreated(matchId, insertedBall);
    } catch (err) {
      console.error('[ballService] onBallCreated hook error:', err);
    }
  }

  return { ball: insertedBall, cycle, completesOver, completesInnings, completedInningsNum, scorecard };
}
