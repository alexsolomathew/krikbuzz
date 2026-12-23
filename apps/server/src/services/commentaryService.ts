import type { Pool } from 'pg';
import { computeScorecard, type BallRow } from '../domain/cricketEngine.js';
import type { EventBus } from '../realtime/eventBus.js';
import { stripJsonCodeFence, type AIClient } from './aiClient.js';

const ALLOWED_HIGHLIGHT_NUMBERS = new Set(['1', '2', '3', '4', '6']);

function areHighlightsGrounded(highlights: string[], summaryData: unknown): boolean {
  const allowedNumbers = new Set(JSON.stringify(summaryData).match(/\d+(?:\.\d+)?/g) ?? []);
  for (const h of highlights) {
    const citedNumbers = h.match(/\b\d+(?:\.\d+)?\b/g) ?? [];
    for (const num of citedNumbers) {
      if (!allowedNumbers.has(num) && !ALLOWED_HIGHLIGHT_NUMBERS.has(num)) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Generates deterministic, single-line fallback commentary grounded strictly in the delivered ball.
 */
export function generateFallbackCommentary(b: BallRow): string {
  const overBall = `${b.over_num - 1}.${b.ball_in_over}`;
  if (b.is_wicket) {
    return `${overBall} WICKET! ${b.bowler} removes ${b.dismissed_player ?? b.striker} (${b.wicket_kind ?? 'out'}).`;
  }
  if (b.extra_type === 'wide') return `${overBall} Wide called from ${b.bowler}, ${b.total_runs} extra added.`;
  if (b.extra_type === 'noball') return `${overBall} No-ball! ${b.striker} collects ${b.runs_bat} off the bat.`;
  if (b.extra_type === 'bye') return `${overBall} Bye, ${b.total_runs} run${b.total_runs === 1 ? '' : 's'}.`;
  if (b.extra_type === 'legbye') return `${overBall} Leg bye, ${b.total_runs} run${b.total_runs === 1 ? '' : 's'}.`;
  if (b.runs_bat === 6) return `${overBall} SIX! ${b.striker} launches ${b.bowler} high over the ropes.`;
  if (b.runs_bat === 4) return `${overBall} FOUR! Crisp boundary by ${b.striker} off ${b.bowler}.`;
  if (b.runs_bat === 0) return `${overBall} Dot ball, tight line from ${b.bowler} to ${b.striker}.`;
  return `${overBall} ${b.striker} pushes ${b.bowler} for ${b.runs_bat} run${b.runs_bat > 1 ? 's' : ''}.`;
}

export type CommentaryMode = 'all' | 'high-signal';

function isHighSignalBall(ball: BallRow): boolean {
  return ball.is_wicket || ball.runs_bat >= 4 || (ball.is_legal && ball.ball_in_over === 6);
}

/**
 * Asynchronously generates (for all balls by default, or high-signal balls only when
 * `mode === 'high-signal'`) or falls back to 1-line ball commentary, persists it to
 * `balls.commentary`, and broadcasts a `ball_commentary` event.
 */
export async function enqueueBallCommentary(
  pool: Pool,
  bus: EventBus,
  matchId: string,
  ball: BallRow,
  ai?: AIClient,
  mode: CommentaryMode = 'all',
  shouldCallAI?: () => Promise<boolean>
): Promise<void> {
  let commentary = '';
  let commentarySource: 'ai' | 'template' = 'template';
  const allowAI =
    Boolean(ai) && (mode === 'all' || isHighSignalBall(ball)) && (!shouldCallAI || (await shouldCallAI().catch(() => false)));
  if (ai && allowAI) {
    const promptData = {
      over: `${ball.over_num - 1}.${ball.ball_in_over}`,
      bowler: ball.bowler,
      striker: ball.striker,
      runsBat: ball.runs_bat,
      extraType: ball.extra_type,
      totalRuns: ball.total_runs,
      isWicket: ball.is_wicket,
      wicketKind: ball.wicket_kind,
    };
    try {
      const generated = await ai.generateText(
        'Write ONE natural cricket commentary sentence (at most 15 words) grounded strictly in the provided ball JSON. Never mention zero extras or no wicket, and never invent shot direction, fielders, pitch conditions, player stats, scores, or adjectives about stats not in the JSON.',
        JSON.stringify(promptData),
        { maxTokens: 200, timeoutMs: 4000 }
      );
      if (generated) {
        const normalized = generated.replace(/\s+/g, ' ').trim();
        if (normalized.length >= 12 && /[.!?]$/.test(normalized)) {
          commentary = normalized;
          commentarySource = 'ai';
        }
      }
    } catch {
      commentary = '';
    }
  }

  if (!commentary) {
    commentary = generateFallbackCommentary(ball);
    commentarySource = 'template';
  }

  await pool.query(`UPDATE balls SET commentary = $3, commentary_source = $4 WHERE match_id = $1 AND seq = $2`, [
    matchId,
    ball.seq,
    commentary,
    commentarySource,
  ]);
  await bus.publish(matchId, { type: 'ball_commentary', matchId, seq: ball.seq, commentary, commentarySource });
}

/**
 * Computes innings scorecard highlights (via AI JSON or deterministic fallback) and
 * publishes an `innings_summary` event with 3 grounded highlights.
 */
export async function enqueueInningsSummary(
  pool: Pool,
  bus: EventBus,
  matchId: string,
  cycle: number,
  innings: number,
  ai?: AIClient,
  shouldCallAI?: () => Promise<boolean>
): Promise<void> {
  const matchRes = await pool.query<{ overs_limit: number }>(`SELECT overs_limit FROM matches WHERE id = $1`, [matchId]);
  const oversLimit = matchRes.rows[0]?.overs_limit ?? 20;
  const ballsRes = await pool.query<BallRow>(
    `SELECT cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras, extra_type, total_runs,
            is_wicket, wicket_kind, dismissed_player, striker, non_striker, bowler, commentary
     FROM balls WHERE match_id = $1 AND cycle = $2 ORDER BY seq ASC`,
    [matchId, cycle]
  );
  const scorecard = computeScorecard(ballsRes.rows, oversLimit, innings, null);
  const inn = innings === 2 ? scorecard.innings2 : scorecard.innings1;
  const topBatter = [...inn.batting].sort((a, b) => b.runs - a.runs)[0];
  const topBowler = [...inn.bowling].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];

  let highlights: string[] = [];
  const allowAI = Boolean(ai) && (!shouldCallAI || (await shouldCallAI().catch(() => false)));
  if (ai && allowAI) {
    const summaryData = {
      innings,
      runs: inn.runs,
      wickets: inn.wickets,
      overs: inn.overs,
      runRate: inn.runRate,
      topBatter,
      topBowler,
    };
    try {
      const raw = await ai.generateText(
        'Return ONLY JSON {"highlights": [string, string, string]} summarizing this cricket innings in 3 short grounded bullets using ONLY numbers present in the JSON.',
        JSON.stringify(summaryData),
        { json: true, maxTokens: 400, timeoutMs: 5000 }
      );
      if (raw) {
        const parsed = JSON.parse(stripJsonCodeFence(raw)) as unknown;
        const candidateList = Array.isArray(parsed)
          ? parsed
          : parsed && typeof parsed === 'object'
          ? (parsed as { highlights?: unknown }).highlights
          : undefined;
        if (Array.isArray(candidateList)) {
          const clean = candidateList
            .filter((h): h is string => typeof h === 'string' && h.trim().length > 0)
            .map((h) => h.trim());
          if (clean.length >= 3 && areHighlightsGrounded(clean.slice(0, 3), summaryData)) {
            highlights = clean.slice(0, 3);
          }
        }
      }
    } catch {
      highlights = [];
    }
  }

  if (highlights.length < 3) {
    highlights = [
      `Innings ${innings} closed at ${inn.runs}/${inn.wickets} in ${inn.overs} overs (RR ${inn.runRate}).`,
      topBatter ? `Top scorer: ${topBatter.name} with ${topBatter.runs} off ${topBatter.balls} balls.` : 'No batting records yet.',
      topBowler ? `Pick of the bowlers: ${topBowler.name} (${topBowler.wickets}/${topBowler.runs} in ${topBowler.overs} overs).` : 'No bowling records yet.',
    ];
  }

  await bus.publish(matchId, { type: 'innings_summary', matchId, innings, highlights });
}
