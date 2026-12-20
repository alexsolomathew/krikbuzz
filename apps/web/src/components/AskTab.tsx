import { useEffect, useRef, useState } from 'react';
import { Mic, MicOff, Sparkles } from 'lucide-react';
import { api, ApiError } from '../api/client';

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

export function AskTab({ matchId }: { matchId: string }) {
  const [question, setQuestion] = useState('');
  const [qaList, setQaList] = useState<Array<{ id: number; q: string; a: string }>>([]);
  const [listening, setListening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const nextQaIdRef = useRef(0);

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
    rec.interimResults = false;
    recRef.current = rec;
    setError('');
    setListening(true);
    rec.onresult = (e) => {
      const transcript = e.results[0]?.[0]?.transcript ?? '';
      setQuestion(transcript);
      void ask(transcript);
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
    <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
      <div className="flex items-center gap-2 text-sm font-bold text-white">
        <Sparkles className="h-4 w-4 text-emerald-400" />
        Ask the Match (Strictly Grounded AI)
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
          placeholder="e.g. Who is the top scorer?"
          aria-label="Ask a question about this match"
          className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
        />
        <button
          type="button"
          onClick={toggleVoice}
          aria-label={listening ? 'Listening' : 'Voice question'}
          className={`rounded-xl border px-3 py-2 ${
            listening ? 'border-rose-500 bg-rose-500/20 text-rose-300' : 'border-slate-700 bg-slate-950 text-slate-300'
          }`}
        >
          {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
        </button>
        <button
          type="submit"
          disabled={busy}
          className="rounded-xl bg-emerald-500 px-4 py-2 text-sm font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
        >
          {busy ? '...' : 'Ask'}
        </button>
      </form>

      {error && <p className="text-xs text-rose-400" role="alert">{error}</p>}

      <div className="space-y-2 max-h-72 overflow-y-auto">
        {qaList.map((item) => (
          <div key={item.id} className="rounded-xl bg-slate-950/80 p-3 text-xs space-y-1">
            <div className="font-semibold text-emerald-300">Q: {item.q}</div>
            <div className="text-slate-200">A: {item.a}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
