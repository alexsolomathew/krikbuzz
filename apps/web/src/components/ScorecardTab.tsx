import type { MatchDTO } from '../types';

function teamBadge(teamCode: string): string | null {
  const code = teamCode.trim().toUpperCase();
  if (code.startsWith('IND')) return '/images/ind-badge.jpg';
  if (code.startsWith('AUS')) return '/images/aus-badge.jpg';
  return null;
}

export function ScorecardTab({ match }: { match: MatchDTO | null }) {
  if (!match) {
    return (
      <div className="rounded-2xl border border-slate-800/80 bg-[#0b1422]/80 p-6 text-center text-sm text-slate-400 animate-pulse">
        Loading scorecard...
      </div>
    );
  }

  const sections = [
    { label: `${match.teamA} — Innings 1`, team: match.teamA, data: match.scorecard.innings1 },
    { label: `${match.teamB} — Innings 2`, team: match.teamB, data: match.scorecard.innings2 },
  ];

  return (
    <div className="space-y-4">
      {sections.map((sec) => {
        const badge = teamBadge(sec.team);
        return (
          <section
            key={sec.label}
            className="overflow-hidden rounded-2xl border border-slate-800/80 bg-[#0b1422]/85 shadow-lg"
          >
            <div className="flex items-center justify-between border-b border-slate-800/80 bg-white/[0.02] px-4 py-3">
              <div className="flex items-center gap-2.5">
                {badge && (
                  <span className="inline-flex h-7 w-7 overflow-hidden rounded-full border border-white/15 bg-[#0a1220]">
                    <img src={badge} alt={`${sec.team} crest`} className="h-full w-full scale-[1.6] object-cover" />
                  </span>
                )}
                <h3 className="text-sm font-bold text-white">{sec.label}</h3>
              </div>
              <span className="rounded-lg bg-emerald-500/15 px-2.5 py-1 text-xs font-extrabold text-emerald-300 tabular-nums sm:text-sm">
                {sec.data.runs}/{sec.data.wickets} ({sec.data.overs} ov)
              </span>
            </div>

            {sec.data.batting.length === 0 ? (
              <p className="p-5 text-center text-xs text-slate-400">Innings has not started yet.</p>
            ) : (
              <div className="space-y-4 p-4">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-400">
                      <tr>
                        <th className="pb-2">Batter</th>
                        <th className="pb-2 text-right">R</th>
                        <th className="pb-2 text-right">B</th>
                        <th className="pb-2 text-right">4s</th>
                        <th className="pb-2 text-right">6s</th>
                        <th className="pb-2 text-right">SR</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/50 tabular-nums">
                      {sec.data.batting.map((b) => (
                        <tr key={b.name} className="transition hover:bg-white/[0.03]">
                          <td className="py-2 pr-2">
                            <span className={`font-semibold ${b.out ? 'text-slate-300' : 'text-white'}`}>
                              {b.name}
                              {!b.out && <span className="ml-1 text-emerald-400">*</span>}
                            </span>
                            <span className={`block text-[11px] ${b.out ? 'text-slate-500' : 'text-emerald-400/80'}`}>
                              {b.out ? b.dismissal : 'not out'}
                            </span>
                          </td>
                          <td className="py-2 text-right font-extrabold text-white">{b.runs}</td>
                          <td className="py-2 text-right text-slate-300">{b.balls}</td>
                          <td className="py-2 text-right text-slate-400">{b.fours}</td>
                          <td className="py-2 text-right text-slate-400">{b.sixes}</td>
                          <td className="py-2 text-right text-slate-400">{b.strikeRate.toFixed(1)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {sec.data.fallOfWickets.length > 0 && (
                  <div className="rounded-xl border border-rose-500/20 bg-rose-950/15 p-3">
                    <div className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-rose-300">
                      Fall of Wickets
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {sec.data.fallOfWickets.map((w) => (
                        <span
                          key={w.wicket}
                          className="rounded-md bg-black/35 px-2 py-0.5 text-[11px] text-slate-200 tabular-nums"
                        >
                          <strong className="text-rose-300">
                            {w.wicket}-{w.score}
                          </strong>{' '}
                          {w.batter} ({w.over})
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-400">
                      <tr>
                        <th className="pb-2">Bowler</th>
                        <th className="pb-2 text-right">O</th>
                        <th className="pb-2 text-right">R</th>
                        <th className="pb-2 text-right">W</th>
                        <th className="pb-2 text-right">Econ</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/50 tabular-nums">
                      {sec.data.bowling.map((bw) => (
                        <tr key={bw.name} className="transition hover:bg-white/[0.03]">
                          <td className="py-2 pr-2 font-medium text-slate-200">{bw.name}</td>
                          <td className="py-2 text-right text-slate-300">{bw.overs}</td>
                          <td className="py-2 text-right text-slate-300">{bw.runs}</td>
                          <td className="py-2 text-right font-extrabold text-emerald-400">{bw.wickets}</td>
                          <td className="py-2 text-right text-slate-400">{bw.economy.toFixed(2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
