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
    <header className="sticky top-0 z-20 rounded-2xl border border-emerald-500/20 bg-[#0d1724]/95 backdrop-blur p-4 shadow-lg">
      <div className="flex items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 font-medium text-slate-300">
          <span className="uppercase tracking-wider text-emerald-400">{match.title}</span>
          <span className="text-slate-500">· Cycle #{match.currentCycle}</span>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-semibold ${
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

      <div className="mt-2 flex flex-wrap items-baseline justify-between gap-3" aria-live="polite">
        <div>
          <span className="text-lg font-bold text-slate-200 mr-2">{battingTeam}</span>
          <span className="text-3xl font-extrabold tracking-tight text-white tabular-nums">
            {activeInn.runs}/{activeInn.wickets}
          </span>
          <span className="ml-2 text-sm font-medium text-slate-400 tabular-nums">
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

      {activeInn.recentBalls.length > 0 && (
        <div className="mt-3 flex items-center gap-1.5 overflow-x-auto pb-1" aria-label="Recent deliveries">
          {activeInn.recentBalls.map((rb) => (
            <span
              key={rb.seq}
              className={`inline-flex h-7 min-w-7 items-center justify-center rounded-full px-2 text-xs font-bold tabular-nums ${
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
