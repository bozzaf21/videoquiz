import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { BookOpen, Clock, Loader2, Search, Trash2, Volume2 } from 'lucide-react';
import { api, type VocabItem } from '../lib/api';
import { speakWord } from '../lib/audio';
import { WordBankPanel } from '../components/WordBankPanel';

function formatNextReview(item: VocabItem): string {
  if (item.status === 'mastered') return 'Đã thuộc';
  if (!item.next_review) return 'Chưa lên lịch ôn';
  const target = new Date(item.next_review);
  if (Number.isNaN(target.getTime())) return 'Chưa lên lịch ôn';
  const diffMs = target.getTime() - Date.now();
  if (diffMs <= 0) return 'Đến hạn ôn ngay';
  const hours = Math.ceil(diffMs / (1000 * 60 * 60));
  const dateStr = target.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' });
  if (hours < 24) return `Ôn lại sau ${hours} giờ (${dateStr})`;
  const days = Math.round(diffMs / (1000 * 60 * 60 * 24));
  return `Ôn lại sau ${days} ngày (${dateStr})`;
}

const STATUS_LABELS: Record<VocabItem['status'], { label: string; cls: string; next: VocabItem['status'] }> = {
  new: {
    label: 'Mới',
    cls: 'bg-neutral-100 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300',
    next: 'learning',
  },
  learning: {
    label: 'Đang học',
    cls: 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300',
    next: 'mastered',
  },
  mastered: {
    label: 'Đã thuộc',
    cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300',
    next: 'new',
  },
};

const PAGE_SIZE = 40;

interface VocabProps {
  onVocabChanged: () => void;
}

