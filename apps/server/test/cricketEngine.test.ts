import { describe, expect, it } from 'vitest';
import { computeScorecard, planNextDelivery, type BallRow } from '../src/domain/cricketEngine.js';

function makeBall(partial: Partial<BallRow>): BallRow {
  return {
    seq: 1,
    cycle: 1,
    innings: 1,
    over_num: 1,
    ball_in_over: 1,
    is_legal: true,
    runs_bat: 0,
    extras: 0,
    extra_type: 'none',
    total_runs: 0,
    is_wicket: false,
    wicket_kind: null,
    dismissed_player: null,
    striker: 'R. Sharma',
    non_striker: 'Y. Jaiswal',
    bowler: 'M. Starc',
    commentary: null,
    ...partial,
  };
}

describe('cricketEngine', () => {
  it('excludes wides and no-balls from legal overs and computes exact run rate', () => {
    const balls: BallRow[] = [
      makeBall({ seq: 1, ball_in_over: 1, is_legal: true, runs_bat: 4, total_runs: 4 }),
      makeBall({ seq: 2, ball_in_over: 1, is_legal: false, extras: 1, extra_type: 'wide', total_runs: 1 }),
      makeBall({ seq: 3, ball_in_over: 2, is_legal: true, runs_bat: 6, total_runs: 6 }),
      makeBall({ seq: 4, ball_in_over: 3, is_legal: true, is_wicket: true, wicket_kind: 'caught', dismissed_player: 'R. Sharma' }),
    ];
    const card = computeScorecard(balls, 5, 1, null);
    expect(card.innings1.runs).toBe(11);
    expect(card.innings1.wickets).toBe(1);
    expect(card.innings1.legalBalls).toBe(3);
    expect(card.innings1.overs).toBe('0.3');
    expect(card.innings1.runRate).toBe(22);
    expect(card.nextPredictableOver).toBe(2); // over 1 already started
  });

  it('transitions from over 1 ball 6 (0.6) to over 2 ball 1 (1.1) and rotates strike', () => {
    const balls: BallRow[] = Array.from({ length: 6 }, (_, i) =>
      makeBall({ seq: i + 1, over_num: 1, ball_in_over: i + 1, runs_bat: 0, total_runs: 0 })
    );
    const next = planNextDelivery(
      balls,
      {
        oversLimit: 5,
        currentInnings: 1,
        targetRuns: null,
        teamA: 'IND',
        teamB: 'AUS',
      },
      { runs: 0 }
    );
    expect(next.overNum).toBe(2);
    expect(next.ballInOver).toBe(1);
    expect(next.striker).toBe('Y. Jaiswal'); // rotated at end of over 1
  });

  it('handles non-striker run-out accurately in both summarizeInnings and planNextDelivery', () => {
    const b1 = makeBall({
      seq: 1,
      ball_in_over: 1,
      is_legal: true,
      is_wicket: true,
      wicket_kind: 'run out',
      dismissed_player: 'Y. Jaiswal', // non-striker hasn't faced a ball yet
    });
    const card = computeScorecard([b1], 5, 1, null);
    const sharma = card.innings1.batting.find((b) => b.name === 'R. Sharma');
    const jaiswal = card.innings1.batting.find((b) => b.name === 'Y. Jaiswal');
    expect(sharma?.out).toBe(false);
    expect(jaiswal?.out).toBe(true);
    expect(jaiswal?.dismissal).toBe('run out');
    expect(card.innings1.bowling[0].wickets).toBe(0); // bowler not credited for run out

    const next = planNextDelivery([b1], {
      oversLimit: 5,
      currentInnings: 1,
      targetRuns: null,
      teamA: 'IND',
      teamB: 'AUS',
    });
    expect(next.striker).toBe('R. Sharma');
    expect(next.nonStriker).toBe('V. Kohli');
  });

  it('handles retired hurt without incrementing wickets and handles byes/legbyes/noballs', () => {
    const balls: BallRow[] = [
      makeBall({ seq: 1, ball_in_over: 1, extra_type: 'bye', runs_bat: 0, extras: 1, total_runs: 1 }),
      makeBall({ seq: 2, ball_in_over: 2, striker: 'Y. Jaiswal', non_striker: 'R. Sharma', extra_type: 'legbye', runs_bat: 0, extras: 2, total_runs: 2 }),
      makeBall({ seq: 3, ball_in_over: 2, is_legal: false, striker: 'Y. Jaiswal', non_striker: 'R. Sharma', extra_type: 'noball', runs_bat: 4, extras: 1, total_runs: 5 }),
      makeBall({ seq: 4, ball_in_over: 3, striker: 'Y. Jaiswal', non_striker: 'R. Sharma', is_wicket: false, wicket_kind: 'retired hurt', dismissed_player: 'Y. Jaiswal' }),
    ];
    const card = computeScorecard(balls, 5, 1, null);
    expect(card.innings1.runs).toBe(8);
    expect(card.innings1.wickets).toBe(0);
    expect(card.innings1.legalBalls).toBe(3);
    expect(card.innings1.batting.find((b) => b.name === 'Y. Jaiswal')?.dismissal).toBe('retired hurt');

    const next = planNextDelivery(
      balls,
      {
        oversLimit: 5,
        currentInnings: 1,
        targetRuns: null,
        teamA: 'IND',
        teamB: 'AUS',
      },
      { runs: 0 }
    );
    expect(next.striker).toBe('V. Kohli');
    expect(next.nonStriker).toBe('R. Sharma');
  });

  it('rotates strike properly on odd runs, wicket on 6th ball, and completes innings on target chase', () => {
    const balls: BallRow[] = [
      makeBall({ seq: 1, ball_in_over: 1, runs_bat: 1, total_runs: 1 }),
      makeBall({ seq: 2, ball_in_over: 2, striker: 'Y. Jaiswal', non_striker: 'R. Sharma', runs_bat: 0, total_runs: 0 }),
      makeBall({ seq: 3, ball_in_over: 3, striker: 'Y. Jaiswal', non_striker: 'R. Sharma', runs_bat: 0, total_runs: 0 }),
      makeBall({ seq: 4, ball_in_over: 4, striker: 'Y. Jaiswal', non_striker: 'R. Sharma', runs_bat: 0, total_runs: 0 }),
      makeBall({ seq: 5, ball_in_over: 5, striker: 'Y. Jaiswal', non_striker: 'R. Sharma', runs_bat: 0, total_runs: 0 }),
      makeBall({ seq: 6, ball_in_over: 6, striker: 'Y. Jaiswal', non_striker: 'R. Sharma', is_wicket: true, wicket_kind: 'caught', dismissed_player: 'Y. Jaiswal' }),
    ];
    const nextOver2 = planNextDelivery(balls, {
      oversLimit: 5,
      currentInnings: 1,
      targetRuns: null,
      teamA: 'IND',
      teamB: 'AUS',
    });
    // Y. Jaiswal dismissed -> replaced by V. Kohli at striker end, then over ends -> rotated so R. Sharma is on strike
    expect(nextOver2.striker).toBe('R. Sharma');
    expect(nextOver2.nonStriker).toBe('V. Kohli');

    const chaseBall = planNextDelivery([], {
      oversLimit: 5,
      currentInnings: 2,
      targetRuns: 4,
      teamA: 'IND',
      teamB: 'AUS',
    }, { runs: 4 });
    expect(chaseBall.completesInnings).toBe(true);
    expect(chaseBall.completesMatch).toBe(true);
  });
});
