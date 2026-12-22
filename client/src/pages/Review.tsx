import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  BookOpen,
  CheckCircle2,
  Eye,
  Film,
  Keyboard,
  Lightbulb,
  RotateCcw,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react';
import { api, type DeepLookupEntry, type SrsRating, type VocabItem } from '../lib/api';
import { evaluateDictationRating, type DictationGrade } from '../lib/grading';
import { speakWord } from '../lib/audio';
import { YouTubePlayer, type YouTubePlayerHandle } from '../components/YouTubePlayer';
import { DeepWordCard, normalizeDeepEntry } from '../components/DeepWordCard';
import { MicroProbeCard } from '../components/MicroProbeCard';

interface ReviewProps {
  onVocabChanged: () => void;
}

function previewDays(item: VocabItem, rating: SrsRating): string {
  const ease = item.ease_factor && item.ease_factor > 0 ? item.ease_factor : 2.5;
  const prev = item.interval_days && item.interval_days > 0 ? item.interval_days : 0;
  if (rating === 'again') {
    return prev <= 0 ? 'Sau 10 phút' : 'Sau 1 ngày';
  }
  const hardDays = Math.max(1, Math.round((prev > 0 ? prev : 1) * 1.2 * 10) / 10);
  if (rating === 'hard') return `Sau ${hardDays} ngày`;
  const goodDays = prev <= 0 ? 3 : Math.max(hardDays + 1, Math.round(prev * ease * 10) / 10);
  if (rating === 'good') return `Sau ${goodDays} ngày`;
  const easyDays = prev <= 0 ? 5 : Math.max(goodDays + 1, Math.round(prev * ease * 1.3 * 10) / 10);
  return `Sau ${easyDays} ngày`;
}

function maskWordInSentence(sentence: string, word: string): string {
  if (!sentence) return '';
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`\\b${escaped}[a-z']*\\b`, 'gi');
  return sentence.replace(re, '[ ... ]');
}

