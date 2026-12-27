import { useEffect, useRef, useState } from 'react';
import { Mic, MicOff, Sparkles } from 'lucide-react';
import { api, ApiError } from '../api/client';

const SUGGESTED_QUESTIONS = [
  'Who is the top scorer?',
  'Leading bowler?',
  'Last six?',
  'Match summary',
  'Who got out?',
];

interface SpeechRecognitionResultLike extends ArrayLike<{ transcript: string }> {
  isFinal?: boolean;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  onresult: ((e: { results: ArrayLike<SpeechRecognitionResultLike> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

export function AskTab({ matchId }: { matchId: string }) {
  const storageKey = `krikbuzz:ask:${matchId}`;
  const [question, setQuestion] = useState('');
  const [qaList, setQaList] = useState<Array<{ id: number; q: string; a: string }>>(() => {
    try {
      const raw = sessionStorage.getItem(storageKey);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(parsed) ? (parsed as Array<{ id: number; q: string; a: string }>) : [];
    } catch {
      return [];
    }
  });
  const [listening, setListening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const nextQaIdRef = useRef(qaList.reduce((m, item) => Math.max(m, item.id || 0), 0));

  useEffect(() => {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(qaList.slice(0, 30)));
    } catch {
      // ignore storage quota errors
    }
  }, [qaList, storageKey]);

  useEffect(() => {
    return () => {
      recRef.current?.stop?.();
      recRef.current = null;
    };
  }, []);

  const ask = async (qText: string) => {
    if (busy) return;
    const trimmed = qText.trim();
    if (!trimmed) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.askMatch(matchId, trimmed);
      const id = ++nextQaIdRef.current;
      setQaList((prev) => [{ id, q: trimmed, a: res.answer }, ...prev]);
      setQuestion('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not ask match');
    } finally {
      setBusy(false);
    }
  };

  const toggleVoice = () => {
    if (listening) {
      recRef.current?.stop();
      recRef.current = null;
      setListening(false);
      return;
    }

    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const SpeechRec = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!SpeechRec) {
      setError('Voice input is not supported in this browser.');
      return;
    }
    const rec = new SpeechRec();
    rec.lang = 'en-IN';
    rec.interimResults = true;
    recRef.current = rec;
    setError('');
    setListening(true);
    rec.onresult = (e) => {
      let finalText = '';
      let interimText = '';
      for (let i = 0; i < e.results.length; i++) {
        const result = e.results[i];
        const piece = result?.[0]?.transcript ?? '';
        if (result?.isFinal) {
          finalText += piece;
        } else {
          interimText += piece;
        }
      }
      const combined = (finalText + interimText).trimStart();
      setQuestion(combined);
      if (finalText.trim()) {
        recRef.current = null;
        setListening(false);
        rec.stop();
        void ask(finalText.trim());
      }
    };
    rec.onerror = () => {
      recRef.current = null;
      setListening(false);
    };
    rec.onend = () => {
      recRef.current = null;
      setListening(false);
    };
    try {
      rec.start();
    } catch {
      recRef.current = null;
      setListening(false);
      setError('Could not start voice input.');
    }
  };

  return (
    <div className="space-y-3.5 rounded-2xl border border-slate-800/80 bg-[#0b1422]/85 p-4 shadow-lg sm:p-5">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Sparkles className="h-4 w-4 text-emerald-400" />
            Ask the Match
          </div>
          <p className="mt-0.5 text-xs text-slate-400">
            Grounded strictly in live ball-by-ball data — typos welcome.
          </p>
        </div>
        {qaList.length > 0 && (
          <button
            type="button"
            onClick={() => setQaList([])}
            className="shrink-0 rounded-lg border border-slate-700/80 px-2 py-1 text-[11px] font-medium text-slate-400 transition hover:border-slate-500 hover:text-white"
          >
            Clear
          </button>
        )}
      </div>

      <div className="no-scrollbar flex gap-1.5 overflow-x-auto pb-0.5">
        {SUGGESTED_QUESTIONS.map((s) => (
          <button
            key={s}
            type="button"
            disabled={busy}
            onClick={() => void ask(s)}
            className="shrink-0 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-3 py-1 text-[11px] font-semibold text-emerald-200 transition hover:border-emerald-400/50 hover:bg-emerald-500/20 disabled:opacity-50"
          >
            {s}
          </button>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void ask(question);
        }}
        className="flex gap-2"
      >
        <input
          type="text"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder={listening ? 'Listening... speak now' : 'Ask anything about this match...'}
          aria-label="Ask a question about this match"
          className="flex-1 rounded-xl border border-slate-700/80 bg-[#060c16] px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none"
        />
        <button
          type="button"
          onClick={toggleVoice}
          aria-label={listening ? 'Listening' : 'Voice question'}
          className={`relative rounded-xl border px-3 py-2.5 transition ${
            listening
              ? 'border-emerald-400 bg-emerald-500/20 text-emerald-300 shadow-[0_0_16px_rgba(16,185,129,0.35)]'
              : 'border-slate-700/80 bg-[#060c16] text-slate-300 hover:border-emerald-500/40 hover:text-white'
          }`}
        >
          {listening && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -inset-1 animate-ping rounded-xl border border-emerald-400/50 opacity-50"
            />
          )}
          {listening ? <MicOff className="relative h-4 w-4" /> : <Mic className="h-4 w-4" />}
        </button>
        <button
          type="submit"
          disabled={busy}
          className="rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
        >
          {busy ? '...' : 'Ask'}
        </button>
      </form>

      {listening && (
        <div
          className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2"
          aria-live="polite"
        >
          <div className="flex items-center gap-2.5">
            <div className="flex h-5 items-center gap-1" aria-hidden="true">
              {[0, 0.14, 0.28, 0.18, 0.06].map((delay, idx) => (
                <span
                  key={idx}
                  className="voice-bar h-full w-1 rounded-full bg-gradient-to-t from-emerald-400 to-sky-300"
                  style={{ animationDelay: `${delay}s` }}
                />
              ))}
            </div>
            <span className="text-xs font-medium text-emerald-200">
              {question.trim() ? 'Listening… keep speaking' : 'Listening… ask your question'}
            </span>
          </div>
          <button
            type="button"
            onClick={toggleVoice}
            className="text-[11px] font-semibold text-emerald-300/90 transition hover:text-white"
          >
            Stop
          </button>
        </div>
      )}

      {error && (
        <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-300" role="alert">
          {error}
        </p>
      )}

      {busy && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-500/20 bg-emerald-500/5 px-3 py-2 text-xs text-emerald-300 animate-pulse">
          <Sparkles className="h-3.5 w-3.5" />
          Checking live match stats...
        </div>
      )}

      <div className="max-h-80 space-y-3 overflow-y-auto pr-0.5">
        {qaList.length === 0 && !busy ? (
          <div className="rounded-xl bg-black/20 py-6 text-center text-xs text-slate-400">
            Tap a suggested question above or ask your own!
          </div>
        ) : (
          qaList.map((item) => (
            <div key={item.id} className="space-y-1.5">
              <div className="ml-6 rounded-2xl rounded-tr-sm border border-emerald-500/25 bg-emerald-500/15 px-3.5 py-2 text-xs font-medium text-emerald-100">
                {item.q}
              </div>
              <div className="mr-6 flex items-start gap-2 rounded-2xl rounded-tl-sm border border-slate-800/80 bg-black/35 px-3.5 py-2.5 text-xs leading-relaxed text-slate-100">
                <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                <span>{item.a}</span>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
