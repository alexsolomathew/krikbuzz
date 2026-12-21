export interface User {
  id: string;
  email: string;
  name: string;
  role: 'fan' | 'admin';
}

export interface Ball {
  seq: number;
  cycle: number;
  innings: 1 | 2;
  over_num: number;
  ball_in_over: number;
  is_legal: boolean;
  runs_bat: number;
  extras: number;
  extra_type: 'none' | 'wide' | 'noball' | 'bye' | 'legbye';
  total_runs: number;
  is_wicket: boolean;
  wicket_kind: string | null;
  dismissed_player: string | null;
  striker: string;
  non_striker: string;
  bowler: string;
  commentary: string | null;
  commentary_source?: 'ai' | 'template' | null;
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

export interface MatchDTO {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  oversLimit: number;
  status: 'live' | 'completed';
  currentCycle: number;
  currentInnings: 1 | 2;
  targetRuns: number | null;
  nextSeq: number;
  scorecard: {
    currentInnings: 1 | 2;
    targetRuns: number | null;
    nextPredictableOver: number;
    innings1: InningsSummary;
    innings2: InningsSummary;
    resultText: string | null;
  };
}

export interface LeaderboardEntry {
  userId: string;
  name: string;
  points: number;
  exactHits: number;
}

export interface ChatMessage {
  id: string;
  userName: string;
  text: string;
  createdAt: string;
}
