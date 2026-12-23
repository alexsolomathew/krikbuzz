import { useEffect, useState } from 'react';
import { CheckCircle2, Lock, Trophy } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { LeaderboardEntry, MatchDTO, User } from '../types';

const BUCKETS: Array<{ value: '0-5' | '6-10' | '11+'; hint: string }> = [
  { value: '0-5', hint: 'Tight over' },
  { value: '6-10', hint: 'Steady over' },
  { value: '11+', hint: 'Big over!' },
];

export function PredictionsTab({
  match,
  leaderboard,
  token,
  user,
  onRequireAuth,
}: {
  match: MatchDTO | null;
  leaderboard: LeaderboardEntry[];
  token: string | null;
  user: User | null;
  onRequireAuth: () => void;
}) {
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [selectedBucket, setSelectedBucket] = useState<'0-5' | '6-10' | '11+' | null>(null);
  const [busy, setBusy] = useState(false);

  const nextOver = match?.scorecard.nextPredictableOver ?? 1;
  const oversLimit = match?.oversLimit ?? 20;
  const canPredict = Boolean(match) && nextOver <= oversLimit;

  useEffect(() => {
    setStatusMsg('');
    setErrorMsg('');
    setSelectedBucket(null);
  }, [nextOver, match?.currentCycle]);

  const submit = async (bucket: '0-5' | '6-10' | '11+') => {
    if (!user) {
      onRequireAuth();
      return;
    }
    if (!match) return;
    setBusy(true);
    setStatusMsg('');
    setErrorMsg('');
    try {
      await api.placePrediction(match.id, match.currentInnings, nextOver, bucket, token);
      setSelectedBucket(bucket);
      setStatusMsg(`Locked in "${bucket}" for Innings ${match.currentInnings}, Over ${nextOver}!`);
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Prediction failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-slate-800/80 bg-[#0b1422]/85 p-4 shadow-lg sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-white">Predict Next Over Runs</h3>
            <p className="mt-0.5 text-xs text-slate-400">10 pts exact · 3 pts adjacent bucket</p>
          </div>
          {canPredict && (
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-bold text-emerald-300">
              <Lock className="h-3 w-3" />
              Over {nextOver} open
            </span>
          )}
        </div>

        {!match ? (
          <p className="mt-3 text-xs text-slate-400">Loading predictions...</p>
        ) : canPredict ? (
          <>
            <p className="mt-2 text-xs text-slate-400">
              {user
                ? `Tap a range below — locks as soon as Over ${nextOver} starts.`
                : 'Sign in (or use Demo Fan Login) to lock in your pick.'}
            </p>
            <div className="mt-3 grid grid-cols-3 gap-2.5">
              {BUCKETS.map((b) => {
                const isSelected = selectedBucket === b.value;
                return (
                  <button
                    key={b.value}
                    type="button"
                    disabled={busy}
                    onClick={() => void submit(b.value)}
                    className={`rounded-2xl border px-2 py-3.5 text-center transition disabled:opacity-50 ${
                      isSelected
                        ? 'border-emerald-400 bg-emerald-500 text-slate-950 shadow-lg shadow-emerald-500/20'
                        : 'border-emerald-500/25 bg-emerald-500/10 text-emerald-200 hover:border-emerald-400/50 hover:bg-emerald-500/20'
                    }`}
                  >
                    <div className="text-sm font-black sm:text-base">{b.value}</div>
                    <div className={`mt-0.5 text-[10px] font-medium ${isSelected ? 'text-slate-900' : 'text-slate-400'}`}>
                      {b.hint}
                    </div>
                  </button>
                );
              })}
            </div>
          </>
        ) : (
          <p className="mt-3 rounded-xl border border-amber-400/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            All overs in this innings have started. Next innings opens shortly.
          </p>
        )}

        {statusMsg && (
          <p className="mt-3 flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {statusMsg}
          </p>
        )}
        {errorMsg && (
          <p className="mt-3 text-xs font-medium text-rose-400" role="alert">
            {errorMsg}
          </p>
        )}
      </section>

      <section className="rounded-2xl border border-slate-800/80 bg-[#0b1422]/85 p-4 shadow-lg sm:p-5">
        <div className="mb-3 flex items-center gap-2">
          <Trophy className="h-4 w-4 text-amber-400" />
          <h3 className="text-sm font-bold text-white">Live Leaderboard</h3>
        </div>
        {leaderboard.length === 0 ? (
          <p className="rounded-xl bg-black/25 py-6 text-center text-xs text-slate-400">
            No scored predictions yet — pick the next over above!
          </p>
        ) : (
          <ol className="space-y-2 text-sm">
            {leaderboard.map((row, idx) => (
              <li
                key={row.userId}
                className="flex items-center justify-between rounded-xl border border-slate-800/70 bg-black/25 px-3 py-2.5"
              >
                <div className="flex items-center gap-2.5">
                  <span
                    className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-xs font-black ${
                      idx === 0
                        ? 'bg-amber-400 text-slate-950'
                        : idx === 1
                        ? 'bg-slate-300 text-slate-950'
                        : idx === 2
                        ? 'bg-orange-400 text-slate-950'
                        : 'bg-slate-800 text-slate-300'
                    }`}
                  >
                    {idx + 1}
                  </span>
                  <span className="font-semibold text-slate-100">{row.name}</span>
                </div>
                <span className="font-extrabold text-emerald-400 tabular-nums">
                  {row.points} pts <span className="text-xs font-normal text-slate-400">({row.exactHits} exact)</span>
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
