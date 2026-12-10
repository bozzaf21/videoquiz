import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Bookmark, BookmarkCheck, Check, KeyRound, Loader2, Search, Volume2, X } from 'lucide-react';
import { api, type DeepLookupEntry } from '../lib/api';
import { speakWord } from '../lib/audio';

interface LookupProps {
  onVocabChanged: () => void;
  onOpenSettings: () => void;
}

const PART_LABELS: Record<string, string> = {
  task1: 'Writing Task 1',
  task2: 'Writing Task 2',
  speaking: 'Speaking',
};

function normalizeEntry(raw: Partial<DeepLookupEntry> | undefined): DeepLookupEntry {
  return {
    term: raw?.term ?? '',
    ipa: raw?.ipa ?? '',
    pos: raw?.pos ?? '',
    level: raw?.level ?? '',
    meaning: raw?.meaning ?? '',
    definition: raw?.definition ?? '',
    family: Array.isArray(raw?.family) ? raw.family : [],
    collocations: Array.isArray(raw?.collocations) ? raw.collocations : [],
    usage: Array.isArray(raw?.usage) ? raw.usage : [],
    paraphrases: Array.isArray(raw?.paraphrases) ? raw.paraphrases : [],
    antonyms: Array.isArray(raw?.antonyms) ? raw.antonyms : [],
    contexts: Array.isArray(raw?.contexts) ? raw.contexts : [],
    topics: Array.isArray(raw?.topics) ? raw.topics : [],
    mistakes: Array.isArray(raw?.mistakes) ? raw.mistakes : [],
    samples: Array.isArray(raw?.samples) ? raw.samples : [],
    pronunciation: {
      stress: raw?.pronunciation?.stress ?? '',
      tips: Array.isArray(raw?.pronunciation?.tips) ? raw.pronunciation.tips : [],
      practice: raw?.pronunciation?.practice ?? '',
    },
    grammar: Array.isArray(raw?.grammar) ? raw.grammar : [],
  };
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
      .then((res) => setRecent(res.items.map((x) => ({ term: x.term, result: normalizeEntry(x.result) }))))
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
      const norm = normalizeEntry(res.result);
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

  const jumpTabs = entry
    ? [
        { id: 'exam', label: 'Bài thi', show: entry.usage.length > 0 },
        { id: 'syn', label: 'Đồng nghĩa', show: entry.paraphrases.length > 0 || entry.antonyms.length > 0 },
        { id: 'context', label: 'Ngữ cảnh', show: entry.contexts.length > 0 || entry.topics.length > 0 },
        { id: 'mistakes', label: 'Lỗi hay gặp', show: entry.mistakes.length > 0 },
        { id: 'samples', label: 'Câu mẫu', show: entry.samples.length > 0 },
        { id: 'sound', label: 'Phát âm', show: Boolean(entry.pronunciation.stress || entry.pronunciation.tips.length) },
        { id: 'grammar', label: 'Ngữ pháp', show: entry.grammar.length > 0 },
      ].filter((t) => t.show)
    : [];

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
        <article className="rounded-3xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 overflow-hidden shadow-sm">
          {/* Hero */}
          <header className="p-6 bg-neutral-900 text-white dark:bg-neutral-950 border-b border-neutral-800 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 lang="en" className="text-3xl font-bold tracking-tight">
                  {entry.term}
                </h2>
                <button
                  type="button"
                  onClick={() => speakWord(entry.term)}
                  aria-label="Nghe phát âm"
                  className="p-2 rounded-xl bg-white/10 hover:bg-white/20 transition-colors"
                >
                  <Volume2 className="w-4 h-4" />
                </button>
                {entry.level && (
                  <span className="px-2 py-0.5 rounded-md text-xs font-bold bg-indigo-500 text-white">
                    {entry.level}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-sm text-neutral-300">
                {entry.ipa && <span className="font-mono">{entry.ipa}</span>}
                {entry.pos && (
                  <span className="px-2 py-0.5 rounded-md bg-white/10 text-xs">{entry.pos}</span>
                )}
              </div>
              <p className="text-lg font-semibold text-indigo-300">{entry.meaning}</p>
              {entry.definition && (
                <p lang="en" className="text-sm text-neutral-300">
                  {entry.definition}
                </p>
              )}
            </div>

            <div className="shrink-0 flex flex-col items-start sm:items-end gap-1.5">
              <button
                type="button"
                onClick={handleAddToVocab}
                disabled={isSaved || savingCard}
                className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold transition-colors ${
                  isSaved
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                    : 'bg-white text-neutral-900 hover:opacity-90'
                }`}
              >
                {isSaved ? <BookmarkCheck className="w-4 h-4" /> : <Bookmark className="w-4 h-4" />}
                <span>{isSaved ? 'Đã có trong sổ từ' : savingCard ? 'Đang lưu...' : 'Thêm vào sổ từ'}</span>
              </button>
              <span className="text-[11px] text-neutral-400">
                {isSaved ? 'Đã thêm vào Sổ từ vựng & Ôn tập SRS.' : 'Lưu để ôn tập bằng Spaced Repetition.'}
              </span>
            </div>
          </header>

          {/* Jump nav */}
          {jumpTabs.length > 1 && (
            <nav className="px-6 py-3 border-b border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950/50 flex flex-wrap gap-1.5">
              {jumpTabs.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() =>
                    document.getElementById(`lookup-sec-${t.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                  }
                  className="px-2.5 py-1 rounded-lg text-xs font-medium text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/70 dark:hover:bg-neutral-800 transition-colors"
                >
                  {t.label}
                </button>
              ))}
            </nav>
          )}

          <div className="p-6 space-y-8">
            {/* Family & Collocations */}
            {(entry.family.length > 0 || entry.collocations.length > 0) && (
              <section className="space-y-3">
                <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-500">
                  Họ từ và cụm hay đi cùng
                </h3>
                <div className="grid sm:grid-cols-2 gap-4">
                  {entry.family.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-xs font-semibold text-neutral-500">Cùng gốc</p>
                      <div className="flex flex-wrap gap-1.5">
                        {entry.family.map((f) => (
                          <span key={f} lang="en" className="px-2.5 py-1 rounded-lg text-xs bg-neutral-100 dark:bg-neutral-800 font-medium">
                            {f}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                  {entry.collocations.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-xs font-semibold text-neutral-500">Hay đi cùng (Collocations)</p>
                      <div className="flex flex-wrap gap-1.5">
                        {entry.collocations.map((c) => (
                          <span key={c} lang="en" className="px-2.5 py-1 rounded-lg text-xs bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300 font-medium">
                            {c}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </section>
            )}

            {/* Usage in IELTS */}
            {entry.usage.length > 0 && (
              <section id="lookup-sec-exam" className="space-y-3">
                <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-500">
                  Dùng trong bài thi IELTS
                </h3>
                <div className="grid sm:grid-cols-3 gap-3">
                  {entry.usage.map((u) => (
                    <div key={u.part} className="rounded-2xl border border-neutral-200 dark:border-neutral-800 p-4 space-y-2 bg-neutral-50/50 dark:bg-neutral-950/40">
                      <p className="text-xs font-bold text-indigo-600 dark:text-indigo-400">
                        {PART_LABELS[u.part] ?? u.part}
                      </p>
                      {u.sentence ? (
                        <p lang="en" className="text-sm font-medium leading-relaxed">
                          {u.sentence}
                        </p>
                      ) : (
                        <p className="text-xs italic text-neutral-400">Ít hợp với phần thi này</p>
                      )}
                      {u.note && <p className="text-xs text-neutral-500 leading-relaxed">{u.note}</p>}
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Paraphrases & Antonyms */}
            {(entry.paraphrases.length > 0 || entry.antonyms.length > 0) && (
              <section id="lookup-sec-syn" className="space-y-3">
                <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-500">
                  Đồng nghĩa và trái nghĩa
                </h3>
                <div className="grid sm:grid-cols-2 gap-4">
                  <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 p-4 space-y-2.5">
                    <h4 className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                      Đồng nghĩa, dùng để paraphrase
                    </h4>
                    {entry.paraphrases.length > 0 ? (
                      <ul className="space-y-2">
                        {entry.paraphrases.map((p) => (
                          <li key={p.phrase} className="text-xs space-y-0.5">
                            <span lang="en" className="font-semibold text-sm text-neutral-900 dark:text-white">
                              {p.phrase}
                            </span>
                            {p.note && <p className="text-neutral-500">{p.note}</p>}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-xs text-neutral-400">Không có từ đồng nghĩa sát nghĩa.</p>
                    )}
                  </div>
                  <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 p-4 space-y-2.5">
                    <h4 className="text-xs font-semibold text-rose-600 dark:text-rose-400">Trái nghĩa</h4>
                    {entry.antonyms.length > 0 ? (
                      <ul className="space-y-2">
                        {entry.antonyms.map((a) => (
                          <li key={a.word} className="text-xs space-y-0.5">
                            <span lang="en" className="font-semibold text-sm text-neutral-900 dark:text-white">
                              {a.word}
                            </span>
                            {a.note && <p className="text-neutral-500">{a.note}</p>}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-xs text-neutral-400">Không có từ trái nghĩa rõ ràng.</p>
                    )}
                  </div>
                </div>
              </section>
            )}

            {/* Contexts & Topics */}
            {(entry.contexts.length > 0 || entry.topics.length > 0) && (
              <section id="lookup-sec-context" className="space-y-3">
                <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-500">
                  Dùng trong ngữ cảnh nào
                </h3>
                {entry.topics.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-neutral-500">Chủ đề IELTS hay gặp:</span>
                    {entry.topics.map((tp) => (
                      <span key={tp} className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-neutral-100 dark:bg-neutral-800">
                        {tp}
                      </span>
                    ))}
                  </div>
                )}
                {entry.contexts.length > 0 && (
                  <div className="grid sm:grid-cols-3 gap-3">
                    {entry.contexts.map((c) => (
                      <div key={c.label} className="rounded-2xl border border-neutral-200 dark:border-neutral-800 p-4 space-y-1.5">
                        <p className="text-xs font-bold">{c.label}</p>
                        {c.note && <p className="text-xs text-neutral-500">{c.note}</p>}
                        {c.example && (
                          <p lang="en" className="text-xs italic text-neutral-700 dark:text-neutral-300 pt-1">
                            &ldquo;{c.example}&rdquo;
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}

            {/* Common mistakes */}
            {entry.mistakes.length > 0 && (
              <section id="lookup-sec-mistakes" className="space-y-3">
                <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-500">
                  Lỗi người Việt hay mắc
                </h3>
                <div className="space-y-3">
                  {entry.mistakes.map((m) => (
                    <div key={m.wrong} className="rounded-2xl border border-neutral-200 dark:border-neutral-800 p-4 space-y-1.5">
                      <p lang="en" className="text-sm text-rose-600 dark:text-rose-400 flex items-start gap-2">
                        <X className="w-4 h-4 shrink-0 mt-0.5" />
                        <s className="opacity-90">{m.wrong}</s>
                      </p>
                      <p lang="en" className="text-sm text-emerald-600 dark:text-emerald-400 font-medium flex items-start gap-2">
                        <Check className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>{m.right}</span>
                      </p>
                      {m.why && <p className="text-xs text-neutral-500 pl-6">{m.why}</p>}
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* High-band samples */}
            {entry.samples.length > 0 && (
              <section id="lookup-sec-samples" className="space-y-3">
                <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-500">
                  Câu mẫu band cao
                </h3>
                <div className="space-y-3">
                  {entry.samples.map((s) => (
                    <div key={s.sentence} className="rounded-2xl border border-neutral-200 dark:border-neutral-800 p-4 space-y-1 bg-neutral-50/50 dark:bg-neutral-950/40">
                      <p lang="en" className="text-sm font-medium">
                        {s.sentence}
                      </p>
                      {s.why && <p className="text-xs text-neutral-500">{s.why}</p>}
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Pronunciation */}
            {(entry.pronunciation.stress || entry.pronunciation.tips.length > 0) && (
              <section id="lookup-sec-sound" className="space-y-3">
                <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-500">
                  Phát âm cho người Việt
                </h3>
                <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 p-4 space-y-2.5">
                  {entry.pronunciation.stress && (
                    <p className="text-sm font-medium">{entry.pronunciation.stress}</p>
                  )}
                  {entry.pronunciation.tips.length > 0 && (
                    <ol className="list-decimal list-inside space-y-1 text-xs text-neutral-600 dark:text-neutral-300">
                      {entry.pronunciation.tips.map((tip) => (
                        <li key={tip}>{tip}</li>
                      ))}
                    </ol>
                  )}
                  {entry.pronunciation.practice && (
                    <p className="text-xs pt-1 text-neutral-500">
                      <span className="font-semibold mr-1.5">Câu luyện:</span>
                      <q lang="en" className="text-neutral-800 dark:text-neutral-200 font-medium">
                        {entry.pronunciation.practice}
                      </q>
                    </p>
                  )}
                </div>
              </section>
            )}

            {/* Grammar */}
            {entry.grammar.length > 0 && (
              <section id="lookup-sec-grammar" className="space-y-3">
                <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-500">
                  Ngữ pháp đi kèm
                </h3>
                <div className="grid sm:grid-cols-2 gap-3">
                  {entry.grammar.map((g) => (
                    <div key={g.pattern} className="rounded-2xl border border-neutral-200 dark:border-neutral-800 p-4 space-y-1.5">
                      <code lang="en" className="text-xs font-semibold px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
                        {g.pattern}
                      </code>
                      {g.example && (
                        <p lang="en" className="text-sm font-medium">
                          {g.example}
                        </p>
                      )}
                      {g.note && <p className="text-xs text-neutral-500">{g.note}</p>}
                    </div>
                  ))}
                </div>
              </section>
            )}

            <p className="text-[11px] text-neutral-400 pt-2 border-t border-neutral-100 dark:border-neutral-800">
              Nội dung do Gemini AI soạn để tự học, có thể có sai sót nhỏ. Khi cần chắc chắn, hãy đối chiếu với từ điển.
            </p>
          </div>
        </article>
      )}
    </main>
  );
}
