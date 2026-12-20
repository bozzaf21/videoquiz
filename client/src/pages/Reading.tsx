import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, BookOpenText, Loader2, Moon, Pause, Play, Plus, Repeat, Sparkles, Trash2, Volume2 } from 'lucide-react';
import { api, type ReadingArticle } from '../lib/api';
import { ClickableSubtitle } from '../components/ClickableSubtitle';
import { WordPopover } from '../components/WordPopover';

interface ReadingProps {
  onVocabChanged: () => void;
}

export function Reading({ onVocabChanged }: ReadingProps) {
  const [articles, setArticles] = useState<ReadingArticle[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [mobileDetail, setMobileDetail] = useState(false);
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
  const [audioLoading, setAudioLoading] = useState(false);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [ttsPlaying, setTtsPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [isLoop, setIsLoop] = useState(false);
  const [sleepEndAt, setSleepEndAt] = useState<number | null>(null);
  const [sleepRemainingSec, setSleepRemainingSec] = useState(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioCacheRef = useRef<Record<number, string>>({});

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
      setMobileDetail(true);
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
      setMobileDetail(true);
      setTitle('');
      setContent('');
      setShowAdd(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không lưu được bài đọc.');
    }
  };

  const handleDelete = async (id: number) => {
    await api.deleteReading(id).catch(() => {});
    if (audioCacheRef.current[id]) {
      URL.revokeObjectURL(audioCacheRef.current[id]);
      delete audioCacheRef.current[id];
    }
    setArticles((prev) => {
      const next = prev.filter((a) => a.id !== id);
      if (activeId === id) {
        setActiveId(next[0]?.id ?? null);
        setMobileDetail(false);
      }
      return next;
    });
  };

  const active = articles.find((a) => a.id === activeId) ?? null;

  const checkSleepExpiry = useCallback(() => {
    if (sleepEndAt === null) return false;
    if (Date.now() >= sleepEndAt) {
      if (audioRef.current) audioRef.current.pause();
      if ('speechSynthesis' in window) window.speechSynthesis.cancel();
      setPlaying(false);
      setTtsPlaying(false);
      setSleepEndAt(null);
      setSleepRemainingSec(0);
      return true;
    }
    return false;
  }, [sleepEndAt]);

  useEffect(() => {
    setPlaying(false);
    setTtsPlaying(false);
    setSleepEndAt(null);
    setSleepRemainingSec(0);
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
    setAudioUrl(activeId && audioCacheRef.current[activeId] ? audioCacheRef.current[activeId] : null);
  }, [activeId]);

  useEffect(() => {
    if (sleepEndAt === null) {
      setSleepRemainingSec(0);
      return;
    }
    const updateRemaining = () => {
      if (checkSleepExpiry()) return;
      setSleepRemainingSec(Math.max(0, Math.ceil((sleepEndAt - Date.now()) / 1000)));
    };
    updateRemaining();
    const id = window.setInterval(updateRemaining, 1000);
    return () => window.clearInterval(id);
  }, [sleepEndAt, checkSleepExpiry]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = rate;
  }, [rate, audioUrl]);

  useEffect(() => {
    return () => {
      if ('speechSynthesis' in window) window.speechSynthesis.cancel();
      Object.values(audioCacheRef.current).forEach((u) => URL.revokeObjectURL(u));
    };
  }, []);

  const handleToggleAudio = async () => {
    if (!active || audioLoading) return;

    if (ttsPlaying && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      setTtsPlaying(false);
      return;
    }

    if (audioUrl && audioRef.current) {
      if (playing) {
        audioRef.current.pause();
      } else {
        audioRef.current.playbackRate = rate;
        void audioRef.current.play();
      }
      return;
    }

    setAudioLoading(true);
    try {
      const res = await fetch(`/api/reading/${active.id}/audio`, { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      audioCacheRef.current[active.id] = objUrl;
      setAudioUrl(objUrl);
      setTimeout(() => {
        if (audioRef.current) {
          audioRef.current.playbackRate = rate;
          void audioRef.current.play();
        }
      }, 40);
    } catch {
      if ('speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(active.content);
        u.lang = 'en-US';
        u.rate = rate;
        u.onend = () => setTtsPlaying(false);
        u.onerror = () => setTtsPlaying(false);
        setTtsPlaying(true);
        window.speechSynthesis.speak(u);
      }
    } finally {
      setAudioLoading(false);
    }
  };

  return (
    <main className="max-w-5xl mx-auto px-4 py-8 md:py-12 space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-2">
          <p className="eyebrow">EchoLine Reading</p>
          <h1 className="page-title">Đọc hiểu</h1>
          <p className="body-copy">
            Tạo bài đọc từ các từ bạn đang ôn hoặc dán bài đọc riêng; bấm vào từ bất kỳ để tra &amp; lưu.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            className="btn-secondary px-4 py-2 text-xs"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Dán bài đọc</span>
          </button>
          <label className="inline-flex items-center gap-1.5 rounded-full bg-neutral-200/70 dark:bg-neutral-800 px-3.5 py-2 text-xs text-neutral-700 dark:text-neutral-300">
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
            className="btn-primary px-5 py-2 text-xs"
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
          className="card p-6 space-y-3"
        >
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Tiêu đề bài đọc..."
              className="input flex-1 py-2"
            />
            <select
              value={level}
              onChange={(e) => setLevel(e.target.value)}
              className="input sm:w-28 py-2"
            >
              {['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].map((lv) => (
                <option key={lv} value={lv} className="bg-white dark:bg-neutral-900">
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
            className="textarea"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="btn-ghost px-4 py-1.5 text-xs"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={!content.trim()}
              className="btn-primary px-5 py-1.5 text-xs"
            >
              Lưu bài đọc
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <p className="text-sm text-neutral-500 py-8">Đang tải bài đọc...</p>
      ) : articles.length === 0 ? (
        <div className="card border border-dashed border-neutral-300 dark:border-neutral-800 p-12 text-center space-y-2">
          <BookOpenText className="w-8 h-8 mx-auto text-neutral-300 dark:text-neutral-700" />
          <p className="body-copy">
            Chưa có bài đọc nào. Hãy bấm <strong>Tạo bài từ từ đang học</strong> hoặc dán bài đọc của riêng bạn.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[320px_1fr] gap-5 items-start">
          <div
            className={`space-y-2 lg:max-h-[calc(100vh-220px)] lg:overflow-y-auto lg:pr-1 ${
              mobileDetail && active ? 'hidden lg:block' : ''
            }`}
          >
            {articles.map((a) => (
              <div
                key={a.id}
                onClick={() => {
                  setActiveId(a.id);
                  setMobileDetail(true);
                }}
                className={`p-4 rounded-2xl cursor-pointer transition-colors flex items-start justify-between gap-2 ${
                  a.id === activeId
                    ? 'bg-white dark:bg-neutral-900 ring-1 ring-indigo-600/60'
                    : 'bg-neutral-100/70 dark:bg-neutral-900/50 hover:bg-neutral-200/70 dark:hover:bg-neutral-900'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-indigo-500/15 text-indigo-700 dark:text-indigo-400">
                      {a.level}
                    </span>
                    <h2 className="text-sm font-semibold truncate">{a.title}</h2>
                  </div>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400 line-clamp-1 mt-1">{a.content}</p>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleDelete(a.id);
                  }}
                  aria-label={`Xóa ${a.title}`}
                  className="btn-icon p-1.5 hover:text-rose-500"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>

          {active && (
            <article
              className={`card p-6 sm:p-7 space-y-5 ${
                mobileDetail ? '' : 'hidden lg:block'
              }`}
            >
              <button
                type="button"
                onClick={() => setMobileDetail(false)}
                className="lg:hidden btn-ghost px-3 py-1.5 text-xs"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Danh sách bài đọc</span>
              </button>

              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-200/70 dark:border-neutral-800 pb-4">
                <h2 className="section-title text-[24px] sm:text-[28px]">{active.title}</h2>
                <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-indigo-500/15 text-indigo-700 dark:text-indigo-400">
                  {active.level}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 card-inset px-3.5 py-2.5">
                <button
                  type="button"
                  onClick={() => void handleToggleAudio()}
                  disabled={audioLoading}
                  className="btn-primary px-4 py-1.5 text-xs shrink-0"
                >
                  {audioLoading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : playing || ttsPlaying ? (
                    <Pause className="w-3.5 h-3.5" />
                  ) : (
                    <Play className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {audioLoading
                      ? 'Đang tạo audio...'
                      : playing || ttsPlaying
                        ? 'Tạm dừng'
                        : 'Nghe bài đọc'}
                  </span>
                </button>

                <div className="inline-flex items-center gap-1 text-xs">
                  <Volume2 className="w-3.5 h-3.5 text-neutral-400 mr-0.5" />
                  {[0.75, 1, 1.25].map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setRate(r)}
                      className={`px-2.5 py-1 rounded-full font-mono transition-colors ${
                        rate === r
                          ? 'bg-neutral-900 text-white dark:bg-white dark:text-black font-semibold'
                          : 'text-neutral-600 dark:text-neutral-400 hover:bg-neutral-200/70 dark:hover:bg-neutral-700/70'
                      }`}
                    >
                      {r}x
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => setIsLoop((v) => !v)}
                  aria-pressed={isLoop}
                  className={`inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-medium transition-colors ${
                    isLoop
                      ? 'bg-neutral-900 text-white dark:bg-white dark:text-black font-semibold'
                      : 'text-neutral-600 dark:text-neutral-400 hover:bg-neutral-200/70 dark:hover:bg-neutral-700/70'
                  }`}
                >
                  <Repeat className="w-3.5 h-3.5" />
                  <span>Lặp</span>
                </button>

                <label
                  className={`inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs transition-colors ${
                    sleepEndAt !== null
                      ? 'bg-neutral-900 text-white dark:bg-white dark:text-black font-semibold'
                      : 'text-neutral-600 dark:text-neutral-400 hover:bg-neutral-200/70 dark:hover:bg-neutral-700/70'
                  }`}
                >
                  <Moon className="w-3.5 h-3.5 shrink-0" />
                  <select
                    value=""
                    onChange={(e) => {
                      const mins = Number(e.target.value);
                      if (!mins) {
                        setSleepEndAt(null);
                        setSleepRemainingSec(0);
                      } else {
                        setSleepEndAt(Date.now() + mins * 60_000);
                      }
                    }}
                    aria-label="Hẹn giờ tắt"
                    className="bg-transparent focus:outline-none cursor-pointer font-medium"
                  >
                    <option value="" disabled hidden>
                      {sleepEndAt !== null
                        ? `${String(Math.floor(sleepRemainingSec / 60)).padStart(2, '0')}:${String(
                            sleepRemainingSec % 60
                          ).padStart(2, '0')}`
                        : 'Hẹn giờ'}
                    </option>
                    <option value="0" className="bg-white dark:bg-neutral-900 text-neutral-900 dark:text-white">
                      Tắt
                    </option>
                    {[5, 10, 15, 30, 60].map((m) => (
                      <option key={m} value={m} className="bg-white dark:bg-neutral-900 text-neutral-900 dark:text-white">
                        {m}p
                      </option>
                    ))}
                  </select>
                </label>

                {audioUrl && (
                  <audio
                    ref={audioRef}
                    src={audioUrl}
                    controls
                    loop={isLoop}
                    onTimeUpdate={() => checkSleepExpiry()}
                    onPlay={() => setPlaying(true)}
                    onPause={() => setPlaying(false)}
                    onEnded={() => setPlaying(false)}
                    className="h-8 flex-1 min-w-[200px]"
                  />
                )}
              </div>

              {active.targetWords.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <span className="text-neutral-500">Từ mục tiêu:</span>
                  {active.targetWords.map((w) => (
                    <span
                      key={w}
                      lang="en"
                      className="px-2.5 py-0.5 rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-400 font-medium"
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
