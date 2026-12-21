export type ExtraType = 'none' | 'wide' | 'noball' | 'bye' | 'legbye';

export interface BallRow {
  seq: number;
  cycle: number;
  innings: 1 | 2;
  over_num: number;
  ball_in_over: number;
  is_legal: boolean;
  runs_bat: number;
  extras: number;
  extra_type: ExtraType;
  total_runs: number;
  is_wicket: boolean;
  wicket_kind: string | null;
  dismissed_player: string | null;
  striker: string;
  non_striker: string;
  bowler: string;
  commentary: string | null;
  commentary_source?: 'ai' | 'template' | null;
  created_at?: string;
}

export interface BattingEntry {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  out: boolean;
  dismissal: string | null;
}

export interface BowlingEntry {
  name: string;
  legalBalls: number;
  overs: string;
  runs: number;
  wickets: number;
  economy: number;
}

export interface InningsSummary {
  innings: 1 | 2;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  batting: BattingEntry[];
  bowling: BowlingEntry[];
  fallOfWickets: Array<{ wicket: number; score: number; over: string; batter: string }>;
  recentBalls: Array<{ seq: number; label: string; isWicket: boolean; isBoundary: boolean }>;
}

export interface MatchScorecard {
  currentInnings: 1 | 2;
  targetRuns: number | null;
  nextPredictableOver: number;
  innings1: InningsSummary;
  innings2: InningsSummary;
  resultText: string | null;
}

export interface DeliveryOverride {
  runs?: number;
  isWicket?: boolean;
  extraType?: ExtraType;
  wicketKind?: string;
  dismissedEnd?: 'striker' | 'non_striker';
}

export interface NextDeliveryPlan {
  innings: 1 | 2;
  overNum: number;
  ballInOver: number;
  isLegal: boolean;
  runsBat: number;
  extras: number;
  extraType: ExtraType;
  totalRuns: number;
  isWicket: boolean;
  wicketKind: string | null;
  dismissedPlayer: string | null;
  striker: string;
  nonStriker: string;
  bowler: string;
  completesOver: boolean;
  completesInnings: boolean;
  completesMatch: boolean;
  newTargetRuns: number | null;
}

export const TEAM_LINEUPS: Record<string, { batters: string[]; bowlers: string[] }> = {
  IND: {
    batters: ['R. Sharma', 'Y. Jaiswal', 'V. Kohli', 'S. Yadav', 'R. Pant', 'H. Pandya', 'R. Jadeja', 'A. Patel', 'K. Yadav', 'J. Bumrah', 'M. Siraj'],
    bowlers: ['J. Bumrah', 'M. Siraj', 'A. Singh', 'H. Pandya', 'K. Yadav'],
  },
  AUS: {
    batters: ['T. Head', 'M. Marsh', 'S. Smith', 'G. Maxwell', 'M. Stoinis', 'T. David', 'J. Inglis', 'P. Cummins', 'M. Starc', 'A. Zampa', 'J. Hazlewood'],
    bowlers: ['M. Starc', 'P. Cummins', 'J. Hazlewood', 'A. Zampa', 'G. Maxwell'],
  },
};

