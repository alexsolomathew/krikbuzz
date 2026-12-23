import type { Pool } from 'pg';
import { computeScorecard, type BallRow, type MatchScorecard } from '../domain/cricketEngine.js';
import type { AIClient } from './aiClient.js';

const OUT_OF_SCOPE_PATTERN =
  /(weather|temperature|\brain(?:ing|y)?\b|forecast|pitch report|umpire|crowd|salary|career|centur(?:y|ies)|hundreds|fifties|half-centur|all[- ]?time|records?|trophy|\bipl\b|\bodi\b|world cup|who(?:'s|s|\s+(?:will|would|is going to|gonna|might|could|should|can))?\s+(?:going to\s+)?win|\bwho['’]?ll\s+win\b|\bwho\s+wins\b|predict|biography|\bage\b|\bborn\b|net worth|\bstock(?:s)?\b|crypto|politics|president|prime minister|movie|recipe)/i;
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

  const extractHighlights = (rows: BallRow[]) => {
    const lastSixRow = [...rows].reverse().find((b) => b.runs_bat === 6);
    const lastFourRow = [...rows].reverse().find((b) => b.runs_bat === 4);
    const lastWicketRow = [...rows].reverse().find((b) => b.is_wicket);
    return {
      lastSix: lastSixRow
        ? {
            striker: lastSixRow.striker,
            bowler: lastSixRow.bowler,
            innings: lastSixRow.innings,
            over: `${lastSixRow.over_num - 1}.${lastSixRow.ball_in_over}`,
          }
        : null,
      lastFour: lastFourRow
        ? {
            striker: lastFourRow.striker,
            bowler: lastFourRow.bowler,
            innings: lastFourRow.innings,
            over: `${lastFourRow.over_num - 1}.${lastFourRow.ball_in_over}`,
          }
        : null,
      lastWicket: lastWicketRow
        ? {
            bowler: lastWicketRow.bowler,
            dismissed: lastWicketRow.dismissed_player ?? lastWicketRow.striker,
            wicketKind: lastWicketRow.wicket_kind ?? 'out',
            innings: lastWicketRow.innings,
            over: `${lastWicketRow.over_num - 1}.${lastWicketRow.ball_in_over}`,
          }
        : null,
    };
  };

  const highlights = extractHighlights(ballsRes.rows);

  let previousCycle:
    | {
        cycle: number;
        scorecard: MatchScorecard;
        topScorer: typeof topScorer;
        topBowler: typeof topBowler;
        lastSix: typeof highlights.lastSix;
        lastFour: typeof highlights.lastFour;
        lastWicket: typeof highlights.lastWicket;
        totalBallsRecorded: number;
      }
    | undefined;

  if (ballsRes.rows.length === 0 && m.current_cycle > 1) {
    const prevBallsRes = await pool.query<BallRow>(
      `SELECT cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras, extra_type, total_runs,
              is_wicket, wicket_kind, dismissed_player, striker, non_striker, bowler, commentary
       FROM balls WHERE match_id = $1 AND cycle = $2 ORDER BY seq ASC`,
      [matchId, m.current_cycle - 1]
    );
    if (prevBallsRes.rows.length > 0) {
      const prevCurrentInnings = prevBallsRes.rows.some((b) => b.innings === 2) ? 2 : 1;
      const prevInn1Runs = prevBallsRes.rows
        .filter((b) => b.innings === 1)
        .reduce((s, b) => s + b.total_runs, 0);
      const prevTarget = prevCurrentInnings === 2 ? prevInn1Runs + 1 : null;
      const prevScorecard = computeScorecard(prevBallsRes.rows, m.overs_limit, prevCurrentInnings, prevTarget);
      const prevBatters = [...prevScorecard.innings1.batting, ...prevScorecard.innings2.batting];
      const prevBowlers = [...prevScorecard.innings1.bowling, ...prevScorecard.innings2.bowling];
      const prevHighlights = extractHighlights(prevBallsRes.rows);
      previousCycle = {
        cycle: m.current_cycle - 1,
        scorecard: prevScorecard,
        topScorer: [...prevBatters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0] ?? null,
        topBowler: [...prevBowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0] ?? null,
        ...prevHighlights,
        totalBallsRecorded: prevBallsRes.rows.length,
      };
    }
  }

  return {
    match: { id: m.id, title: m.title, teamA: m.team_a, teamB: m.team_b, oversLimit: m.overs_limit },
    scorecard,
    topScorer,
    topBowler,
    ...highlights,
    totalBallsRecorded: ballsRes.rows.length,
    ...(previousCycle ? { previousCycle } : {}),
  };
}

