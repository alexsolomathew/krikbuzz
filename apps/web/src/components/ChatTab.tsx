import { useState } from 'react';
import { Send } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { ChatMessage, User } from '../types';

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
    <div className="flex flex-col rounded-2xl border border-slate-800 bg-slate-900/70 p-4 h-[420px]">
      <div className="flex-1 overflow-y-auto space-y-2 pr-1">
        {messages.length === 0 ? (
          <p className="text-xs text-slate-500 text-center pt-10">No chat messages yet. Start the cheer!</p>
        ) : (
          messages.map((m) => (
            <div key={m.id} className="rounded-xl bg-slate-950/80 px-3 py-2 text-xs">
              <span className="font-bold text-emerald-400 mr-2">{m.userName}:</span>
              <span className="text-slate-200">{m.text}</span>
            </div>
          ))
        )}
      </div>

      {error && <p className="mt-2 text-xs text-rose-400" role="alert">{error}</p>}

      <form onSubmit={submit} className="mt-3 flex gap-2">
        <input
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={user ? 'Send a cheer (max 5 / 10s)...' : 'Sign in to chat...'}
          aria-label="Chat message"
          className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
        />
        <button
          type="submit"
          disabled={busy}
          aria-label="Send chat message"
          className="rounded-xl bg-emerald-500 px-3.5 py-2 text-slate-950 font-bold hover:bg-emerald-400 disabled:opacity-50"
        >
          <Send className="h-4 w-4" />
        </button>
      </form>
    </div>
  );
}
