import { useEffect, useState } from 'react';
import { BookOpenText, Loader2, Plus, Sparkles, Trash2 } from 'lucide-react';
import { api, type ReadingArticle } from '../lib/api';
import { ClickableSubtitle } from '../components/ClickableSubtitle';
import { WordPopover } from '../components/WordPopover';

interface ReadingProps {
  onVocabChanged: () => void;
}

export function Reading({ onVocabChanged }: ReadingProps) {
  const [articles, setArticles] = useState<ReadingArticle[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [savedWords, setSavedWords] = useState<Set<string>>(new Set());
  const [lookup, setLookup] = useState<{ word: string; sentence: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [title, setTitle] = useState('');
  const [level, setLevel] = useState('B1');
  const [genLevel, setGenLevel] = useState(() => localStorage.getItem('echoline_reading_level') || 'B1');
  const [content, setContent] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([api.getReadings(), api.getVocab()])
      .then(([rRes, vRes]) => {
        setArticles(rRes.items);
        if (rRes.items.length > 0) setActiveId(rRes.items[0].id);
        setSavedWords(new Set(vRes.items.map((w) => w.word.toLowerCase())));
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const handleGenerate = async () => {
    if (generating) return;
    setGenerating(true);
    setError('');
    try {
      const res = await api.generateReading(genLevel);
      setArticles((prev) => [res.item, ...prev]);
      setActiveId(res.item.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không tạo được bài đọc.');
    } finally {
      setGenerating(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!content.trim()) return;
    setError('');
    try {
      const res = await api.createReading({
        title: title.trim() || undefined,
        level,
        content: content.trim(),
      });
      setArticles((prev) => [res.item, ...prev]);
      setActiveId(res.item.id);
      setTitle('');
      setContent('');
      setShowAdd(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không lưu được bài đọc.');
    }
  };

  const handleDelete = async (id: number) => {
    await api.deleteReading(id).catch(() => {});
    setArticles((prev) => {
      const next = prev.filter((a) => a.id !== id);
      if (activeId === id) setActiveId(next[0]?.id ?? null);
      return next;
    });
  };

  const active = articles.find((a) => a.id === activeId) ?? null;

  return (
    <main className="max-w-5xl mx-auto px-4 py-8 md:py-10 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Đọc hiểu</h1>
          <p className="text-sm text-neutral-500 dark:text-neutral-400 mt-0.5">
            Tạo bài đọc từ các từ bạn đang ôn hoặc dán bài đọc riêng; bấm vào từ bất kỳ để tra &amp; lưu.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-neutral-200 dark:border-neutral-800 text-xs font-semibold hover:bg-neutral-100 dark:hover:bg-neutral-800"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Dán bài đọc</span>
          </button>
          <label className="inline-flex items-center gap-1.5 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 px-2.5 py-1.5 text-xs text-neutral-600 dark:text-neutral-300">
            <span>Trình độ:</span>
            <select
              value={genLevel}
              onChange={(e) => {
                const next = e.target.value;
                setGenLevel(next);
                localStorage.setItem('echoline_reading_level', next);
              }}
              aria-label="Chọn trình độ CEFR cho bài đọc"
              className="bg-transparent font-semibold text-neutral-900 dark:text-white focus:outline-none"
            >
              {['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].map((lv) => (
                <option key={lv} value={lv} className="bg-white dark:bg-neutral-900">
                  {lv}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={() => void handleGenerate()}
            disabled={generating}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 disabled:opacity-50"
          >
            {generating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            <span>{generating ? 'Đang tạo bài...' : `Tạo bài ${genLevel} từ từ đang học`}</span>
          </button>
        </div>
      </div>

      {error && <p className="text-sm text-rose-500">{error}</p>}

      {showAdd && (
        <form
          onSubmit={handleCreate}
          className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4 space-y-3"
        >
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Tiêu đề bài đọc..."
              className="flex-1 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 px-3 py-2 text-sm"
            />
            <select
              value={level}
              onChange={(e) => setLevel(e.target.value)}
              className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 px-3 py-2 text-sm"
            >
              {['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].map((lv) => (
                <option key={lv} value={lv}>
                  {lv}
                </option>
              ))}
            </select>
          </div>
          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            rows={5}
            placeholder="Dán đoạn văn tiếng Anh vào đây..."
            className="w-full rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 px-3 py-2 text-sm"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="px-3 py-1.5 rounded-lg text-xs text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={!content.trim()}
              className="px-4 py-1.5 rounded-lg bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 text-xs font-semibold disabled:opacity-40"
            >
              Lưu bài đọc
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <p className="text-sm text-neutral-500 py-8">Đang tải bài đọc...</p>
      ) : articles.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-neutral-300 dark:border-neutral-800 p-12 text-center space-y-2">
          <BookOpenText className="w-8 h-8 mx-auto text-neutral-300 dark:text-neutral-700" />
          <p className="text-sm text-neutral-500">
            Chưa có bài đọc nào. Hãy bấm <strong>Tạo bài từ từ đang học</strong> hoặc dán bài đọc của riêng bạn.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div className="lg:col-span-4 space-y-2">
            {articles.map((a) => (
              <div
                key={a.id}
                onClick={() => setActiveId(a.id)}
                className={`p-3.5 rounded-2xl border cursor-pointer transition-colors flex items-start justify-between gap-2 ${
                  a.id === activeId
                    ? 'border-neutral-900 dark:border-white bg-white dark:bg-neutral-900'
                    : 'border-neutral-200 dark:border-neutral-800 hover:border-neutral-400 dark:hover:border-neutral-600'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-indigo-50 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
                      {a.level}
                    </span>
                    <h2 className="text-sm font-semibold truncate">{a.title}</h2>
                  </div>
                  <p className="text-xs text-neutral-500 line-clamp-1 mt-1">{a.content}</p>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleDelete(a.id);
                  }}
                  aria-label={`Xóa ${a.title}`}
                  className="p-1 rounded-lg text-neutral-400 hover:text-rose-500"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>

          {active && (
            <article className="lg:col-span-8 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-100 dark:border-neutral-800 pb-3">
                <h2 className="text-lg font-bold">{active.title}</h2>
                <span className="px-2 py-0.5 rounded-md text-xs font-bold bg-indigo-50 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
                  {active.level}
                </span>
              </div>

              {active.targetWords.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <span className="text-neutral-500">Từ mục tiêu:</span>
                  {active.targetWords.map((w) => (
                    <span
                      key={w}
                      lang="en"
                      className="px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300 font-medium"
                    >
                      {w}
                    </span>
                  ))}
                </div>
              )}

              <div className="space-y-4 text-base leading-relaxed">
                {active.content.split(/\n+/).map((para, idx) => (
                  <p key={idx}>
                    <ClickableSubtitle
                      text={para}
                      savedWords={savedWords}
                      onSelectWord={(word, sentence) => setLookup({ word, sentence })}
                    />
                  </p>
                ))}
              </div>
            </article>
          )}
        </div>
      )}

      {lookup && (
        <WordPopover
          word={lookup.word}
          sentence={lookup.sentence}
          videoId={null as unknown as number}
          isSaved={savedWords.has(lookup.word.toLowerCase())}
          onClose={() => setLookup(null)}
          onSaved={(w: string) => {
            setSavedWords((prev) => new Set(prev).add(w.toLowerCase()));
            onVocabChanged();
          }}
        />
      )}
    </main>
  );
}