export type MatchSnapshot = NonNullable<Awaited<ReturnType<typeof buildMatchSnapshot>>>;

function normalizeQuestionTypos(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\bwh\s*o(?:is|s)\b/g, 'who is')
    .replace(/\bwhos\b/g, 'who is')
    .replace(/\bwik(?:e|i|c)?ts?\b|\bwckts?\b|\bwkts?\b|\bwiket\b/g, 'wicket')
    .replace(/\bscrorer\b|\bsocrer\b|\bscoror\b|\bscorr\b/g, 'scorer')
    .replace(/\bbolwer\b|\bbowlr\b|\bbwl(?:r|er)?\b/g, 'bowler')
    .replace(/\bbating\b|\bbattng\b/g, 'batting')
    .replace(/\bovrs?\b/g, 'overs')
    .replace(/\brns\b/g, 'runs')
    .replace(/\btrgt\b|\btargt\b/g, 'target')
    .replace(/\bbounary\b|\bboundry\b|\bboundaris\b/g, 'boundary')
    .replace(/\bwether\b|\bwheather\b|\bweathr\b/g, 'weather')
    .replace(/\bpredcit\b|\bpredct\b/g, 'predict')
    .replace(/\bcenturi(?:s|es)?\b|\bcentry\b|\bcentris\b/g, 'centuries')
    .replace(/\bkholi\b|\bkohil\b|\bkohlee\b/g, 'kohli')
    .replace(/\bshrma\b|\bsahrma\b|\bsharm\b/g, 'sharma')
    .replace(/\bjaiswl\b|\bjaiswaal\b|\bjaiswll\b/g, 'jaiswal')
    .replace(/\bstrac\b|\bstrak\b/g, 'starc')
    .replace(/\bcumins\b|\bcmmins\b/g, 'cummins')
    .replace(/\bhazlewod\b|\bhazzlewood\b/g, 'hazlewood');
}

function levenshtein(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 99;
  const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i++) dp[i][0] = i;
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[a.length][b.length];
}

