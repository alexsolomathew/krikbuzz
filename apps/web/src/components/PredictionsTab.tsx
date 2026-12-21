import { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { LeaderboardEntry, MatchDTO, User } from '../types';

const BUCKETS: Array<'0-5' | '6-10' | '11+'> = ['0-5', '6-10', '11+'];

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
  const [busy, setBusy] = useState(false);

  const nextOver = match?.scorecard.nextPredictableOver ?? 1;
  const oversLimit = match?.oversLimit ?? 5;
  const canPredict = Boolean(match) && nextOver <= oversLimit;

  useEffect(() => {
    setStatusMsg('');
    setErrorMsg('');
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
      setStatusMsg(`Locked in "${bucket}" for Innings ${match.currentInnings}, Over ${nextOver}!`);
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Prediction failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
        <h3 className="text-sm font-bold text-white">Predict Next Over Runs</h3>
        <p className="mt-1 text-xs text-slate-400">
          10 pts exact · 3 pts adjacent bucket.
        </p>

        {!match ? (
          <p className="mt-3 text-xs text-slate-400">Loading predictions...</p>
        ) : canPredict ? (
          <>
            <p className="mt-1 text-xs text-slate-400">Locks as soon as Over {nextOver} starts.</p>
            <div className="mt-3 grid grid-cols-3 gap-2">
              {BUCKETS.map((b) => (
                <button
                  key={b}
                  type="button"
                  disabled={busy}
                  onClick={() => void submit(b)}
                  className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 py-3 text-sm font-bold text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                >
                  {b} runs
                </button>
              ))}
            </div>
          </>
        ) : (
          <p className="mt-3 text-xs text-amber-300">All overs in this innings have started.</p>
        )}

        {statusMsg && <p className="mt-2 text-xs text-emerald-400">{statusMsg}</p>}
        {errorMsg && <p className="mt-2 text-xs text-rose-400" role="alert">{errorMsg}</p>}
      </section>

      <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
        <h3 className="text-sm font-bold text-white mb-2">Live Leaderboard</h3>
        {leaderboard.length === 0 ? (
          <p className="text-xs text-slate-500">No scored predictions yet.</p>
        ) : (
          <ol className="divide-y divide-slate-800 text-sm">
            {leaderboard.map((row, idx) => (
              <li key={row.userId} className="flex items-center justify-between py-2">
                <span className="text-slate-200">
                  <span className="mr-2 text-slate-500">#{idx + 1}</span>
                  {row.name}
                </span>
                <span className="font-bold text-emerald-400 tabular-nums">
                  {row.points} pts <span className="text-xs text-slate-500">({row.exactHits} exact)</span>
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
