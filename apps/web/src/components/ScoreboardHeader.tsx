import { Radio, WifiOff } from 'lucide-react';
import type { ConnectionState } from '../hooks/useMatchSocket';
import type { MatchDTO } from '../types';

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
      <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 animate-pulse">
        <div className="h-4 w-40 rounded bg-slate-800 mb-3" />
        <div className="h-8 w-56 rounded bg-slate-800" />
      </div>
    );
  }

  const sc = match.scorecard;
  const activeInn = sc.currentInnings === 2 ? sc.innings2 : sc.innings1;
  const battingTeam = sc.currentInnings === 2 ? match.teamB : match.teamA;
  const minsAgo = offlineMeta ? Math.max(1, Math.round((Date.now() - offlineMeta.savedAt) / 60000)) : 0;

  return (
    <header className="rounded-2xl border border-emerald-500/20 bg-[#0d1724]/95 p-3 shadow-lg backdrop-blur sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs">
        <div className="flex min-w-0 items-center gap-1.5 font-medium text-slate-300">
          <span className="truncate uppercase tracking-wider text-emerald-400">{match.title}</span>
          <span className="shrink-0 whitespace-nowrap text-slate-500">· Cycle #{match.currentCycle}</span>
        </div>
        <span
          className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 font-semibold ${
            connectionState === 'live'
              ? 'bg-emerald-500/15 text-emerald-300'
              : connectionState === 'offline'
              ? 'bg-amber-500/15 text-amber-300'
              : 'bg-sky-500/15 text-sky-300'
          }`}
        >
          {connectionState === 'offline' ? <WifiOff className="h-3.5 w-3.5" /> : <Radio className="h-3.5 w-3.5" />}
          {offlineMeta
            ? `${offlineMeta.isStale ? 'Stale ' : ''}Offline Cache (${minsAgo}m ago)`
            : connectionState.toUpperCase()}
        </span>
      </div>

      <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 sm:mt-2" aria-live="polite">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-base font-bold text-slate-200 sm:text-lg">{battingTeam}</span>
          <span className="text-2xl font-extrabold tracking-tight text-white tabular-nums sm:text-3xl">
            {activeInn.runs}/{activeInn.wickets}
          </span>
          <span className="text-xs font-medium text-slate-400 tabular-nums sm:text-sm">
            ({activeInn.overs} / {match.oversLimit} ov)
          </span>
        </div>
        <div className="text-right text-xs text-slate-300 tabular-nums">
          <div>CRR <strong className="text-white">{activeInn.runRate.toFixed(2)}</strong></div>
          {sc.targetRuns !== null && (
            <div className="text-amber-300">Target {sc.targetRuns} (Need {Math.max(0, sc.targetRuns - activeInn.runs)})</div>
          )}
        </div>
      </div>

      {sc.resultText && (
        <div className="mt-2 inline-flex items-center rounded-lg border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-1 text-xs font-semibold text-emerald-300">
          {sc.resultText}
        </div>
      )}

      {activeInn.recentBalls.length > 0 && (
        <div className="no-scrollbar mt-2.5 flex items-center gap-1.5 overflow-x-auto pb-0.5 sm:mt-3" aria-label="Recent deliveries">
          {activeInn.recentBalls.map((rb) => (
            <span
              key={rb.seq}
              className={`inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full px-1.5 text-xs font-bold tabular-nums sm:h-7 sm:min-w-7 sm:px-2 ${
                rb.isWicket
                  ? 'bg-rose-500 text-white'
                  : rb.isBoundary
                  ? 'bg-emerald-500 text-slate-950'
                  : 'bg-slate-800 text-slate-200'
              }`}
            >
              {rb.label}
            </span>
          ))}
        </div>
      )}
    </header>
  );
}