function matchesPlayerName(questionLower: string, playerName: string): boolean {
  const full = playerName.toLowerCase();
  if (questionLower.includes(full)) return true;
  const parts = full.split(/\s+/).filter(Boolean);
  const last = parts[parts.length - 1] ?? '';
  if (last.length >= 4) {
    const escaped = last.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\b${escaped}\\b`, 'i').test(questionLower)) return true;
    // Allow minor 1-2 character typos on player surnames
    const tokens = questionLower.split(/[^a-z]+/).filter((t) => t.length >= 4);
    const maxDist = last.length >= 6 ? 2 : 1;
    if (tokens.some((tok) => levenshtein(tok, last) <= maxDist)) return true;
  }
  return false;
}

function deterministicAnswer(question: string, snapshot: MatchSnapshot): string {
  const q = normalizeQuestionTypos(question);
  const activeInn =
    snapshot.scorecard.currentInnings === 2 ? snapshot.scorecard.innings2 : snapshot.scorecard.innings1;

  if (OUT_OF_SCOPE_PATTERN.test(q)) {
    return 'I cannot answer that from the recorded match data—only live ball-by-ball match statistics are available.';
  }
  if (snapshot.totalBallsRecorded === 0) {
    if (snapshot.previousCycle && snapshot.previousCycle.totalBallsRecorded > 0) {
      const prevSnapshot: MatchSnapshot = {
        match: snapshot.match,
        scorecard: snapshot.previousCycle.scorecard,
        topScorer: snapshot.previousCycle.topScorer,
        topBowler: snapshot.previousCycle.topBowler,
        lastSix: snapshot.previousCycle.lastSix,
        lastFour: snapshot.previousCycle.lastFour,
        lastWicket: snapshot.previousCycle.lastWicket,
        totalBallsRecorded: snapshot.previousCycle.totalBallsRecorded,
      };
      return `New match cycle just started (0 balls bowled yet). From the previous cycle: ${deterministicAnswer(question, prevSnapshot)}`;
    }
    return 'New match just started (no balls bowled yet in this cycle).';
  }
  if (
    /(?:best|top|leading)\s+(?:player|batter|batsman|performer)\s+(?:from|of|for|in)\s+(?:each|both)\s+teams?|both\s+teams?\s+(?:best|top)/i.test(
      q
    )
  ) {
    const topA = [...snapshot.scorecard.innings1.batting].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];
    const topB = [...snapshot.scorecard.innings2.batting].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];
    const partA = topA ? `${snapshot.match.teamA}: ${topA.name} (${topA.runs} off ${topA.balls})` : `${snapshot.match.teamA}: not batted yet`;
    const partB = topB ? `${snapshot.match.teamB}: ${topB.name} (${topB.runs} off ${topB.balls})` : `${snapshot.match.teamB}: not batted yet`;
    return `Top batters so far — ${partA}; ${partB}.`;
  }
  if (/top\s*scorer|most\s*runs|highest\s*score/i.test(q) && snapshot.topScorer) {
    const b = snapshot.topScorer;
    return `Top scorer is ${b.name} with ${b.runs} runs off ${b.balls} balls (${b.fours}x4, ${b.sixes}x6).`;
  }
  if (
    /(?:top|best|leading|highest|most)\s*(?:bowler|wik?c?k?e?ts?|wkt(?:s)?)(?:\s*(?:taker|scorer|getter))?|who\s+(?:has|took|got)\s+(?:the\s+)?most\s+wik?c?k?e?ts?/i.test(
      q
    ) &&
    snapshot.topBowler
  ) {
    const bw = snapshot.topBowler;
    return `Leading bowler is ${bw.name} with ${bw.wickets} wicket(s) for ${bw.runs} runs in ${bw.overs} overs.`;
  }

  const allBatters = [...snapshot.scorecard.innings1.batting, ...snapshot.scorecard.innings2.batting];
  const allBowlers = [...snapshot.scorecard.innings1.bowling, ...snapshot.scorecard.innings2.bowling];
  const matchedBatter = allBatters.find((b) => matchesPlayerName(q, b.name));
  const matchedBowler = allBowlers.find((bw) => matchesPlayerName(q, bw.name));
  const wantsBowling = /bowl|wicket|econ|\bover(?:s)?\b|conced/i.test(q);
  const wantsBatting = /bat|run|score|four|six|strike|\bsr\b|dismiss|\bout\b/i.test(q);

  if (matchedBowler && (wantsBowling || !matchedBatter) && !(!wantsBowling && wantsBatting && matchedBatter)) {
    return `${matchedBowler.name}: ${matchedBowler.wickets}/${matchedBowler.runs} in ${matchedBowler.overs} overs (Econ ${matchedBowler.economy}).`;
  }
  if (matchedBatter) {
    const status = matchedBatter.out ? `out (${matchedBatter.dismissal ?? 'out'})` : 'not out';
    return `${matchedBatter.name}: ${matchedBatter.runs} runs off ${matchedBatter.balls} balls (${matchedBatter.fours}x4, ${matchedBatter.sixes}x6, SR ${matchedBatter.strikeRate}), ${status}.`;
  }

  if (/target|need|chase|win/i.test(q)) {
    if (snapshot.scorecard.currentInnings === 2 && snapshot.scorecard.targetRuns !== null) {
      if (snapshot.scorecard.resultText) {
        return `Target was ${snapshot.scorecard.targetRuns}. ${snapshot.scorecard.resultText} (Innings 2: ${activeInn.runs}/${activeInn.wickets} in ${activeInn.overs} overs).`;
      }
      const remaining = Math.max(0, snapshot.scorecard.targetRuns - activeInn.runs);
      return `Target is ${snapshot.scorecard.targetRuns}. ${remaining} run${remaining === 1 ? '' : 's'} needed (Innings 2: ${activeInn.runs}/${activeInn.wickets} in ${activeInn.overs} overs).`;
    }
    return 'Innings 1 is still in progress, so no target is set yet.';
  }

  if (/fall of wickets|fow|who got out|dismissed|wickets/i.test(q)) {
    if (activeInn.fallOfWickets.length > 0) {
      const fowText = activeInn.fallOfWickets
        .map((w) => `${w.wicket}-${w.score} (${w.batter}, ${w.over})`)
        .join(', ');
      return `Innings ${activeInn.innings} (${activeInn.runs}/${activeInn.wickets} in ${activeInn.overs} overs) — Fall of wickets: ${fowText}.`;
    }
    return `Innings ${activeInn.innings} has ${activeInn.wickets} wicket(s) fallen so far (no wickets yet).`;
  }

  if (/\b(?:last|latest|recent|previous)\s+six\b|\bwho\s+hit\s+(?:the\s+)?(?:last\s+)?six\b/i.test(q)) {
    if (snapshot.lastSix) {
      const s = snapshot.lastSix;
      return `Last six was hit by ${s.striker} off ${s.bowler} (Innings ${s.innings}, ${s.over}).`;
    }
    return 'No six has been hit yet in this match cycle.';
  }

  if (/\b(?:last|latest|recent|previous)\s+four\b|\bwho\s+hit\s+(?:the\s+)?(?:last\s+)?four\b/i.test(q)) {
    if (snapshot.lastFour) {
      const f = snapshot.lastFour;
      return `Last four was hit by ${f.striker} off ${f.bowler} (Innings ${f.innings}, ${f.over}).`;
    }
    return 'No four has been hit yet in this match cycle.';
  }

  if (/\b(?:last|latest|recent|previous)\s+wik?c?k?e?t\b|\bwho\s+took\s+(?:the\s+)?(?:last\s+)?wik?c?k?e?t\b/i.test(q)) {
    if (snapshot.lastWicket) {
      const w = snapshot.lastWicket;
      return `Last wicket was ${w.dismissed} (${w.wicketKind}), taken by ${w.bowler} (Innings ${w.innings}, ${w.over}).`;
    }
    return 'No wickets have fallen yet in this match cycle.';
  }

  if (/last ball|recent|four|six|boundar/i.test(q)) {
    const totalFours = activeInn.batting.reduce((s, b) => s + b.fours, 0);
    const totalSixes = activeInn.batting.reduce((s, b) => s + b.sixes, 0);
    const recentLabels = activeInn.recentBalls.map((b) => b.label).join(', ');
    if (/last ball|recent/i.test(q)) {
      return `Recent deliveries (Innings ${activeInn.innings}): ${recentLabels || 'none yet'}. Boundaries so far: ${totalFours} four(s) and ${totalSixes} six(es).`;
    }
    return `Innings ${activeInn.innings} boundary count: ${totalFours} four(s) and ${totalSixes} six(es). Recent deliveries: ${recentLabels || 'none yet'}.`;
  }

  if (/\bscore\b|run\s*rate|overs|batting\s*team|how\s+(?:is|are)\s+.*doing|match\s+status|situation|summary/i.test(q)) {
    return `Current score (Innings ${activeInn.innings}): ${activeInn.runs}/${activeInn.wickets} in ${activeInn.overs} overs (Run Rate ${activeInn.runRate}).`;
  }

  return 'I cannot answer that reliably from the recorded match data. Try asking about the current score, overs, run rate, target, wickets, boundaries, a specific player, top scorer, or leading bowler.';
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

  const hasStats =
    snapshot.totalBallsRecorded > 0 || Boolean(snapshot.previousCycle && snapshot.previousCycle.totalBallsRecorded > 0);

  if (ai && hasStats) {
    const systemPrompt = [
      'You are Krikbuzz AI Analyst. Answer the user question using ONLY the JSON match data provided below.',
      'STRICT RULES:',
      '1. Never invent, extrapolate, or guess any number, player, or event not explicitly present in the JSON.',
      '2. First decide whether the question is strictly about this recorded match. If it is unrelated, asks for generic trivia/advice, weather, umpires, historical career stats, or future predictions, reply with EXACTLY: "I cannot answer that from the recorded match data." — never give generic answers.',
      '3. If totalBallsRecorded is 0 and previousCycle is present, answer from previousCycle and explicitly note that a new cycle just started.',
      '4. Tolerate heavy spelling mistakes, missing spaces, and typos in the user question and interpret their intent.',
      '5. Keep the answer concise (1-3 sentences).',
    ].join('\n');

    try {
      const llmReply = await ai.generateText(
        systemPrompt,
        `MATCH_DATA:\n${JSON.stringify(snapshot)}\n\nQUESTION: ${question}`,
        { maxTokens: 300, timeoutMs: 5000 }
      );
      const trimmedReply = llmReply?.replace(/\s+/g, ' ').trim();
      if (trimmedReply && /[.!?]$/.test(trimmedReply) && isGroundedAnswer(trimmedReply, snapshot)) {
        const answer =
          snapshot.totalBallsRecorded === 0 &&
          snapshot.previousCycle &&
          !/new\s+(?:match\s+)?cycle|previous\s+cycle/i.test(trimmedReply)
            ? `New match cycle just started (0 balls bowled yet). From the previous cycle: ${trimmedReply}`
            : trimmedReply;
        return { answer, grounded: true };
      }
    } catch {
      // Fall back to deterministic stats engine if the LLM client errors
    }
  }

  return { answer: deterministicAnswer(question, snapshot), grounded: true };
}
