import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, ChevronLeft, ChevronRight, Layers, Loader2, RefreshCw, Search, Sparkles } from 'lucide-react';
import { api, type DeepLookupEntry, type WordBankItem, type WordBankTierStats } from '../lib/api';
import { placementApi } from '../lib/placementApi';
import { DeepWordCard, normalizeDeepEntry } from './DeepWordCard';

const TIERS = [
  { key: 'core_3000' as const, label: '3.000 từ thông dụng', levels: ['RECOMMENDED', 'ALL', 'A1', 'A2', 'B1', 'B2'] },
  { key: 'advanced_2000' as const, label: '2.000 từ nâng cao', levels: ['RECOMMENDED', 'ALL', 'B2', 'C1'] },
];

const NEXT_CEFR: Record<string, string> = {
  A1: 'A2',
  A2: 'B1',
  B1: 'B2',
  B2: 'C1',
  C1: 'C2',
};

const BANK_STATUS: Array<{ key: 'all' | 'unlearned' | 'learning' | 'mastered'; label: string }> = [
  { key: 'all', label: 'Tất cả' },
  { key: 'unlearned', label: 'Chưa học' },
  { key: 'learning', label: 'Đang học' },
  { key: 'mastered', label: 'Đã thuộc' },
];

const BADGE_CLS: Record<WordBankItem['status'], { label: string; cls: string }> = {
  unlearned: { label: 'Chưa học', cls: 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300' },
  learning: { label: 'Đang học', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300' },
  mastered: { label: 'Đã thuộc', cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300' },
};

interface WordBankPanelProps {
  onVocabChanged: () => void;
}

export function WordBankPanel({ onVocabChanged }: WordBankPanelProps) {
  const [tier, setTier] = useState<'core_3000' | 'advanced_2000'>('core_3000');
  const [level, setLevel] = useState('RECOMMENDED');
  const [userCefr, setUserCefr] = useState<string | null>(null);
  const [status, setStatus] = useState<'all' | 'unlearned' | 'learning' | 'mastered'>('all');
  const [showList, setShowList] = useState(false);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<WordBankItem[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [stats, setStats] = useState<Record<string, WordBankTierStats>>({});
  const [daily, setDaily] = useState<{ limit: number; used: number; remaining: number }>({
    limit: 15,
    used: 0,
    remaining: 15,
  });

  // Study session / detail state
  const [sessionWords, setSessionWords] = useState<WordBankItem[]>([]);
  const [sessionIdx, setSessionIdx] = useState(0);
  const [inSession, setInSession] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [savingCard, setSavingCard] = useState(false);
  const [startingSession, setStartingSession] = useState(false);
  const detailCacheRef = useRef<Record<string, DeepLookupEntry>>({});
  const autoSavedRef = useRef<Set<string>>(new Set());
  const [currentEntry, setCurrentEntry] = useState<DeepLookupEntry | null>(null);

  const loadStats = useCallback(() => {
    api
      .getWordBankStats()
      .then((res) => {
        setStats(res.tiers);
        if (res.daily) setDaily(res.daily);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadStats();
    placementApi
      .getStatus()
      .then((s) => {
        if (s.anchor_cefr) setUserCefr(s.anchor_cefr);
      })
      .catch(() => {});
  }, [loadStats]);

  useEffect(() => {
    const q = search.trim();
    if (!q && !showList) {
      setItems([]);
      setTotal(0);
      setHasMore(false);
      setLoading(false);
      return;
    }
    setPage(1);
    setLoading(true);
    api
      .getWordBank({ tier, level, status, search: q, page: 1, limit: 25 })
      .then((res) => {
        setItems(res.items);
        setTotal(res.total);
        setHasMore(res.hasMore);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [tier, level, status, search, showList]);

  const loadMore = () => {
    if (loadingMore || !hasMore) return;
    const nextPage = page + 1;
    setLoadingMore(true);
    api
      .getWordBank({ tier, level, status, search, page: nextPage, limit: 25 })
      .then((res) => {
        setItems((prev) => [...prev, ...res.items]);
        setPage(nextPage);
        setTotal(res.total);
        setHasMore(res.hasMore);
      })
      .catch(() => {})
      .finally(() => setLoadingMore(false));
  };

  const activeWordItem = sessionWords[sessionIdx] ?? null;

  const fetchWordDetail = useCallback(async (word: string, silent = false) => {
    const key = word.toLowerCase();
    const cached = detailCacheRef.current[key];
    if (cached) {
      if (!silent) {
        setCurrentEntry(cached);
        setDetailError('');
        setDetailLoading(false);
      }
      return cached;
    }
    if (!silent) {
      setDetailLoading(true);
      setDetailError('');
      setCurrentEntry(null);
    }
    try {
      const res = await api.getWordBankDetail(word);
      const norm = normalizeDeepEntry(res.result);
      detailCacheRef.current[key] = norm;
      if (!silent) {
        setCurrentEntry(norm);
        setDetailLoading(false);
      }
      return norm;
    } catch (err) {
      if (!silent) {
        setDetailError(err instanceof Error ? err.message : 'Không tải được chi tiết từ.');
        setDetailLoading(false);
      }
      return null;
    }
  }, []);

  const saveWordStatus = useCallback(
    async (word: string, nextStatus: 'learning' | 'mastered') => {
      await api.addVocabFromBank(word, nextStatus, nextStatus === 'mastered');
      const wLower = word.toLowerCase();
      setSessionWords((prev) => prev.map((x) => (x.word.toLowerCase() === wLower ? { ...x, status: nextStatus } : x)));
      setItems((prev) => prev.map((x) => (x.word.toLowerCase() === wLower ? { ...x, status: nextStatus } : x)));
      if (status === 'unlearned' && nextStatus === 'mastered') {
        setTotal((t) => Math.max(0, t - 1));
      }
      loadStats();
      onVocabChanged();
    },
    [loadStats, onVocabChanged, status]
  );

  useEffect(() => {
    if (!activeWordItem) return;
    let cancelled = false;
    void fetchWordDetail(activeWordItem.word, false).then((loaded) => {
      if (cancelled || !loaded) return;
      const key = activeWordItem.word.toLowerCase();
      if (inSession && activeWordItem.status === 'unlearned' && !autoSavedRef.current.has(key)) {
        autoSavedRef.current.add(key);
        void saveWordStatus(activeWordItem.word, 'learning').catch(() => {});
      }
      const next = sessionWords[sessionIdx + 1];
      if (next && !detailCacheRef.current[next.word.toLowerCase()]) {
        void fetchWordDetail(next.word, true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeWordItem, inSession, sessionIdx, sessionWords, fetchWordDetail, saveWordStatus]);

  const handleLimitChange = async (nextLimit: number) => {
    setDaily((prev) => ({
      limit: nextLimit,
      used: prev.used,
      remaining: Math.max(0, nextLimit - prev.used),
    }));
    await api.setWordBankDailyLimit(nextLimit).catch(() => {});
    loadStats();
  };

  const handleStart15 = async () => {
    if (startingSession || daily.remaining <= 0) return;
    setStartingSession(true);
    try {
      const res = await api.getWordBank({
        tier,
        level,
        status: 'unlearned',
        search,
        page: 1,
        limit: daily.remaining,
      });
      if (res.items.length > 0) {
        autoSavedRef.current.clear();
        setInSession(true);
        setSessionWords(res.items);
        setSessionIdx(0);
      }
    } finally {
      setStartingSession(false);
    }
  };

  const handleAddCurrent = async () => {
    if (!activeWordItem || savingCard || activeWordItem.status !== 'unlearned') return;
    setSavingCard(true);
    try {
      await saveWordStatus(activeWordItem.word, 'learning');
    } finally {
      setSavingCard(false);
    }
  };

  const handleMarkMastered = async () => {
    if (!activeWordItem || savingCard || activeWordItem.status === 'mastered') return;
    setSavingCard(true);
    try {
      await saveWordStatus(activeWordItem.word, 'mastered');
      if (inSession && sessionIdx < sessionWords.length - 1) {
        setSessionIdx((i) => i + 1);
      }
    } finally {
      setSavingCard(false);
    }
  };

  const activeTierCfg = TIERS.find((t) => t.key === tier) ?? TIERS[0];

  if (activeWordItem) {
    const isSaved = activeWordItem.status !== 'unlearned';
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => {
              setSessionWords([]);
              setCurrentEntry(null);
              setDetailError('');
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-neutral-200 dark:border-neutral-800 text-xs font-medium hover:bg-neutral-100 dark:hover:bg-neutral-800"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Quay lại kho từ</span>
          </button>

          {sessionWords.length > 1 && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={sessionIdx === 0}
                onClick={() => setSessionIdx((i) => Math.max(0, i - 1))}
                className="p-2 rounded-xl border border-neutral-200 dark:border-neutral-800 disabled:opacity-30 hover:bg-neutral-100 dark:hover:bg-neutral-800"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="text-xs font-semibold tabular-nums px-2">
                Từ {sessionIdx + 1} / {sessionWords.length}
              </span>
              <button
                type="button"
                disabled={sessionIdx >= sessionWords.length - 1}
                onClick={() => setSessionIdx((i) => Math.min(sessionWords.length - 1, i + 1))}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 text-xs font-medium disabled:opacity-30"
              >
                <span>Tiếp theo</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        {detailLoading && (
          <div className="rounded-3xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-6 space-y-4 animate-pulse">
            <div className="flex items-center gap-3">
              <div className="h-8 w-44 rounded-lg bg-neutral-200 dark:bg-neutral-800" />
              <span className="text-xs text-neutral-400">Đang soạn thẻ từ &ldquo;{activeWordItem.word}&rdquo;...</span>
            </div>
            <div className="h-4 w-72 rounded bg-neutral-200 dark:bg-neutral-800" />
            <div className="grid sm:grid-cols-3 gap-3 pt-2">
              <div className="h-24 rounded-2xl bg-neutral-100 dark:bg-neutral-800/70" />
              <div className="h-24 rounded-2xl bg-neutral-100 dark:bg-neutral-800/70" />
              <div className="h-24 rounded-2xl bg-neutral-100 dark:bg-neutral-800/70" />
            </div>
          </div>
        )}

        {!detailLoading && detailError && (
          <div className="rounded-2xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 p-5 flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-rose-700 dark:text-rose-300">{detailError}</p>
            <button
              type="button"
              onClick={() => void fetchWordDetail(activeWordItem.word, false)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-rose-600 text-white text-xs font-semibold hover:bg-rose-700"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Thử lại</span>
            </button>
          </div>
        )}

        {!detailLoading && !detailError && currentEntry && (
          <DeepWordCard
            entry={currentEntry}
            isSaved={isSaved}
            isMastered={activeWordItem.status === 'mastered'}
            savingCard={savingCard}
            onAddToVocab={handleAddCurrent}
            onMarkMastered={handleMarkMastered}
          />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Tier cards with progress */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {TIERS.map((t) => {
          const st = stats[t.key];
          const tTotal = st?.total ?? 0;
          const tDone = (st?.learning ?? 0) + (st?.mastered ?? 0);
          const pct = tTotal > 0 ? Math.round((tDone / tTotal) * 100) : 0;
          const active = tier === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => {
                setTier(t.key);
                setLevel('RECOMMENDED');
              }}
              className={`text-left rounded-2xl border p-4 space-y-2 transition-colors ${
                active
                  ? 'border-neutral-900 dark:border-white bg-white dark:bg-neutral-900 shadow-sm'
                  : 'border-neutral-200 dark:border-neutral-800 bg-neutral-50/60 dark:bg-neutral-950/40 hover:border-neutral-400 dark:hover:border-neutral-600'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-sm flex items-center gap-1.5">
                  <Layers className="w-4 h-4 text-indigo-500" />
                  {t.label}
                </span>
                <span className="text-xs font-mono text-neutral-500 dark:text-neutral-400 tabular-nums">
                  {tDone} / {tTotal} từ
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-neutral-100 dark:bg-neutral-800 overflow-hidden">
                <div className="h-full bg-indigo-500 rounded-full transition-all" style={{ width: `${pct}%` }} />
              </div>
            </button>
          );
        })}
      </div>

      {/* Filters + Learn 15 CTA */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {activeTierCfg.levels.map((lv) => (
            <button
              key={lv}
              type="button"
              onClick={() => setLevel(lv)}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors ${
                level === lv
                  ? 'bg-indigo-600 text-white'
                  : 'bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-neutral-600 dark:text-neutral-300'
              }`}
            >
              {lv === 'RECOMMENDED'
                ? userCefr
                  ? `Đề xuất · ${userCefr}${NEXT_CEFR[userCefr] ? ` → ${NEXT_CEFR[userCefr]}` : ''}`
                  : 'Đề xuất (CEFR)'
                : lv === 'ALL'
                  ? 'Mọi cấp'
                  : lv}
            </button>
          ))}
          <span className="w-px h-4 bg-neutral-200 dark:bg-neutral-800 mx-1" />
          {BANK_STATUS.map((s) => (
            <button
              key={s.key}
              type="button"
              onClick={() => {
                if (showList && status === s.key) {
                  setShowList(false);
                } else {
                  setStatus(s.key);
                  setShowList(true);
                }
              }}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                showList && status === s.key
                  ? 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-900'
                  : 'bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-neutral-600 dark:text-neutral-400'
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[10rem] basis-full sm:basis-44">
            <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Tìm từ..."
              className="w-full pl-8 pr-3 py-1.5 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>
          <label className="inline-flex items-center gap-1.5 text-xs text-neutral-500 dark:text-neutral-400 bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-xl px-2.5 py-1.5 shrink-0">
            <span>Mục tiêu:</span>
            <select
              value={daily.limit}
              onChange={(e) => void handleLimitChange(Number(e.target.value))}
              aria-label="Số từ mỗi ngày"
              className="bg-transparent font-semibold text-neutral-900 dark:text-white focus:outline-none"
            >
              {[5, 10, 15, 20, 30, 50].map((n) => (
                <option key={n} value={n} className="bg-white dark:bg-neutral-900">
                  {n} từ/ngày
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={handleStart15}
            disabled={startingSession || daily.remaining <= 0}
            title={daily.remaining <= 0 ? 'Đã đủ mục tiêu hôm nay — sang ngày mai sẽ tự reset' : undefined}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 disabled:opacity-50 shrink-0"
          >
            {startingSession ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            <span>
              {daily.remaining <= 0
                ? `Đã xong hôm nay (${daily.used}/${daily.limit})`
                : daily.used > 0
                  ? `Học tiếp ${daily.remaining} từ mới`
                  : `Học ${daily.limit} từ mới`}
            </span>
          </button>
        </div>
      </div>

      {/* Word grid (shown when searching or after clicking a status filter) */}
      {!search.trim() && !showList ? (
        <div className="rounded-2xl border border-dashed border-neutral-300 dark:border-neutral-800 p-10 text-center text-sm text-neutral-500 dark:text-neutral-400">
          Nhập từ vào ô tìm kiếm, chọn trạng thái (<span className="font-medium">Tất cả / Chưa học / Đang học / Đã thuộc</span>) để xem danh sách, hoặc bấm{' '}
          <span className="font-semibold text-neutral-700 dark:text-neutral-300">Học từ mới</span> ở trên.
        </div>
      ) : loading ? (
        <p className="text-sm text-neutral-500 dark:text-neutral-400 py-8">Đang tải danh sách từ...</p>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-neutral-300 dark:border-neutral-800 p-10 text-center text-sm text-neutral-500 dark:text-neutral-400">
          Không tìm thấy từ nào phù hợp bộ lọc.
        </div>
      ) : (
        <>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">Hiển thị {items.length} / {total} từ</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {items.map((w) => {
              const b = BADGE_CLS[w.status] ?? BADGE_CLS.unlearned;
              return (
                <button
                  key={w.id}
                  type="button"
                  onClick={() => {
                    setInSession(false);
                    setSessionWords([w]);
                    setSessionIdx(0);
                  }}
                  className="text-left rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-3.5 hover:border-indigo-400 dark:hover:border-indigo-600 transition-colors flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span lang="en" className="font-semibold text-sm truncate">
                        {w.word}
                      </span>
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-indigo-50 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
                        {w.level}
                      </span>
                    </div>
                    {w.pos && <p className="text-[11px] text-neutral-400 truncate mt-0.5">{w.pos}</p>}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {w.status === 'unlearned' && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void saveWordStatus(w.word, 'mastered').catch(() => {});
                        }}
                        title="Đánh dấu đã biết (không trừ hạn mức hôm nay)"
                        className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[11px] font-medium border border-emerald-200 dark:border-emerald-900 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/60"
                      >
                        <Check className="w-3 h-3" />
                        <span>Đã biết</span>
                      </button>
                    )}
                    <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium shrink-0 ${b.cls}`}>
                      {b.label}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {hasMore && (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                onClick={loadMore}
                disabled={loadingMore}
                className="px-5 py-2 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-xs font-semibold hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-50"
              >
                {loadingMore ? 'Đang tải...' : 'Tải thêm 25 từ'}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