export function Vocab({ onVocabChanged }: VocabProps) {
  const [tab, setTab] = useState<'personal' | 'bank'>('personal');
  const [bankVisited, setBankVisited] = useState(false);
  const [items, setItems] = useState<VocabItem[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'all' | VocabItem['status']>('all');
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [fillingId, setFillingId] = useState<number | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedQuery(query.trim()), 250);
    return () => window.clearTimeout(id);
  }, [query]);

  useEffect(() => {
    if (tab !== 'personal') return;
    let cancelled = false;
    setLoading(true);
    api
      .getVocab(statusFilter, debouncedQuery, { limit: PAGE_SIZE, offset: 0 })
      .then((res) => {
        if (cancelled) return;
        setItems(res.items);
        setTotal(res.total ?? res.items.length);
        setHasMore(Boolean(res.hasMore));
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tab, statusFilter, debouncedQuery]);

  const loadMore = useCallback(() => {
    if (loading || loadingMore || !hasMore) return;
    setLoadingMore(true);
    api
      .getVocab(statusFilter, debouncedQuery, { limit: PAGE_SIZE, offset: items.length })
      .then((res) => {
        setItems((prev) => {
          const seen = new Set(prev.map((x) => x.id));
          return [...prev, ...res.items.filter((x) => !seen.has(x.id))];
        });
        setTotal(res.total ?? items.length + res.items.length);
        setHasMore(Boolean(res.hasMore));
      })
      .catch(() => {})
      .finally(() => setLoadingMore(false));
  }, [debouncedQuery, hasMore, items.length, loading, loadingMore, statusFilter]);

  useEffect(() => {
    if (tab !== 'personal' || !hasMore) return;
    const el = sentinelRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) loadMore();
      },
      { rootMargin: '200px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, loadMore, tab]);

  const speak = (item: VocabItem) => {
    speakWord(item.word, item.audio_url);
  };

  const cycleStatus = async (item: VocabItem) => {
    const next = STATUS_LABELS[item.status].next;
    setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, status: next } : x)));
    await api.updateVocabStatus(item.id, next);
    onVocabChanged();
  };

  const handleDelete = async (id: number) => {
    setItems((prev) => prev.filter((x) => x.id !== id));
    setTotal((prev) => Math.max(0, prev - 1));
    await api.deleteVocab(id);
    onVocabChanged();
  };

  const handleFillMeaning = async (item: VocabItem) => {
    if (fillingId !== null) return;
    setFillingId(item.id);
    try {
      const data = await api.lookupWord(item.word);
      const saved = await api.saveVocab({
        word: item.word,
        phonetic: data.phonetic || '',
        part_of_speech: data.partOfSpeech || '',
        meaning: data.definitions[0]?.definition || '',
        vi_meaning: data.viMeaning || '',
        audio_url: data.audioUrl || '',
        example_sentence: data.definitions[0]?.example || '',
      });
      setItems((prev) => prev.map((x) => (x.id === item.id ? saved.item : x)));
    } catch {
      // ignore lookup errors
    } finally {
      setFillingId(null);
    }
  };

  return (
    <main className="max-w-4xl mx-auto px-4 py-8 md:py-10 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Sổ từ vựng</h1>
          <p className="text-sm text-neutral-500 dark:text-neutral-400 mt-0.5">
            {tab === 'personal'
              ? 'Các từ bạn đã lưu để ôn tập Spaced Repetition.'
              : 'Kho 5.000 từ Oxford 3000 & 5000 phân theo cấp độ CEFR.'}
          </p>
        </div>

        <div className="relative inline-grid grid-cols-2 p-1 rounded-full border border-neutral-200/80 dark:border-neutral-800/80 bg-neutral-100/90 dark:bg-neutral-900/90 shadow-sm self-start">
          <span
            aria-hidden="true"
            className="spring-pill absolute top-1 bottom-1 left-1 w-[calc(50%-4px)] rounded-full bg-white dark:bg-neutral-800 shadow-sm ring-1 ring-black/5 dark:ring-white/10 pointer-events-none"
            style={{
              transform: tab === 'personal' ? 'translate3d(0, 0, 0)' : 'translate3d(100%, 0, 0)',
            }}
          />
          <button
            type="button"
            onClick={() => setTab('personal')}
            className={`relative z-10 px-4 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-colors duration-200 ${
              tab === 'personal'
                ? 'text-neutral-950 dark:text-white'
                : 'text-neutral-500 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-200'
            }`}
          >
            Từ video &amp; đã lưu
          </button>
          <button
            type="button"
            onClick={() => {
              setBankVisited(true);
              setTab('bank');
            }}
            className={`relative z-10 px-4 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-colors duration-200 ${
              tab === 'bank'
                ? 'text-neutral-950 dark:text-white'
                : 'text-neutral-500 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-200'
            }`}
          >
            Kho từ vựng
          </button>
        </div>
      </div>

      {bankVisited && (
        <div className={tab === 'bank' ? undefined : 'hidden'}>
          <WordBankPanel onVocabChanged={onVocabChanged} />
        </div>
      )}
      <div className={tab === 'personal' ? 'space-y-6' : 'hidden'}>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex flex-wrap gap-1.5">
              {(['all', 'new', 'learning', 'mastered'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-medium transition-colors ${
                    statusFilter === st
                      ? 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-900'
                      : 'bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800'
                  }`}
                >
                  {st === 'all' ? 'Tất cả' : STATUS_LABELS[st].label}
                </button>
              ))}
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Tìm từ hoặc nghĩa..."
                className="w-full pl-9 pr-3 py-2 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-sm focus:outline-none focus:ring-2 focus:ring-neutral-900 dark:focus:ring-white"
              />
            </div>
          </div>

      {loading && items.length === 0 ? (
        <p className="text-sm text-neutral-500 dark:text-neutral-400 py-8">Đang tải sổ từ...</p>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-neutral-300 dark:border-neutral-800 p-12 text-center space-y-2">
          <BookOpen className="w-8 h-8 mx-auto text-neutral-300 dark:text-neutral-700" />
          <p className="text-sm text-neutral-500 dark:text-neutral-400">
            Chưa có từ nào. Mở một video và bấm vào từ bất kỳ trên phụ đề để lưu.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
        <div className={`grid grid-cols-1 md:grid-cols-2 gap-4 items-start transition-opacity ${loading ? 'opacity-60' : ''}`}>
          {items.map((item) => {
            const st = STATUS_LABELS[item.status];
            return (
              <div
                key={item.id}
                className="rounded-2xl border border-neutral-200/80 dark:border-neutral-800/80 bg-white dark:bg-neutral-900 p-4 flex flex-col justify-between gap-3 hover:border-neutral-300 dark:hover:border-neutral-700 hover:shadow-md hover:shadow-black/5 dark:hover:shadow-black/30 transition-all duration-150"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 className="text-base font-semibold">{item.word}</h2>
                      {item.phonetic && (
                        <span className="text-xs font-mono text-neutral-400">{item.phonetic}</span>
                      )}
                      <button
                        type="button"
                        onClick={() => speak(item)}
                        aria-label={`Nghe phát âm ${item.word}`}
                        className="p-1 rounded-lg text-neutral-500 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                      >
                        <Volume2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => cycleStatus(item)}
                        title="Bấm để đổi trạng thái học"
                        className={`text-[11px] font-medium px-2.5 py-1 rounded-full transition-colors ${st.cls}`}
                      >
                        {st.label}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(item.id)}
                        aria-label={`Xóa ${item.word}`}
                        className="p-1.5 rounded-lg text-neutral-400 hover:text-rose-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {item.vi_meaning && (
                    <p className="text-sm font-medium text-indigo-600 dark:text-indigo-400">
                      {item.vi_meaning}
                    </p>
                  )}
                  {item.meaning && (
                    <p className="text-xs text-neutral-600 dark:text-neutral-400 leading-relaxed text-pretty">
                      {item.meaning}
                    </p>
                  )}
                  {!item.vi_meaning && !item.meaning && (
                    <button
                      type="button"
                      onClick={() => void handleFillMeaning(item)}
                      disabled={fillingId === item.id}
                      className="inline-flex items-center gap-1.5 text-xs text-neutral-500 dark:text-neutral-400 hover:text-indigo-500 dark:hover:text-indigo-400 disabled:opacity-60 transition-colors"
                    >
                      {fillingId === item.id && <Loader2 className="w-3 h-3 animate-spin" />}
                      <span>{fillingId === item.id ? 'Đang lấy nghĩa...' : 'Chưa có nghĩa · Tải nghĩa'}</span>
                    </button>
                  )}
                </div>

                <div className="pt-2 border-t border-neutral-100 dark:border-neutral-800 text-xs text-neutral-500 dark:text-neutral-400 space-y-1.5">
                  {item.example_sentence && (
                    <p className="italic line-clamp-2 text-pretty">“{item.example_sentence}”</p>
                  )}
                  <div className="flex items-center gap-1.5 text-[11px] text-neutral-400">
                    <Clock className="w-3 h-3 shrink-0" />
                    <span>{formatNextReview(item)}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <Link
                      to={`/lookup?term=${encodeURIComponent(item.word)}`}
                      className="inline-block text-indigo-600 dark:text-indigo-400 hover:underline font-medium"
                    >
                      Xem chi tiết →
                    </Link>
                    {item.source !== 'word_bank' && item.video_id && item.example_sentence && (
                      <Link
                        to={`/watch/${item.video_id}?sentence=${encodeURIComponent(item.example_sentence)}&word=${encodeURIComponent(item.word)}`}
                        className="inline-block text-neutral-700 dark:text-neutral-300 hover:underline font-medium"
                      >
                        Xem lại trong video →
                      </Link>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {hasMore && (
          <div ref={sentinelRef} className="flex justify-center pt-2">
            <button
              type="button"
              onClick={loadMore}
              disabled={loadingMore}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-xs font-semibold hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-60 transition-colors"
            >
              {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>
                {loadingMore
                  ? 'Đang tải thêm...'
                  : `Xem thêm (còn ${Math.max(0, total - items.length)} từ)`}
              </span>
            </button>
          </div>
        )}
        </div>
      )}
      </div>
    </main>
  );
}
