import type { Ball } from '../types';

export function LiveFeedTab({
  balls,
  inningsSummary,
}: {
  balls: Ball[];
  inningsSummary: { innings: number; highlights: string[] } | null;
}) {
  const reversed = [...balls].reverse();

  return (
    <div className="space-y-3">
      {inningsSummary && (
        <section className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4">
          <h3 className="text-sm font-bold text-amber-300 mb-2">
            Innings {inningsSummary.innings} AI Highlights
          </h3>
          <ul className="list-disc pl-5 space-y-1 text-xs text-slate-200">
            {inningsSummary.highlights.map((h, idx) => (
              <li key={idx}>{h}</li>
            ))}
          </ul>
        </section>
      )}

      {reversed.length === 0 ? (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-8 text-center text-sm text-slate-400">
          Waiting for the first delivery of this match cycle...
        </div>
      ) : (
        <ul className="space-y-2">
          {reversed.map((b) => (
            <li
              key={b.seq}
              className={`rounded-xl border p-3 transition ${
                b.is_wicket
                  ? 'border-rose-500/40 bg-rose-950/20'
                  : b.runs_bat >= 4
                  ? 'border-emerald-500/30 bg-emerald-950/15'
                  : 'border-slate-800 bg-slate-900/70'
              }`}
            >
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span className="font-mono font-semibold text-slate-200">
                  Inn {b.innings} · {b.over_num - 1}.{b.ball_in_over} <span className="text-slate-500">(#{b.seq})</span>
                </span>
                <span className="font-bold text-slate-200">
                  {b.is_wicket ? 'WICKET' : `${b.total_runs} run${b.total_runs === 1 ? '' : 's'}`}
                  {b.extra_type !== 'none' ? ` (${b.extra_type})` : ''}
                </span>
              </div>
              <p className="mt-1 text-sm text-slate-100">
                {b.commentary ?? `${b.bowler} to ${b.striker}, ${b.total_runs} run(s).`}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
