import type { Pool } from 'pg';
import { computeScorecard, type BallRow } from '../domain/cricketEngine.js';
import type { AIClient } from './aiClient.js';

const OUT_OF_SCOPE_PATTERN =
  /(weather|temperature|pitch report|umpire|crowd|salary|career|2023|world cup|who will win)/i;
const ALLOWED_CRICKET_NUMBERS = new Set(['1', '2', '4', '6']);

interface MatchRow {
  id: string;
  title: string;
  team_a: string;
  team_b: string;
  overs_limit: number;
  current_cycle: number;
  current_innings: number;
  target_runs: number | null;
}

/**
 * Queries PostgreSQL for the match metadata and current-cycle deliveries, returning a verified MatchSnapshot.
 */
export async function buildMatchSnapshot(pool: Pool, matchId: string) {
  const matchRes = await pool.query<MatchRow>(
    `SELECT id, title, team_a, team_b, overs_limit, current_cycle, current_innings, target_runs
     FROM matches WHERE id = $1`,
    [matchId]
  );
  if (matchRes.rows.length === 0) return null;
  const m = matchRes.rows[0];

  const ballsRes = await pool.query<BallRow>(
    `SELECT cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras, extra_type, total_runs,
            is_wicket, wicket_kind, dismissed_player, striker, non_striker, bowler, commentary
     FROM balls WHERE match_id = $1 AND cycle = $2 ORDER BY seq ASC`,
    [matchId, m.current_cycle]
  );

  const scorecard = computeScorecard(ballsRes.rows, m.overs_limit, m.current_innings, m.target_runs);
  const allBatters = [...scorecard.innings1.batting, ...scorecard.innings2.batting];
  const allBowlers = [...scorecard.innings1.bowling, ...scorecard.innings2.bowling];
  const topScorer = [...allBatters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0] ?? null;
  const topBowler = [...allBowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0] ?? null;

  return {
    match: { id: m.id, title: m.title, teamA: m.team_a, teamB: m.team_b, oversLimit: m.overs_limit },
    scorecard,
    topScorer,
    topBowler,
    totalBallsRecorded: ballsRes.rows.length,
  };
}

export type MatchSnapshot = NonNullable<Awaited<ReturnType<typeof buildMatchSnapshot>>>;

function deterministicAnswer(question: string, snapshot: MatchSnapshot): string {
  const q = question.toLowerCase();
  const activeInn =
    snapshot.scorecard.currentInnings === 2 ? snapshot.scorecard.innings2 : snapshot.scorecard.innings1;

  if (snapshot.totalBallsRecorded === 0) {
    return 'No balls have been bowled in the current match cycle yet, so match statistics are not available.';
  }
  if (OUT_OF_SCOPE_PATTERN.test(q)) {
    return 'I cannot answer that from the recorded match data—only live ball-by-ball match statistics are available.';
  }
  if (/top\s*scorer|most\s*runs|highest\s*score/i.test(q) && snapshot.topScorer) {
    const b = snapshot.topScorer;
    return `Top scorer is ${b.name} with ${b.runs} runs off ${b.balls} balls (${b.fours}x4, ${b.sixes}x6).`;
  }
  if (/top\s*bowler|most\s*wickets|best\s*bowler/i.test(q) && snapshot.topBowler) {
    const bw = snapshot.topBowler;
    return `Leading bowler is ${bw.name} with ${bw.wickets} wicket(s) for ${bw.runs} runs in ${bw.overs} overs.`;
  }
  if (/score|run\s*rate|overs|wickets/i.test(q)) {
    return `Current score (Innings ${activeInn.innings}): ${activeInn.runs}/${activeInn.wickets} in ${activeInn.overs} overs (Run Rate ${activeInn.runRate}).`;
  }
  return 'I cannot answer that reliably from the recorded match data. Try asking about the current score, overs, run rate, top scorer, or leading bowler.';
}

function isGroundedAnswer(reply: string, snapshot: MatchSnapshot): boolean {
  const snapshotJson = JSON.stringify(snapshot);
  const allowedNumbers = new Set(snapshotJson.match(/\d+(?:\.\d+)?/g) ?? []);
  const citedNumbers = reply.match(/\b\d+(?:\.\d+)?\b/g) ?? [];
  for (const num of citedNumbers) {
    if (!allowedNumbers.has(num) && !ALLOWED_CRICKET_NUMBERS.has(num)) {
      return false;
    }
  }
  return true;
}

/**
 * Answers a user question strictly from verified match snapshot data, refusing out-of-scope
 * queries and falling back to the deterministic engine if an LLM reply contains ungrounded numbers.
 */
export async function answerMatchQuestion(
  pool: Pool,
  matchId: string,
  question: string,
  ai?: AIClient
): Promise<{ answer: string; grounded: boolean }> {
  const snapshot = await buildMatchSnapshot(pool, matchId);
  if (!snapshot) {
    return { answer: 'Match not found.', grounded: false };
  }

  if (ai && snapshot.totalBallsRecorded > 0 && !OUT_OF_SCOPE_PATTERN.test(question)) {
    const systemPrompt = [
      'You are Krikbuzz AI Analyst. Answer the user question using ONLY the JSON match data provided below.',
      'STRICT RULES:',
      '1. Never invent, extrapolate, or guess any number, player, or event not explicitly present in the JSON.',
      '2. If the JSON does not contain enough information to answer (e.g., weather, umpires, historical career stats, future predictions), reply: "I cannot answer that from the recorded match data."',
      '3. Keep the answer concise (1-3 sentences).',
    ].join('\n');

    try {
      const llmReply = await ai.generateText(
        systemPrompt,
        `MATCH_DATA:\n${JSON.stringify(snapshot)}\n\nQUESTION: ${question}`,
        { maxTokens: 160, timeoutMs: 5000 }
      );
      if (llmReply && isGroundedAnswer(llmReply, snapshot)) {
        return { answer: llmReply, grounded: true };
      }
    } catch {
      // Fall back to deterministic stats engine if the LLM client errors
    }
  }

  return { answer: deterministicAnswer(question, snapshot), grounded: true };
}
