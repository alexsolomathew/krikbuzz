import { Sparkles } from 'lucide-react';
import type { Ball } from '../types';

function outcomeLabel(b: Ball): string {
  if (b.is_wicket) return 'W';
  if (b.extra_type === 'wide') return `${b.total_runs}wd`;
  if (b.extra_type === 'noball') return `${b.total_runs}nb`;
  if (b.extra_type === 'bye') return `${b.total_runs}b`;
  if (b.extra_type === 'legbye') return `${b.total_runs}lb`;
  if (b.runs_bat === 0) return '•';
  return String(b.runs_bat);
}

function outcomeBadgeClass(b: Ball): string {
  if (b.is_wicket) return 'bg-rose-500 text-white ring-1 ring-rose-300/60';
  if (b.runs_bat === 6) return 'bg-amber-400 text-slate-950 ring-1 ring-amber-200/70';
  if (b.runs_bat === 4) return 'bg-emerald-400 text-slate-950 ring-1 ring-emerald-200/70';
  if (b.extra_type !== 'none') return 'bg-sky-500/20 text-sky-200 ring-1 ring-sky-400/40';
  return 'bg-slate-800 text-slate-200 ring-1 ring-white/10';
}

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
        <section className="rounded-2xl border border-amber-400/30 bg-gradient-to-br from-amber-500/15 to-slate-900/80 p-4 shadow-lg">
          <h3 className="mb-2 flex items-center gap-1.5 text-sm font-bold text-amber-300">
            <Sparkles className="h-4 w-4" />
            Innings {inningsSummary.innings} AI Highlights
          </h3>
          <ul className="list-disc space-y-1 pl-5 text-xs text-slate-100">
            {inningsSummary.highlights.map((h, idx) => (
              <li key={idx}>{h}</li>
            ))}
          </ul>
        </section>
      )}

      {reversed.length === 0 ? (
        <div className="rounded-2xl border border-slate-800/80 bg-[#0b1422]/70 p-10 text-center text-sm text-slate-400">
          Waiting for the first delivery of this match cycle...
        </div>
      ) : (
        <ul className="space-y-2.5">
          {reversed.map((b) => (
            <li
              key={b.seq}
              className={`flex items-start gap-3 rounded-2xl border p-3.5 transition ${
                b.is_wicket
                  ? 'border-rose-500/40 bg-gradient-to-r from-rose-950/35 to-[#0b1422]/90'
                  : b.runs_bat === 6
                  ? 'border-amber-400/35 bg-gradient-to-r from-amber-950/25 to-[#0b1422]/90'
                  : b.runs_bat === 4
                  ? 'border-emerald-500/35 bg-gradient-to-r from-emerald-950/25 to-[#0b1422]/90'
                  : 'border-slate-800/80 bg-[#0b1422]/80 hover:border-slate-700'
              }`}
            >
              <div className="flex shrink-0 flex-col items-center gap-1">
                <span
                  className={`inline-flex h-10 min-w-10 items-center justify-center rounded-xl px-1.5 text-sm font-black tabular-nums shadow-md ${outcomeBadgeClass(b)}`}
                >
                  {outcomeLabel(b)}
                </span>
                <span className="font-mono text-[10px] font-semibold text-slate-400 tabular-nums">
                  {b.over_num - 1}.{b.ball_in_over}
                </span>
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs">
                  <span className="font-semibold text-slate-300">
                    {b.bowler} <span className="text-slate-500">to</span> {b.striker}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {b.commentary_source === 'ai' && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">
                        <Sparkles className="h-2.5 w-2.5" />
                        AI
                      </span>
                    )}
                    <span className="font-mono text-[10px] text-slate-500">Inn {b.innings} · #{b.seq}</span>
                  </div>
                </div>
                <p className="mt-1 text-sm leading-relaxed text-slate-100">
                  {b.commentary ?? `${b.bowler} to ${b.striker}, ${b.total_runs} run(s).`}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
