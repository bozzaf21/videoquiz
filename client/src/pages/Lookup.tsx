import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { KeyRound, Loader2, Search } from 'lucide-react';
import { api, type DeepLookupEntry } from '../lib/api';
import { DeepWordCard, normalizeDeepEntry } from '../components/DeepWordCard';

interface LookupProps {
  onVocabChanged: () => void;
  onOpenSettings: () => void;
}

export function Lookup({ onVocabChanged, onOpenSettings }: LookupProps) {
  const [searchParams] = useSearchParams();
  const initialTerm = searchParams.get('term') || '';
  const [query, setQuery] = useState(initialTerm);
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  const [busyTerm, setBusyTerm] = useState('');
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState('');
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [entry, setEntry] = useState<DeepLookupEntry | null>(null);
  const [recent, setRecent] = useState<Array<{ term: string; result: DeepLookupEntry }>>([]);
  const [savedWords, setSavedWords] = useState<Set<string>>(new Set());
  const [savingCard, setSavingCard] = useState(false);

  useEffect(() => {
    api
      .getSettings()
      .then((res) => setHasKey(res.hasGeminiKey))
      .catch(() => setHasKey(false));
    api
      .getDeepRecent()
      .then((res) => setRecent(res.items.map((x) => ({ term: x.term, result: normalizeDeepEntry(x.result) }))))
      .catch(() => {});
    api
      .getVocab()
      .then((res) => setSavedWords(new Set(res.items.map((w) => w.word.toLowerCase()))))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (initialTerm.trim()) {
      setQuery(initialTerm);
      void runLookup(initialTerm);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTerm]);

  useEffect(() => {
    if (!busyTerm) return;
    const start = Date.now();
    const id = window.setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => {
      window.clearInterval(id);
      setElapsed(0);
    };
  }, [busyTerm]);

  const runLookup = async (rawTerm: string) => {
    if (busyTerm) return;
    setSuggestions([]);
    const clean = rawTerm.replace(/[’‘]/g, "'").toLowerCase().replace(/\s+/g, ' ').trim();
    if (
      !clean ||
      clean.length > 40 ||
      clean.split(' ').length > 4 ||
      (!/^[a-z][a-z' -]*[a-z]$/.test(clean) && !/^[a-z]$/.test(clean))
    ) {
      setError('Chỉ nhập một từ hoặc cụm từ tiếng Anh, tối đa 4 chữ.');
      return;
    }

    const hit = recent.find((r) => r.term === clean);
    if (hit) {
      setEntry(hit.result);
      setError('');
      return;
    }

    setBusyTerm(clean);
    setError('');
    setEntry(null);
    try {
      const res = await api.deepLookup(clean);
      if (!res.ok || !res.result) {
        setError(res.error || 'Chưa tìm thấy từ này. Hãy kiểm tra lại chính tả.');
        setSuggestions(res.suggestions ?? []);
        return;
      }
      const norm = normalizeDeepEntry(res.result);
      setEntry(norm);
      setHasKey(true);
      setRecent((prev) => [{ term: clean, result: norm }, ...prev.filter((x) => x.term !== clean)].slice(0, 20));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Chưa tra được từ này. Hãy thử lại.');
    } finally {
      setBusyTerm('');
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runLookup(query);
  };

  const isSaved = entry ? savedWords.has(entry.term.toLowerCase()) : false;

  const handleAddToVocab = async () => {
    if (!entry || isSaved || savingCard) return;
    setSavingCard(true);
    try {
      await api.saveVocab({
        word: entry.term,
        phonetic: entry.ipa,
        part_of_speech: entry.pos,
        meaning: entry.definition,
        vi_meaning: entry.meaning,
        example_sentence: entry.samples[0]?.sentence || entry.usage.find((u) => u.sentence)?.sentence || '',
      });
      setSavedWords((prev) => new Set(prev).add(entry.term.toLowerCase()));
      onVocabChanged();
    } finally {
      setSavingCard(false);
    }
  };

  return (
    <main className="max-w-4xl mx-auto px-4 py-8 space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">Tra cứu từ vựng IELTS</h1>
        <p className="text-sm text-neutral-500">
          Gõ một từ hoặc cụm từ tiếng Anh (tối đa 4 chữ) để xem nghĩa, collocations, cách dùng trong IELTS, lỗi hay gặp và phát âm.
        </p>
      </header>

      {hasKey === false && (
        <div className="rounded-2xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-sm text-amber-800 dark:text-amber-300">
            <KeyRound className="w-4 h-4 shrink-0" />
            <span>Cần nhập Gemini API Key miễn phí từ Google AI Studio để tra cứu sâu.</span>
          </div>
          <button
            type="button"
            onClick={onOpenSettings}
            className="px-3.5 py-1.5 rounded-xl bg-amber-600 text-white text-xs font-semibold hover:bg-amber-700"
          >
            Nhập API Key
          </button>
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        noValidate
        className="rounded-3xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-5 shadow-sm space-y-4"
      >
        <div className="space-y-2">
          <label htmlFor="deep-lookup-input" className="block text-xs font-semibold uppercase tracking-wider text-neutral-500">
            Từ cần tra
          </label>
          <div className="flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-neutral-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                id="deep-lookup-input"
                type="search"
                lang="en"
                maxLength={40}
                value={query}
                readOnly={Boolean(busyTerm)}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setError('');
                  setSuggestions([]);
                }}
                placeholder="mitigate"
                className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
            <button
              type="submit"
              disabled={Boolean(busyTerm)}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-60 transition-colors"
            >
              {busyTerm ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
              <span>{busyTerm ? 'Đang tra...' : 'Tra từ'}</span>
            </button>
          </div>

          {busyTerm && (
            <p className="text-xs text-neutral-500">
              Đang soạn mục tra cứu cho &ldquo;{busyTerm}&rdquo; bằng Gemini ({elapsed} giây)...
            </p>
          )}
          {error && <p className="text-xs text-red-500">{error}</p>}

          {suggestions.length > 0 && !busyTerm && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <span className="text-xs text-neutral-500">Có phải bạn muốn tra:</span>
              {suggestions.map((s) => (
                <button
                  key={s}
                  type="button"
                  lang="en"
                  onClick={() => {
                    setQuery(s);
                    void runLookup(s);
                  }}
                  className="px-2.5 py-1 rounded-lg text-xs font-medium bg-indigo-50 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300 hover:bg-indigo-100"
                >
                  {s}
                </button>
              ))}
            </div>
          )}
        </div>

        {recent.length > 0 && (
          <div className="pt-2 border-t border-neutral-100 dark:border-neutral-800 flex flex-wrap items-center gap-2">
            <span className="text-xs text-neutral-400">Đã tra (lưu cache):</span>
            {recent.map((item) => (
              <button
                key={item.term}
                type="button"
                lang="en"
                onClick={() => {
                  setQuery(item.term);
                  setEntry(item.result);
                  setError('');
                }}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                  entry?.term.toLowerCase() === item.term
                    ? 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-900'
                    : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-700'
                }`}
              >
                {item.term}
              </button>
            ))}
          </div>
        )}
      </form>

      {busyTerm && (
        <div className="rounded-3xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-6 space-y-4 animate-pulse">
          <div className="h-7 w-44 rounded-lg bg-neutral-200 dark:bg-neutral-800" />
          <div className="h-4 w-72 rounded bg-neutral-200 dark:bg-neutral-800" />
          <div className="grid sm:grid-cols-3 gap-3 pt-2">
            <div className="h-24 rounded-2xl bg-neutral-100 dark:bg-neutral-800/70" />
            <div className="h-24 rounded-2xl bg-neutral-100 dark:bg-neutral-800/70" />
            <div className="h-24 rounded-2xl bg-neutral-100 dark:bg-neutral-800/70" />
          </div>
        </div>
      )}

      {!busyTerm && entry && (
        <DeepWordCard
          entry={entry}
          isSaved={isSaved}
          savingCard={savingCard}
          onAddToVocab={handleAddToVocab}
        />
      )}
    </main>
  );
}