export function Review({ onVocabChanged }: ReviewProps) {
  const [items, setItems] = useState<VocabItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [detailEntry, setDetailEntry] = useState<DeepLookupEntry | null>(null);
  const detailCacheRef = useRef<Record<string, DeepLookupEntry>>({});
  const [idx, setIdx] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [dictInput, setDictInput] = useState('');
  const [dictChecked, setDictChecked] = useState<'correct' | 'wrong' | null>(null);
  const [replays, setReplays] = useState(0);
  const [hintsUsed, setHintsUsed] = useState(0);
  const [grade, setGrade] = useState<DictationGrade | null>(null);
  const [responseMs, setResponseMs] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [results, setResults] = useState<Array<{ word: string; rating: SrsRating }>>([]);
  const [showVideo, setShowVideo] = useState(false);
  const [sentenceTrans, setSentenceTrans] = useState('');

  const playerRef = useRef<YouTubePlayerHandle>(null);
  const dictInputRef = useRef<HTMLInputElement>(null);
  const firstKeyAtRef = useRef<number | null>(null);

  const loadSession = useCallback(() => {
    setLoading(true);
    setIdx(0);
    setFlipped(false);
    setDictInput('');
    setDictChecked(null);
    setResults([]);
    setShowVideo(false);

    api
      .getReviewQueue()
      .then((res) => setItems(res.items))
      .catch(() => setItems([]))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    loadSession();
  }, [loadSession]);

  const current = items[idx] ?? null;
  const isDone = !loading && items.length > 0 && idx >= items.length;
  const hasVideoContext = Boolean(
    current?.youtube_id &&
      typeof current.timestamp_start === 'number' &&
      typeof current.timestamp_end === 'number'
  );

  const speak = useCallback((item: VocabItem) => {
    speakWord(item.word, item.audio_url);
  }, []);

  const playContextClip = useCallback((item: VocabItem) => {
    if (
      item.youtube_id &&
      typeof item.timestamp_start === 'number' &&
      typeof item.timestamp_end === 'number'
    ) {
      setShowVideo(true);
      setTimeout(() => {
        playerRef.current?.playSegment(item.timestamp_start!, item.timestamp_end!);
      }, 60);
    } else {
      speak(item);
    }
  }, [speak]);

  useEffect(() => {
    if (!current || isDone) return;
    setFlipped(false);
    setDictInput('');
    setDictChecked(null);
    setReplays(0);
    setHintsUsed(0);
    setGrade(null);
    setResponseMs(0);
    firstKeyAtRef.current = null;
    setShowVideo(false);
    setSentenceTrans('');
    setTimeout(() => dictInputRef.current?.focus(), 50);
  }, [idx, current?.id, isDone]);

  useEffect(() => {
    const sentence = current?.example_sentence?.trim();
    if (!flipped || !sentence) return;
    let cancelled = false;
    api
      .translateSentence(sentence, 'gemini')
      .then((res) => {
        if (!cancelled && res.translation) setSentenceTrans(res.translation);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [flipped, current?.example_sentence]);

  const handleRate = useCallback(
    async (rating: SrsRating) => {
      if (!current || submitting) return;
      setSubmitting(true);
      try {
        await api.submitReview(current.id, rating);
        setResults((prev) => [...prev, { word: current.word, rating }]);
        onVocabChanged();
        setIdx((i) => i + 1);
      } finally {
        setSubmitting(false);
      }
    },
    [current, submitting, onVocabChanged]
  );

  const handleCheckDictation = (revealed = false) => {
    if (!current) return;
    const elapsed = firstKeyAtRef.current ? Date.now() - firstKeyAtRef.current : 0;
    const evalRes = evaluateDictationRating(current.word, revealed ? '' : dictInput, {
      replays,
      hintsUsed,
      revealed,
      responseTimeMs: elapsed,
    });
    setGrade(evalRes);
    setResponseMs(elapsed);
    setDictChecked(!revealed && evalRes.accuracy === 1 ? 'correct' : 'wrong');
    setFlipped(true);
    playContextClip(current);
  };

  const handleHint = () => {
    if (!current || flipped) return;
    const nextUsed = hintsUsed + 1;
    setHintsUsed(nextUsed);
    setDictInput(current.word.slice(0, Math.min(current.word.length, nextUsed)));
    if (!firstKeyAtRef.current) firstKeyAtRef.current = Date.now();
    dictInputRef.current?.focus();
  };

  const handleRetryTypo = () => {
    setFlipped(false);
    setDictChecked(null);
    setGrade(null);
    setDictInput('');
    firstKeyAtRef.current = null;
    setTimeout(() => dictInputRef.current?.focus(), 40);
  };

  const openDetailModal = useCallback(async (word: string) => {
    setDetailOpen(true);
    const key = word.trim().toLowerCase();
    const cached = detailCacheRef.current[key];
    if (cached) {
      setDetailEntry(cached);
      setDetailError('');
      setDetailLoading(false);
      return;
    }
    setDetailLoading(true);
    setDetailError('');
    setDetailEntry(null);
    try {
      const res = await api.getWordBankDetail(key);
      const norm = normalizeDeepEntry(res.result);
      detailCacheRef.current[key] = norm;
      setDetailEntry(norm);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : 'Không tải được chi tiết từ.');
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (detailOpen) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setDetailOpen(false);
        }
        return;
      }
      if (!current || isDone) return;
      const target = e.target as HTMLElement | null;
      const isTyping = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA';

      if (e.code === 'Space' && !isTyping) {
        e.preventDefault();
        if (!flipped) {
          setReplays((r) => r + 1);
          speak(current);
        } else if (hasVideoContext) {
          playContextClip(current);
        } else {
          speak(current);
        }
        return;
      }

      if (!isTyping && flipped) {
        if (e.key === '1') {
          e.preventDefault();
          void handleRate('again');
        } else if (e.key === '2') {
          e.preventDefault();
          void handleRate('hard');
        } else if (e.key === '3') {
          e.preventDefault();
          void handleRate('good');
        } else if (e.key === '4') {
          e.preventDefault();
          void handleRate('easy');
        } else if (e.key === 'Enter' && grade) {
          e.preventDefault();
          void handleRate(grade.rating);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [detailOpen, current, isDone, flipped, hasVideoContext, grade, handleRate, playContextClip, speak]);

  if (loading) {
    return (
      <main className="max-w-2xl mx-auto px-4 py-16 text-center text-sm text-neutral-500 dark:text-neutral-400">
        Đang chuẩn bị phiên ôn tập...
      </main>
    );
  }

  if (items.length === 0) {
    return (
      <main className="max-w-xl mx-auto px-4 py-16 text-center space-y-4">
        <div className="w-12 h-12 rounded-2xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center mx-auto">
          <Sparkles className="w-6 h-6" />
        </div>
        <h1 className="text-xl font-bold tracking-tight">Hôm nay chưa có từ nào cần ôn</h1>
        <p className="text-sm text-neutral-500 dark:text-neutral-400">
          Hãy xem video và bấm lưu thêm từ vựng mới trên phụ đề, hoặc quay lại sau khi đến lịch ôn tập.
        </p>
        <div className="pt-2 flex justify-center gap-2">
          <Link
            to="/"
            className="px-4 py-2 rounded-xl bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 text-sm font-medium"
          >
            Về thư viện video
          </Link>
          <Link
            to="/vocab"
            className="px-4 py-2 rounded-xl border border-neutral-200 dark:border-neutral-800 text-sm font-medium"
          >
            Xem sổ từ
          </Link>
        </div>
      </main>
    );
  }

  if (isDone) {
    const goodCount = results.filter((r) => r.rating === 'good' || r.rating === 'easy').length;
    const againCount = results.filter((r) => r.rating === 'again').length;

    return (
      <main className="max-w-xl mx-auto px-4 py-14 text-center space-y-6">
        <div className="w-14 h-14 rounded-2xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto">
          <CheckCircle2 className="w-7 h-7" />
        </div>
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight">Hoàn thành phiên ôn tập!</h1>
          <p className="text-sm text-neutral-500 dark:text-neutral-400">
            Bạn vừa ôn xong {results.length} từ theo lịch Spaced Repetition.
          </p>
        </div>

        <div className="grid grid-cols-3 gap-3 text-center">
          <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4">
            <div className="text-2xl font-bold tabular-nums">{results.length}</div>
            <div className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">Tổng thẻ</div>
          </div>
          <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4">
            <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
              {goodCount}
            </div>
            <div className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">Nhớ tốt</div>
          </div>
          <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4">
            <div className="text-2xl font-bold text-rose-500 tabular-nums">{againCount}</div>
            <div className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">Cần ôn lại</div>
          </div>
        </div>

        <div className="flex justify-center gap-2">
          <button
            type="button"
            onClick={loadSession}
            className="px-4 py-2.5 rounded-xl bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 text-sm font-medium flex items-center gap-1.5"
          >
            <RotateCcw className="w-4 h-4" />
            <span>Ôn thêm lượt mới</span>
          </button>
          <Link
            to="/vocab"
            className="px-4 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-800 text-sm font-medium"
          >
            Về sổ từ vựng
          </Link>
        </div>

        <MicroProbeCard />
      </main>
    );
  }

  const boxLevel = current.box ?? 1;
  const clozeSentence = maskWordInSentence(current.example_sentence, current.word);

  return (
    <main className="max-w-2xl mx-auto px-4 py-8 space-y-6">
      {/* Segmented progress bar */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-xs text-neutral-500 dark:text-neutral-400">
          <span className="font-medium">
            Thẻ {idx + 1} / {items.length} •{' '}
            <span className="text-indigo-600 dark:text-indigo-400">Nghe & Gõ từ</span>
          </span>
          <span className="font-mono flex items-center gap-1.5">
            {current.cefr_level && (
              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-indigo-50 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
                {current.cefr_level}
              </span>
            )}
            <span>Hộp {boxLevel}/5</span>
          </span>
        </div>
        <div className="flex gap-1">
          {items.map((it, i) => (
            <div
              key={it.id}
              className={`h-1.5 flex-1 rounded-full transition-colors ${
                i < idx
                  ? 'bg-emerald-500'
                  : i === idx
                  ? 'bg-indigo-600 dark:bg-indigo-400'
                  : 'bg-neutral-200 dark:bg-neutral-800'
              }`}
            />
          ))}
        </div>
      </div>

      {/* Main Card */}
      <div className="rounded-3xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-6 md:p-8 shadow-sm space-y-6">
        {/* Front */}
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => {
                if (!flipped) setReplays((r) => r + 1);
                speak(current);
              }}
              className="px-3.5 py-2 rounded-xl bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-sm font-medium flex items-center gap-2 transition-colors"
            >
              <Volume2 className="w-4 h-4" />
              <span>Nghe phát âm{replays > 0 ? ` (${replays})` : ''}</span>
            </button>

            {hasVideoContext && (
              <button
                type="button"
                onClick={() => {
                  if (!flipped) setReplays((r) => r + 1);
                  playContextClip(current);
                }}
                className="px-3 py-2 rounded-xl border border-neutral-200 dark:border-neutral-800 hover:bg-neutral-100 dark:hover:bg-neutral-800 text-xs font-medium flex items-center gap-1.5 text-neutral-600 dark:text-neutral-300 transition-colors"
              >
                <Film className="w-3.5 h-3.5" />
                <span>Xem đoạn video</span>
              </button>
            )}
          </div>

          {clozeSentence ? (
            <p className="text-lg md:text-xl leading-relaxed font-medium text-neutral-800 dark:text-neutral-200 text-pretty">
              “{clozeSentence}”
            </p>
          ) : (
            <p className="text-sm text-neutral-500 dark:text-neutral-400">
              {current.vi_meaning
                ? `Nghĩa: ${current.vi_meaning}`
                : 'Nhớ lại và gõ từ tiếng Anh (bấm Nghe phát âm nếu cần gợi ý).'}
            </p>
          )}

          {!flipped && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleCheckDictation(false);
              }}
              className="space-y-3 pt-1"
            >
              <div className="flex flex-wrap gap-2">
                <input
                  ref={dictInputRef}
                  type="text"
                  value={dictInput}
                  onChange={(e) => {
                    if (!firstKeyAtRef.current && e.target.value.length > 0) {
                      firstKeyAtRef.current = Date.now();
                    }
                    setDictInput(e.target.value);
                  }}
                  placeholder="Gõ từ bạn nghe được..."
                  className="flex-1 min-w-[180px] rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 px-4 py-2.5 text-base focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
                <button
                  type="button"
                  onClick={handleHint}
                  title="Hiện thêm 1 chữ cái đầu"
                  className="px-3 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-800 text-xs font-medium text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center gap-1"
                >
                  <Lightbulb className="w-3.5 h-3.5" />
                  <span>Gợi ý{hintsUsed > 0 ? ` (${hintsUsed})` : ''}</span>
                </button>
                <button
                  type="submit"
                  className="px-4 py-2.5 rounded-xl bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 text-sm font-medium flex items-center gap-1.5"
                >
                  <Keyboard className="w-4 h-4" />
                  <span>Kiểm tra</span>
                </button>
              </div>
              <button
                type="button"
                onClick={() => handleCheckDictation(true)}
                className="text-xs text-neutral-500 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-200 flex items-center gap-1 transition-colors"
              >
                <Eye className="w-3.5 h-3.5" />
                <span>Không nhớ, hiện đáp án</span>
              </button>
            </form>
          )}
        </div>

        {/* Back / Answer */}
        {flipped && (
          <div className="pt-5 border-t border-neutral-200 dark:border-neutral-800 space-y-4 animate-in fade-in">
            <div className="flex flex-wrap items-baseline gap-2.5">
              <h2 className="text-2xl font-bold tracking-tight">{current.word}</h2>
              {current.phonetic && (
                <span className="text-sm font-mono text-neutral-400">{current.phonetic}</span>
              )}
              {current.part_of_speech && (
                <span className="text-xs uppercase tracking-wider font-medium text-neutral-400">
                  {current.part_of_speech}
                </span>
              )}
              <button
                type="button"
                onClick={() => void openDetailModal(current.word)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-indigo-50 text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/70 transition-colors"
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>Xem chi tiết</span>
              </button>
              {dictChecked && (
                <span
                  className={`ml-auto text-xs font-semibold px-2.5 py-0.5 rounded-full ${
                    dictChecked === 'correct'
                      ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                      : 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300'
                  }`}
                >
                  {dictChecked === 'correct' ? 'Gõ chính xác!' : `Bạn gõ: "${dictInput || 'trống'}"`}
                </span>
              )}
            </div>

            {current.vi_meaning && (
              <div className="px-3.5 py-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 text-base font-medium">
                {current.vi_meaning}
              </div>
            )}

            {current.meaning && (
              <p className="text-sm text-neutral-600 dark:text-neutral-400 leading-relaxed">
                {current.meaning}
              </p>
            )}

            {current.example_sentence && (
              <div className="space-y-1">
                <p className="text-sm italic text-neutral-500 dark:text-neutral-400 text-pretty">“{current.example_sentence}”</p>
                {sentenceTrans && (
                  <p className="text-xs text-indigo-600 dark:text-indigo-300">{sentenceTrans}</p>
                )}
              </div>
            )}

            {showVideo && hasVideoContext && current.youtube_id && (
              <div className="pt-1">
                <YouTubePlayer
                  ref={playerRef}
                  youtubeId={current.youtube_id}
                  loop={true}
                />
              </div>
            )}

            {grade && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-neutral-100 dark:bg-neutral-800/70 text-xs">
                <span className="text-neutral-600 dark:text-neutral-300">
                  Đề xuất tự động: <strong className="text-indigo-600 dark:text-indigo-400">{grade.label}</strong>
                  {' • '}
                  {Math.round(grade.accuracy * 100)}% • {replays} lần nghe
                  {hintsUsed > 0 ? ` • ${hintsUsed} gợi ý` : ''}
                  {responseMs > 0 ? ` • ${(responseMs / 1000).toFixed(1)}s` : ''}
                </span>
                <button
                  type="button"
                  onClick={handleRetryTypo}
                  className="font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  Gõ nhầm (Thử lại)
                </button>
              </div>
            )}

            {/* SRS Rating Buttons */}
            <div className="pt-1 grid grid-cols-2 sm:grid-cols-4 gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => handleRate('again')}
                className={`py-2.5 px-3 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/60 text-xs sm:text-sm font-medium transition-colors ${
                  grade?.rating === 'again' ? 'ring-2 ring-rose-500' : ''
                }`}
              >
                <span className="block font-semibold">1. Quên</span>
                <span className="text-[11px] opacity-75">{previewDays(current, 'again')}</span>
              </button>

              <button
                type="button"
                disabled={submitting}
                onClick={() => handleRate('hard')}
                className={`py-2.5 px-3 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-950/60 text-xs sm:text-sm font-medium transition-colors ${
                  grade?.rating === 'hard' ? 'ring-2 ring-amber-500' : ''
                }`}
              >
                <span className="block font-semibold">2. Khó</span>
                <span className="text-[11px] opacity-75">{previewDays(current, 'hard')}</span>
              </button>

              <button
                type="button"
                disabled={submitting}
                onClick={() => handleRate('good')}
                className={`py-2.5 px-3 rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-950/60 text-xs sm:text-sm font-medium transition-colors ${
                  grade?.rating === 'good' ? 'ring-2 ring-emerald-500' : ''
                }`}
              >
                <span className="block font-semibold">3. Tốt</span>
                <span className="text-[11px] opacity-75">{previewDays(current, 'good')}</span>
              </button>

              <button
                type="button"
                disabled={submitting}
                onClick={() => handleRate('easy')}
                className={`py-2.5 px-3 rounded-xl border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/70 dark:bg-indigo-950/30 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-950/60 text-xs sm:text-sm font-medium transition-colors ${
                  grade?.rating === 'easy' ? 'ring-2 ring-indigo-500' : ''
                }`}
              >
                <span className="block font-semibold">4. Dễ</span>
                <span className="text-[11px] opacity-75">{previewDays(current, 'easy')}</span>
              </button>
            </div>
          </div>
        )}
      </div>

      <p className="text-center text-xs text-neutral-400 font-mono">
        Phím tắt: Enter kiểm tra/xác nhận đề xuất • Space nghe lại • 1 Quên • 2 Khó • 3 Tốt • 4 Dễ
      </p>

      {detailOpen && current && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5"
          onClick={() => setDetailOpen(false)}
        >
          <div
            className="relative w-full max-w-3xl max-h-[88vh] flex flex-col rounded-3xl overflow-hidden shadow-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setDetailOpen(false)}
              aria-label="Đóng chi tiết"
              className="absolute top-4 right-4 z-20 p-2 rounded-full bg-neutral-800/80 text-white hover:bg-neutral-700 border border-white/15 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>

            <div className="overflow-y-auto flex-1">
              {detailLoading && (
                <div className="p-6 space-y-4 animate-pulse">
                  <div className="h-7 w-44 rounded-lg bg-neutral-200 dark:bg-neutral-800" />
                  <div className="h-4 w-72 rounded bg-neutral-200 dark:bg-neutral-800" />
                  <div className="grid sm:grid-cols-3 gap-3 pt-2">
                    <div className="h-24 rounded-2xl bg-neutral-100 dark:bg-neutral-800/70" />
                    <div className="h-24 rounded-2xl bg-neutral-100 dark:bg-neutral-800/70" />
                    <div className="h-24 rounded-2xl bg-neutral-100 dark:bg-neutral-800/70" />
                  </div>
                </div>
              )}

              {!detailLoading && detailError && (
                <div className="p-6 space-y-3">
                  <p className="text-sm text-rose-600 dark:text-rose-400">{detailError}</p>
                  <button
                    type="button"
                    onClick={() => void openDetailModal(current.word)}
                    className="px-4 py-2 rounded-xl bg-rose-600 text-white text-xs font-semibold hover:bg-rose-700"
                  >
                    Thử lại
                  </button>
                </div>
              )}

              {!detailLoading && !detailError && detailEntry && (
                <DeepWordCard
                  entry={detailEntry}
                  isSaved={true}
                  savingCard={false}
                  onAddToVocab={() => {}}
                  hideSaveAction
                />
              )}
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
