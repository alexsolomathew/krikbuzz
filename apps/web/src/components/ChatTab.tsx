import { useState } from 'react';
import { MessageSquare, Send } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { ChatMessage, User } from '../types';

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return parts.length >= 2
    ? `${parts[0][0]}${parts[1][0]}`.toUpperCase()
    : name.slice(0, 2).toUpperCase();
}

export function ChatTab({
  matchId,
  messages,
  token,
  user,
  onRequireAuth,
}: {
  matchId: string;
  messages: ChatMessage[];
  token: string | null;
  user: User | null;
  onRequireAuth: () => void;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!user) {
      onRequireAuth();
      return;
    }
    if (!text.trim()) return;
    setBusy(true);
    setError('');
    try {
      await api.postChat(matchId, text.trim(), token);
      setText('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to send message');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-[440px] flex-col rounded-2xl border border-slate-800/80 bg-[#0b1422]/85 p-4 shadow-lg">
      <div className="mb-3 flex items-center justify-between border-b border-slate-800/70 pb-2.5">
        <div className="flex items-center gap-2 text-sm font-bold text-white">
          <MessageSquare className="h-4 w-4 text-emerald-400" />
          Live Fan Chat
        </div>
        <span className="text-[11px] text-slate-400">AI-moderated · max 5 / 10s</span>
      </div>

      <div className="flex-1 space-y-2.5 overflow-y-auto pr-1">
        {messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center text-xs text-slate-400">
            <MessageSquare className="mb-2 h-7 w-7 text-slate-600" />
            No chat messages yet. Start the cheer!
          </div>
        ) : (
          messages.map((m) => (
            <div key={m.id} className="flex items-start gap-2.5 rounded-xl border border-slate-800/60 bg-black/25 px-3 py-2.5">
              <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 text-[10px] font-black text-emerald-300">
                {initials(m.userName)}
              </span>
              <div className="min-w-0 flex-1 text-xs">
                <div className="font-bold text-emerald-300">{m.userName}</div>
                <p className="mt-0.5 break-words text-sm leading-snug text-slate-100">{m.text}</p>
              </div>
            </div>
          ))
        )}
      </div>

      {error && (
        <p className="mt-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-300" role="alert">
          {error}
        </p>
      )}

      <form onSubmit={submit} className="mt-3 flex gap-2">
        <input
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={user ? 'Send a cheer...' : 'Sign in to join the chat...'}
          aria-label="Chat message"
          className="flex-1 rounded-xl border border-slate-700/80 bg-[#060c16] px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none"
        />
        <button
          type="submit"
          disabled={busy}
          aria-label="Send chat message"
          className="inline-flex items-center justify-center rounded-xl bg-emerald-500 px-4 py-2.5 font-bold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
        >
          <Send className="h-4 w-4" />
        </button>
      </form>
    </div>
  );
}
