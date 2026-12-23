import { useEffect, useRef, useState } from 'react';
import { Bell, LogIn, LogOut, MessageSquare, Radio, Sparkles, Table2, Trophy } from 'lucide-react';
import { api, ApiError } from './api/client';
import { AskTab } from './components/AskTab';
import { AuthModal } from './components/AuthModal';
import { ChatTab } from './components/ChatTab';
import { LiveFeedTab } from './components/LiveFeedTab';
import { PredictionsTab } from './components/PredictionsTab';
import { ScoreboardHeader } from './components/ScoreboardHeader';
import { ScorecardTab } from './components/ScorecardTab';
import { useMatchSocket } from './hooks/useMatchSocket';
import type { User } from './types';

type TabId = 'feed' | 'scorecard' | 'predict' | 'chat' | 'ask';
const TABS: Array<{ id: TabId; label: string; icon: typeof Radio }> = [
  { id: 'feed', label: 'Live', icon: Radio },
  { id: 'scorecard', label: 'Scorecard', icon: Table2 },
  { id: 'predict', label: 'Predict', icon: Trophy },
  { id: 'chat', label: 'Chat', icon: MessageSquare },
  { id: 'ask', label: 'Ask AI', icon: Sparkles },
];

export function App() {
  const matchId = 'demo';
  const { match, balls, leaderboard, chat, inningsSummary, connectionState, offlineMeta } = useMatchSocket(matchId);
  const [activeTab, setActiveTab] = useState<TabId>('feed');
  const [showAuth, setShowAuth] = useState(false);
  const [pushState, setPushState] = useState<string>('');
  const [simError, setSimError] = useState<string | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  // JWT lives in HttpOnly cookie (XSS-safe); sessionStorage holds non-sensitive UI profile only
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(() => {
    try {
      const raw = sessionStorage.getItem('krikbuzz:user');
      return raw ? (JSON.parse(raw) as User) : null;
    } catch {
      return null;
    }
  });

  useEffect(() => {
    void api
      .me()
      .then((res) => {
        setUser(res.user);
        sessionStorage.setItem('krikbuzz:user', JSON.stringify(res.user));
      })
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) {
          sessionStorage.removeItem('krikbuzz:user');
          setToken(null);
          setUser(null);
        }
      });

    if ('serviceWorker' in navigator && 'PushManager' in window) {
      void navigator.serviceWorker.ready
        .then((reg) => reg.pushManager.getSubscription())
        .then((sub) => {
          if (sub) setPushState('Alerts On');
        })
        .catch(() => {});
    }
  }, []);

  const handleSimulate = async (body: Record<string, unknown>) => {
    setSimError(null);
    try {
      await api.simulateBall(matchId, token ?? undefined, body);
    } catch (err) {
      setSimError(err instanceof ApiError ? err.message : 'Simulation failed');
    }
  };

  const handleAuth = (newToken: string, newUser: User) => {
    sessionStorage.setItem('krikbuzz:user', JSON.stringify(newUser));
    setToken(newToken);
    setUser(newUser);
  };

  const logout = () => {
    sessionStorage.removeItem('krikbuzz:user');
    setToken(null);
    setUser(null);
    void api.logout().catch(() => {});
  };

  const enableWicketAlerts = async () => {
    try {
      if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
        setPushState('Push unsupported');
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      // Toggle off when alerts are already enabled
      if (existing && pushState === 'Alerts On') {
        await existing.unsubscribe().catch(() => {});
        setPushState('');
        return;
      }
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        setPushState('Denied');
        return;
      }
      const { publicKey } = await api.getVapidKey();
      if (!publicKey) {
        setPushState('VAPID not configured');
        return;
      }
      const padding = '='.repeat((4 - (publicKey.length % 4)) % 4);
      const base64 = (publicKey + padding).replace(/-/g, '+').replace(/_/g, '/');
      const rawData = window.atob(base64);
      const applicationServerKey = new Uint8Array([...rawData].map((c) => c.charCodeAt(0)));
      if (existing) {
        try {
          await api.subscribePush(existing.toJSON(), token);
          setPushState('Alerts On');
          return;
        } catch {
          await existing.unsubscribe().catch(() => {});
        }
      }
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
      await api.subscribePush(sub.toJSON(), token);
      setPushState('Alerts On');
    } catch (err) {
      console.error('[push]', err);
      const name = err instanceof Error ? err.name : '';
      if (name === 'AbortError') {
        setPushState('Use Chrome/Phone');
      } else if (err instanceof ApiError) {
        setPushState(`Failed (${err.status})`);
      } else {
        setPushState('Failed');
      }
    }
  };

  const onTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % TABS.length;
    if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + TABS.length) % TABS.length;
    if (nextIdx !== null) {
      e.preventDefault();
      setActiveTab(TABS[nextIdx].id);
      tabRefs.current[nextIdx]?.focus();
    }
  };

  return (
    <div className="mx-auto min-h-screen max-w-4xl px-3 pb-24 pt-2 sm:px-6 sm:pt-3">
      <nav className="mb-2 flex items-center justify-between gap-2">
        <span className="whitespace-nowrap text-sm font-black tracking-tight text-white sm:text-base">
          KRIKBUZZ <span className="text-emerald-400">LIVE</span>
        </span>
        <div className="flex items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={() => void enableWicketAlerts()}
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-xl border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-200 hover:border-emerald-500/40 sm:px-2.5"
          >
            <Bell className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            {pushState || 'Wicket Alerts'}
          </button>
          {user ? (
            <button
              type="button"
              onClick={logout}
              className="inline-flex max-w-[140px] items-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 sm:max-w-none sm:px-3"
            >
              <span className="truncate">{user.name}</span>
              <LogOut className="h-3.5 w-3.5 shrink-0" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setShowAuth(true)}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-emerald-500 px-2.5 py-1.5 text-xs font-bold text-slate-950 sm:px-3"
            >
              <LogIn className="h-3.5 w-3.5 shrink-0" />
              Sign In
            </button>
          )}
        </div>
      </nav>

      <div className="sticky top-0 z-20 space-y-2.5 bg-[#050a12]/90 pb-2.5 pt-1 backdrop-blur-md">
        <ScoreboardHeader match={match} connectionState={connectionState} offlineMeta={offlineMeta} />

        <div
          role="tablist"
          aria-label="Match sections"
          className="grid grid-cols-5 gap-1 rounded-2xl border border-slate-800/80 bg-[#0b1422]/90 p-1 shadow-lg"
        >
          {TABS.map((t, idx) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                id={`tab-${t.id}`}
                ref={(el) => {
                  tabRefs.current[idx] = el;
                }}
                role="tab"
                type="button"
                tabIndex={activeTab === t.id ? 0 : -1}
                aria-selected={activeTab === t.id}
                aria-controls={`panel-${t.id}`}
                onClick={() => setActiveTab(t.id)}
                onKeyDown={(e) => onTabKeyDown(e, idx)}
                className={`inline-flex items-center justify-center gap-1 rounded-xl py-2 text-[11px] font-bold transition sm:gap-1.5 sm:text-xs ${
                  activeTab === t.id
                    ? 'bg-emerald-500 text-slate-950 shadow-md shadow-emerald-500/20'
                    : 'text-slate-300 hover:bg-white/5 hover:text-white'
                }`}
              >
                <Icon className="hidden h-3.5 w-3.5 sm:inline-block" />
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {user?.role === 'admin' && (
        <div className="mt-2 space-y-2">
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs">
            <span className="mr-auto font-bold text-amber-300">Admin Controls:</span>
            <button
              type="button"
              onClick={() => void handleSimulate({})}
              className="rounded-lg bg-slate-800 px-2.5 py-1 font-semibold text-slate-100 hover:bg-slate-700"
            >
              Simulate Ball
            </button>
            <button
              type="button"
              onClick={() => void handleSimulate({ runs: 6 })}
              className="rounded-lg bg-emerald-600 px-2.5 py-1 font-semibold text-white hover:bg-emerald-500"
            >
              Simulate 6
            </button>
            <button
              type="button"
              onClick={() => void handleSimulate({ isWicket: true, wicketKind: 'bowled' })}
              className="rounded-lg bg-rose-600 px-2.5 py-1 font-semibold text-white hover:bg-rose-500"
            >
              Simulate Wicket
            </button>
          </div>
          {simError && (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300"
            >
              <span>{simError}</span>
              <button
                type="button"
                onClick={() => setSimError(null)}
                className="shrink-0 font-semibold text-rose-200 underline hover:text-white"
              >
                Dismiss
              </button>
            </div>
          )}
        </div>
      )}

      <main
        id={`panel-${activeTab}`}
        role="tabpanel"
        aria-labelledby={`tab-${activeTab}`}
        className="mt-4"
      >
        {activeTab === 'feed' && <LiveFeedTab balls={balls} inningsSummary={inningsSummary} />}
        {activeTab === 'scorecard' && <ScorecardTab match={match} />}
        {activeTab === 'predict' && (
          <PredictionsTab match={match} leaderboard={leaderboard} token={token} user={user} onRequireAuth={() => setShowAuth(true)} />
        )}
        {activeTab === 'chat' && (
          <ChatTab matchId={matchId} messages={chat} token={token} user={user} onRequireAuth={() => setShowAuth(true)} />
        )}
        {activeTab === 'ask' && <AskTab matchId={matchId} />}
      </main>

      {showAuth && <AuthModal onAuth={handleAuth} onClose={() => setShowAuth(false)} />}
    </div>
  );
}
