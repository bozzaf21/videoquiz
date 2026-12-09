import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2,
  Eye,
  Film,
  Keyboard,
  RotateCcw,
  Sparkles,
  Volume2,
} from 'lucide-react';
import { api, type SrsRating, type VocabItem } from '../lib/api';
import { speakWord } from '../lib/audio';
import { YouTubePlayer, type YouTubePlayerHandle } from '../components/YouTubePlayer';

interface ReviewProps {
  onVocabChanged: () => void;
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
  const [idx, setIdx] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [dictInput, setDictInput] = useState('');
  const [dictChecked, setDictChecked] = useState<'correct' | 'wrong' | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [results, setResults] = useState<Array<{ word: string; rating: SrsRating }>>([]);
  const [showVideo, setShowVideo] = useState(false);

  const playerRef = useRef<YouTubePlayerHandle>(null);
  const dictInputRef = useRef<HTMLInputElement>(null);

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
    setShowVideo(false);
    speak(current);
    setTimeout(() => dictInputRef.current?.focus(), 50);
  }, [idx, current?.id, isDone, speak]);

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

  const handleCheckDictation = () => {
    if (!current) return;
    const clean = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9'-]/g, '');
    const ok = clean(dictInput) === clean(current.word);
    setDictChecked(ok ? 'correct' : 'wrong');
    setFlipped(true);
    if (hasVideoContext) {
      playContextClip(current);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!current || isDone) return;
      const target = e.target as HTMLElement | null;
      const isTyping = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA';

      if (e.code === 'Space' && !isTyping) {
        e.preventDefault();
        if (hasVideoContext && flipped) playContextClip(current);
        else speak(current);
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
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [current, isDone, flipped, hasVideoContext, handleRate, playContextClip, speak]);

  if (loading) {
    return (
      <main className="max-w-2xl mx-auto px-4 py-16 text-center text-sm text-neutral-500">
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
        <p className="text-sm text-neutral-500">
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
    const goodCount = results.filter((r) => r.rating === 'good').length;
    const againCount = results.filter((r) => r.rating === 'again').length;

    return (
      <main className="max-w-xl mx-auto px-4 py-14 text-center space-y-6">
        <div className="w-14 h-14 rounded-2xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto">
          <CheckCircle2 className="w-7 h-7" />
        </div>
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight">Hoàn thành phiên ôn tập!</h1>
          <p className="text-sm text-neutral-500">
            Bạn vừa ôn xong {results.length} từ theo lịch Spaced Repetition.
          </p>
        </div>

        <div className="grid grid-cols-3 gap-3 text-center">
          <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4">
            <div className="text-2xl font-bold tabular-nums">{results.length}</div>
            <div className="text-xs text-neutral-500 mt-0.5">Tổng thẻ</div>
          </div>
          <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4">
            <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
              {goodCount}
            </div>
            <div className="text-xs text-neutral-500 mt-0.5">Nhớ tốt</div>
          </div>
          <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4">
            <div className="text-2xl font-bold text-rose-500 tabular-nums">{againCount}</div>
            <div className="text-xs text-neutral-500 mt-0.5">Cần ôn lại</div>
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
      </main>
    );
  }

  const boxLevel = current.box ?? 1;
  const clozeSentence = maskWordInSentence(current.example_sentence, current.word);

  return (
    <main className="max-w-2xl mx-auto px-4 py-8 space-y-6">
      {/* Segmented progress bar */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-xs text-neutral-500">
          <span className="font-medium">
            Thẻ {idx + 1} / {items.length} •{' '}
            <span className="text-indigo-600 dark:text-indigo-400">Nghe & Gõ từ</span>
          </span>
          <span className="font-mono">Hộp {boxLevel}/5</span>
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
              onClick={() => speak(current)}
              className="px-3.5 py-2 rounded-xl bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-sm font-medium flex items-center gap-2 transition-colors"
            >
              <Volume2 className="w-4 h-4" />
              <span>Nghe phát âm</span>
            </button>

            {hasVideoContext && (
              <button
                type="button"
                onClick={() => playContextClip(current)}
                className="px-3 py-2 rounded-xl border border-neutral-200 dark:border-neutral-800 hover:bg-neutral-100 dark:hover:bg-neutral-800 text-xs font-medium flex items-center gap-1.5 text-neutral-600 dark:text-neutral-300 transition-colors"
              >
                <Film className="w-3.5 h-3.5" />
                <span>Xem đoạn video</span>
              </button>
            )}
          </div>

          {clozeSentence ? (
            <p className="text-lg md:text-xl leading-relaxed font-medium text-neutral-800 dark:text-neutral-200">
              “{clozeSentence}”
            </p>
          ) : (
            <p className="text-sm text-neutral-500">
              Nghe phát âm và nhớ lại nghĩa của từ này.
            </p>
          )}

          {!flipped && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleCheckDictation();
              }}
              className="space-y-3 pt-1"
            >
              <div className="flex gap-2">
                <input
                  ref={dictInputRef}
                  type="text"
                  value={dictInput}
                  onChange={(e) => setDictInput(e.target.value)}
                  placeholder="Gõ từ bạn nghe được..."
                  className="flex-1 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 px-4 py-2.5 text-base focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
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
                onClick={() => {
                  setDictChecked('wrong');
                  setFlipped(true);
                  if (hasVideoContext) playContextClip(current);
                }}
                className="text-xs text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-200 flex items-center gap-1 transition-colors"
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
              <p className="text-sm italic text-neutral-500">“{current.example_sentence}”</p>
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

            {/* SRS Rating Buttons */}
            <div className="pt-2 grid grid-cols-3 gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => handleRate('again')}
                className="py-2.5 px-3 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/60 text-xs sm:text-sm font-medium transition-colors"
              >
                <span className="block font-semibold">1. Quên</span>
                <span className="text-[11px] opacity-75">Ôn lại mai</span>
              </button>

              <button
                type="button"
                disabled={submitting}
                onClick={() => handleRate('hard')}
                className="py-2.5 px-3 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-950/60 text-xs sm:text-sm font-medium transition-colors"
              >
                <span className="block font-semibold">2. Khó</span>
                <span className="text-[11px] opacity-75">Giãn ×1.2</span>
              </button>

              <button
                type="button"
                disabled={submitting}
                onClick={() => handleRate('good')}
                className="py-2.5 px-3 rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-950/60 text-xs sm:text-sm font-medium transition-colors"
              >
                <span className="block font-semibold">3. Tốt / Thuộc</span>
                <span className="text-[11px] opacity-75">Hộp {Math.min(5, boxLevel + 1)}/5</span>
              </button>
            </div>
          </div>
        )}
      </div>

      <p className="text-center text-xs text-neutral-400 font-mono">
        Phím tắt: Enter kiểm tra • Space nghe lại • 1 Quên • 2 Khó • 3 Tốt
      </p>
    </main>
  );
}
