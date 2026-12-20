import type { MatchDTO } from '../types';

export function ScorecardTab({ match }: { match: MatchDTO | null }) {
  if (!match) return <p className="text-sm text-slate-400 p-4">Loading scorecard...</p>;

  const sections = [
    { label: `${match.teamA} — Innings 1`, data: match.scorecard.innings1 },
    { label: `${match.teamB} — Innings 2`, data: match.scorecard.innings2 },
  ];

  return (
    <div className="space-y-4">
      {sections.map((sec) => (
        <section key={sec.label} className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-bold text-white">{sec.label}</h3>
            <span className="text-sm font-bold text-emerald-400 tabular-nums">
              {sec.data.runs}/{sec.data.wickets} ({sec.data.overs} ov)
            </span>
          </div>

          {sec.data.batting.length === 0 ? (
            <p className="text-xs text-slate-500">Innings has not started yet.</p>
          ) : (
            <div className="space-y-4">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="py-1.5">Batter</th>
                      <th className="py-1.5 text-right">R</th>
                      <th className="py-1.5 text-right">B</th>
                      <th className="py-1.5 text-right">4s</th>
                      <th className="py-1.5 text-right">6s</th>
                      <th className="py-1.5 text-right">SR</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 tabular-nums">
                    {sec.data.batting.map((b) => (
                      <tr key={b.name}>
                        <td className="py-1.5">
                          <span className="font-medium text-slate-200">{b.name}</span>
                          <span className="block text-[11px] text-slate-500">{b.out ? b.dismissal : 'not out'}</span>
                        </td>
                        <td className="py-1.5 text-right font-bold text-white">{b.runs}</td>
                        <td className="py-1.5 text-right text-slate-300">{b.balls}</td>
                        <td className="py-1.5 text-right text-slate-400">{b.fours}</td>
                        <td className="py-1.5 text-right text-slate-400">{b.sixes}</td>
                        <td className="py-1.5 text-right text-slate-400">{b.strikeRate.toFixed(1)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="py-1.5">Bowler</th>
                      <th className="py-1.5 text-right">O</th>
                      <th className="py-1.5 text-right">R</th>
                      <th className="py-1.5 text-right">W</th>
                      <th className="py-1.5 text-right">Econ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 tabular-nums">
                    {sec.data.bowling.map((bw) => (
                      <tr key={bw.name}>
                        <td className="py-1.5 text-slate-200">{bw.name}</td>
                        <td className="py-1.5 text-right text-slate-300">{bw.overs}</td>
                        <td className="py-1.5 text-right text-slate-300">{bw.runs}</td>
                        <td className="py-1.5 text-right font-bold text-emerald-400">{bw.wickets}</td>
                        <td className="py-1.5 text-right text-slate-400">{bw.economy.toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      ))}
    </div>
  );
}
