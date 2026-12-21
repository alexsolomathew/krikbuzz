import { Radio, WifiOff } from 'lucide-react';
import type { ConnectionState } from '../hooks/useMatchSocket';
import type { MatchDTO } from '../types';

function teamBadge(teamCode: string): string | null {
  const code = teamCode.trim().toUpperCase();
  if (code.startsWith('IND')) return '/images/ind-badge.jpg';
  if (code.startsWith('AUS')) return '/images/aus-badge.jpg';
  return null;
}

export function ScoreboardHeader({
  match,
  connectionState,
  offlineMeta,
}: {
  match: MatchDTO | null;
  connectionState: ConnectionState;
  offlineMeta: { savedAt: number; isStale: boolean } | null;
}) {
  if (!match) {
    return (
      <div className="rounded-2xl border border-slate-800/80 bg-[#0b1422]/90 p-5 animate-pulse">
        <div className="h-4 w-44 rounded bg-slate-800 mb-3" />
        <div className="h-10 w-60 rounded bg-slate-800" />
      </div>
    );
  }

  const sc = match.scorecard;
  const activeInn = sc.currentInnings === 2 ? sc.innings2 : sc.innings1;
  const battingTeam = sc.currentInnings === 2 ? match.teamB : match.teamA;
  const bowlingTeam = sc.currentInnings === 2 ? match.teamA : match.teamB;
  const battingBadge = teamBadge(battingTeam);
  const bowlingBadge = teamBadge(bowlingTeam);
  const minsAgo = offlineMeta ? Math.max(1, Math.round((Date.now() - offlineMeta.savedAt) / 60000)) : 0;

  return (
    <header className="relative overflow-hidden rounded-2xl border border-emerald-400/20 bg-[#07101c] shadow-2xl shadow-black/50">
      <img
        src="/images/stadium-hero.jpg"
        alt=""
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full object-cover object-center opacity-35"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[#050b14]/55 via-[#071220]/75 to-[#060d18]/95"
      />

      <div className="relative p-3.5 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs">
          <div className="flex min-w-0 items-center gap-2 font-medium text-slate-200">
            <span className="truncate font-semibold uppercase tracking-wider text-emerald-300">
              {match.title}
            </span>
            <span className="shrink-0 whitespace-nowrap rounded-md bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300 backdrop-blur">
              Cycle #{match.currentCycle}
            </span>
          </div>
          <span
            className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-bold backdrop-blur ${
              connectionState === 'live'
                ? 'border-emerald-400/30 bg-emerald-500/20 text-emerald-200'
                : connectionState === 'offline'
                ? 'border-amber-400/30 bg-amber-500/20 text-amber-200'
                : 'border-sky-400/30 bg-sky-500/20 text-sky-200'
            }`}
          >
            {connectionState === 'live' ? (
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
              </span>
            ) : connectionState === 'offline' ? (
              <WifiOff className="h-3.5 w-3.5" />
            ) : (
              <Radio className="h-3.5 w-3.5" />
            )}
            {offlineMeta
              ? `${offlineMeta.isStale ? 'Stale ' : ''}Offline (${minsAgo}m ago)`
              : connectionState.toUpperCase()}
          </span>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3" aria-live="polite">
          <div className="flex items-center gap-3">
            {battingBadge && (
              <div className="h-11 w-11 shrink-0 overflow-hidden rounded-full border border-emerald-400/50 bg-[#0a1220] shadow-lg shadow-black/50 sm:h-13 sm:w-13">
                <img
                  src={battingBadge}
                  alt={`${battingTeam} crest`}
                  className="h-full w-full scale-[1.6] object-cover"
                />
              </div>
            )}
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold tracking-wide text-slate-100 sm:text-base">{battingTeam}</span>
                <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-emerald-300">
                  Batting
                </span>
                {bowlingBadge && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                    vs
                    <span className="inline-flex h-4 w-4 overflow-hidden rounded-full border border-white/20 bg-[#0a1220]">
                      <img
                        src={bowlingBadge}
                        alt={`${bowlingTeam} crest`}
                        className="h-full w-full scale-[1.6] object-cover"
                      />
                    </span>
                    {bowlingTeam}
                  </span>
                )}
              </div>
              <div className="flex items-baseline gap-2">
                <span className="text-3xl font-black tracking-tight text-white tabular-nums sm:text-4xl">
                  {activeInn.runs}/{activeInn.wickets}
                </span>
                <span className="text-xs font-semibold text-slate-300 tabular-nums sm:text-sm">
                  ({activeInn.overs} / {match.oversLimit} ov)
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-col items-end gap-1 text-right text-xs tabular-nums">
            <div className="rounded-lg border border-white/10 bg-black/35 px-2.5 py-1 text-slate-300 backdrop-blur">
              CRR <strong className="ml-1 text-sm text-white">{activeInn.runRate.toFixed(2)}</strong>
            </div>
            {sc.targetRuns !== null && (
              <div className="rounded-lg border border-amber-400/30 bg-amber-500/15 px-2.5 py-0.5 font-semibold text-amber-200 backdrop-blur">
                Target {sc.targetRuns} · Need {Math.max(0, sc.targetRuns - activeInn.runs)}
              </div>
            )}
          </div>
        </div>

        {sc.resultText && (
          <div className="mt-2.5 inline-flex items-center rounded-lg border border-emerald-400/35 bg-emerald-500/20 px-3 py-1 text-xs font-bold text-emerald-200 backdrop-blur">
            {sc.resultText}
          </div>
        )}

        {activeInn.recentBalls.length > 0 && (
          <div
            className="no-scrollbar mt-3 flex items-center gap-1.5 overflow-x-auto border-t border-white/10 pt-2.5"
            aria-label="Recent deliveries"
          >
            <span className="mr-1 shrink-0 text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Recent
            </span>
            {activeInn.recentBalls.map((rb) => (
              <span
                key={rb.seq}
                className={`inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full px-1.5 text-xs font-extrabold tabular-nums shadow-sm sm:h-7 sm:min-w-7 sm:px-2 ${
                  rb.isWicket
                    ? 'bg-rose-500 text-white ring-1 ring-rose-300/60'
                    : rb.label === '6'
                    ? 'bg-amber-400 text-slate-950 ring-1 ring-amber-200/70'
                    : rb.isBoundary
                    ? 'bg-emerald-400 text-slate-950 ring-1 ring-emerald-200/70'
                    : 'bg-slate-800/90 text-slate-100 ring-1 ring-white/10'
                }`}
              >
                {rb.label}
              </span>
            ))}
          </div>
        )}
      </div>
    </header>
  );
}