export function formatOvers(legalBalls: number): string {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

function ballLabel(b: BallRow): string {
  if (b.is_wicket) return 'W';
  if (b.extra_type === 'wide') return b.total_runs > 1 ? `${b.total_runs}wd` : 'wd';
  if (b.extra_type === 'noball') return b.total_runs > 1 ? `${b.total_runs}nb` : 'nb';
  if (b.extra_type === 'bye') return `${b.extras}b`;
  if (b.extra_type === 'legbye') return `${b.extras}lb`;
  return String(b.runs_bat);
}

function getOrCreateBattingEntry(batMap: Map<string, BattingEntry>, name: string): BattingEntry {
  let entry = batMap.get(name);
  if (!entry) {
    entry = { name, runs: 0, balls: 0, fours: 0, sixes: 0, strikeRate: 0, out: false, dismissal: null };
    batMap.set(name, entry);
  }
  return entry;
}

function summarizeInnings(balls: BallRow[], inningsNum: 1 | 2): InningsSummary {
  const innBalls = balls.filter((b) => b.innings === inningsNum);
  const batMap = new Map<string, BattingEntry>();
  const bowlMap = new Map<string, BowlingEntry>();
  const fow: InningsSummary['fallOfWickets'] = [];
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;

  for (const b of innBalls) {
    runs += b.total_runs;
    if (b.is_legal) legalBalls += 1;

    const bat = getOrCreateBattingEntry(batMap, b.striker);
    if (b.extra_type !== 'wide') bat.balls += 1;
    bat.runs += b.runs_bat;
    if (b.runs_bat === 4) bat.fours += 1;
    if (b.runs_bat === 6) bat.sixes += 1;
    bat.strikeRate = bat.balls > 0 ? Number(((bat.runs * 100) / bat.balls).toFixed(2)) : 0;

    if (!bowlMap.has(b.bowler)) {
      bowlMap.set(b.bowler, { name: b.bowler, legalBalls: 0, overs: '0.0', runs: 0, wickets: 0, economy: 0 });
    }
    const bowl = bowlMap.get(b.bowler)!;
    if (b.is_legal) bowl.legalBalls += 1;
    if (b.extra_type !== 'bye' && b.extra_type !== 'legbye') bowl.runs += b.total_runs;
    bowl.overs = formatOvers(bowl.legalBalls);
    bowl.economy = bowl.legalBalls > 0 ? Number(((bowl.runs * 6) / bowl.legalBalls).toFixed(2)) : 0;

    if (b.is_wicket) {
      wickets += 1;
      const outName = b.dismissed_player ?? b.striker;
      const outBat = getOrCreateBattingEntry(batMap, outName);
      outBat.out = true;
      outBat.dismissal = b.wicket_kind ?? 'out';
      if (b.wicket_kind !== 'run out') bowl.wickets += 1;
      fow.push({ wicket: wickets, score: runs, over: formatOvers(legalBalls), batter: outName });
    } else if (b.wicket_kind === 'retired hurt' && b.dismissed_player) {
      getOrCreateBattingEntry(batMap, b.dismissed_player).dismissal = 'retired hurt';
    }
  }

  return {
    innings: inningsNum,
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: legalBalls > 0 ? Number(((runs * 6) / legalBalls).toFixed(2)) : 0,
    batting: Array.from(batMap.values()),
    bowling: Array.from(bowlMap.values()),
    fallOfWickets: fow,
    recentBalls: innBalls.slice(-12).map((b) => ({
      seq: b.seq,
      label: ballLabel(b),
      isWicket: b.is_wicket,
      isBoundary: b.runs_bat === 4 || b.runs_bat === 6,
    })),
  };
}

export function computeScorecard(
  balls: BallRow[],
  oversLimit: number,
  currentInnings: number,
  targetRuns: number | null
): MatchScorecard {
  const inn1 = summarizeInnings(balls, 1);
  const inn2 = summarizeInnings(balls, 2);
  const active = currentInnings === 2 ? inn2 : inn1;
  const activeBalls = balls.filter((b) => b.innings === currentInnings);
  const highestStartedOver = activeBalls.reduce((max, b) => Math.max(max, b.over_num), 0);
  const completedOvers = Math.floor(active.legalBalls / 6);
  const nextPredictableOver = Math.min(oversLimit + 1, Math.max(highestStartedOver + 1, completedOvers + 1));

  let resultText: string | null = null;
  if (currentInnings === 2 && targetRuns !== null) {
    if (inn2.runs >= targetRuns) {
      resultText = `Chasing side won by ${10 - inn2.wickets} wickets`;
    } else if (inn2.legalBalls >= oversLimit * 6 || inn2.wickets >= 10) {
      resultText = inn2.runs === targetRuns - 1 ? 'Match Tied' : `Defending side won by ${targetRuns - 1 - inn2.runs} runs`;
    }
  }

  return {
    currentInnings: currentInnings === 2 ? 2 : 1,
    targetRuns,
    nextPredictableOver,
    innings1: inn1,
    innings2: inn2,
    resultText,
  };
}

function pickRandomOutcome(): { extraType: ExtraType; runsBat: number; extras: number; isWicket: boolean; wicketKind: string | null } {
  const r = Math.random();
  if (r < 0.05) return { extraType: 'wide', runsBat: 0, extras: 1, isWicket: false, wicketKind: null };
  if (r < 0.07) return { extraType: 'noball', runsBat: 1, extras: 1, isWicket: false, wicketKind: null };
  if (r < 0.13) return { extraType: 'none', runsBat: 0, extras: 0, isWicket: true, wicketKind: Math.random() < 0.6 ? 'caught' : 'bowled' };
  if (r < 0.35) return { extraType: 'none', runsBat: 0, extras: 0, isWicket: false, wicketKind: null };
  if (r < 0.67) return { extraType: 'none', runsBat: 1, extras: 0, isWicket: false, wicketKind: null };
  if (r < 0.78) return { extraType: 'none', runsBat: 2, extras: 0, isWicket: false, wicketKind: null };
  if (r < 0.91) return { extraType: 'none', runsBat: 4, extras: 0, isWicket: false, wicketKind: null };
  return { extraType: 'none', runsBat: 6, extras: 0, isWicket: false, wicketKind: null };
}

export function planNextDelivery(
  ballsInCycle: BallRow[],
  match: { oversLimit: number; currentInnings: number; targetRuns: number | null; teamA: string; teamB: string },
  override?: DeliveryOverride
): NextDeliveryPlan {
  const innings: 1 | 2 = match.currentInnings === 2 ? 2 : 1;
  const battingTeam = innings === 1 ? match.teamA : match.teamB;
  const bowlingTeam = innings === 1 ? match.teamB : match.teamA;
  const lineup = TEAM_LINEUPS[battingTeam] ?? TEAM_LINEUPS.IND;
  const bowlers = (TEAM_LINEUPS[bowlingTeam] ?? TEAM_LINEUPS.AUS).bowlers;

  const innBalls = ballsInCycle.filter((b) => b.innings === innings);
  const legalSoFar = innBalls.filter((b) => b.is_legal).length;
  const wicketsSoFar = innBalls.filter((b) => b.is_wicket).length;
  const runsSoFar = innBalls.reduce((s, b) => s + b.total_runs, 0);

  // Derive striker/non-striker state by replaying prior balls in this innings
  let striker = lineup.batters[0];
  let nonStriker = lineup.batters[1];
  let nextBatterIdx = 2;

  for (const prev of innBalls) {
    striker = prev.striker;
    nonStriker = prev.non_striker;

    // 1. Rotate strike for completed running runs (bat runs, byes, legbyes)
    const runningRuns =
      prev.extra_type === 'bye' || prev.extra_type === 'legbye' ? prev.extras : prev.runs_bat;
    if (runningRuns % 2 === 1) {
      [striker, nonStriker] = [nonStriker, striker];
    }

    // 2. Replace dismissed or retired-hurt batter at the exact end they occupied
    if (prev.is_wicket || prev.wicket_kind === 'retired hurt') {
      const replacement = lineup.batters[nextBatterIdx] ?? `Batter ${nextBatterIdx + 1}`;
      nextBatterIdx += 1;
      const leaving = prev.dismissed_player ?? prev.striker;
      if (leaving === nonStriker) {
        nonStriker = replacement;
      } else {
        striker = replacement;
      }
    }

    // 3. Rotate ends after the 6th legal ball of the over
    if (prev.is_legal && prev.ball_in_over === 6) {
      [striker, nonStriker] = [nonStriker, striker];
    }
  }

  const overNum = Math.floor(legalSoFar / 6) + 1;
  const bowler = bowlers[(overNum - 1) % bowlers.length];

  const outcome = override
    ? (() => {
        const extraType = override.extraType ?? 'none';
        const r = override.runs ?? 0;
        const isRetiredHurt = override.wicketKind === 'retired hurt';
        return {
          extraType,
          runsBat: extraType === 'none' || extraType === 'noball' ? r : 0,
          extras:
            extraType === 'wide'
              ? 1 + r
              : extraType === 'noball'
              ? 1
              : extraType === 'bye' || extraType === 'legbye'
              ? r
              : 0,
          isWicket: isRetiredHurt ? false : Boolean(override.isWicket),
          wicketKind: isRetiredHurt
            ? 'retired hurt'
            : override.isWicket
            ? (override.wicketKind ?? 'caught')
            : null,
        };
      })()
    : pickRandomOutcome();

  const isLegal = outcome.extraType !== 'wide' && outcome.extraType !== 'noball';
  // Illegal deliveries preserve current legal ball index (0..5) within overNum without advancing overs
  const ballInOver = isLegal ? (legalSoFar % 6) + 1 : legalSoFar % 6;
  const totalRuns = outcome.runsBat + outcome.extras;
  const newLegal = legalSoFar + (isLegal ? 1 : 0);
  const newWickets = wicketsSoFar + (outcome.isWicket ? 1 : 0);
  const newTotalRuns = runsSoFar + totalRuns;

  const completesOver = isLegal && ballInOver === 6;
  const chasedDown = innings === 2 && match.targetRuns !== null && newTotalRuns >= match.targetRuns;
  const completesInnings = newWickets >= 10 || newLegal >= match.oversLimit * 6 || chasedDown;
  const completesMatch = innings === 2 && completesInnings;
  const newTargetRuns = innings === 1 && completesInnings ? newTotalRuns + 1 : match.targetRuns;
  const dismissedPlayer =
    outcome.isWicket || outcome.wicketKind === 'retired hurt'
      ? override?.dismissedEnd === 'non_striker'
        ? nonStriker
        : striker
      : null;

  return {
    innings,
    overNum,
    ballInOver,
    isLegal,
    runsBat: outcome.runsBat,
    extras: outcome.extras,
    extraType: outcome.extraType,
    totalRuns,
    isWicket: outcome.isWicket,
    wicketKind: outcome.wicketKind,
    dismissedPlayer,
    striker,
    nonStriker,
    bowler,
    completesOver,
    completesInnings,
    completesMatch,
    newTargetRuns,
  };
}
