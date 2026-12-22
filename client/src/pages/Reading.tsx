import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ArrowLeft, BookOpenText, Loader2, Moon, Pause, Play, Plus, Repeat, Sparkles, Trash2, Volume2 } from 'lucide-react';
import { api, type ReadingArticle } from '../lib/api';
import { formatTime } from '../lib/diff';
import { placementApi } from '../lib/placementApi';
import { ClickableSubtitle } from '../components/ClickableSubtitle';
import { WordPopover } from '../components/WordPopover';
import { MicroProbeCard } from '../components/MicroProbeCard';

interface ReadingProps {
  onVocabChanged: () => void;
}

export function Reading({ onVocabChanged }: ReadingProps) {
  const [searchParams] = useSearchParams();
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
  const [genLevel, setGenLevel] = useState(() => {
    const fromUrl = searchParams.get('level')?.toUpperCase();
    if (fromUrl && ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].includes(fromUrl)) {
      localStorage.setItem('echoline_reading_level', fromUrl);
      return fromUrl;
    }
    return localStorage.getItem('echoline_reading_level') || 'B1';
  });
  const [content, setContent] = useState('');
  const [error, setError] = useState('');
  const [audioLoading, setAudioLoading] = useState(false);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [ttsPlaying, setTtsPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [isLoop, setIsLoop] = useState(false);
  const [sleepEndAt, setSleepEndAt] = useState<number | null>(null);
  const [sleepRemainingSec, setSleepRemainingSec] = useState(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioCacheRef = useRef<Record<number, string>>({});
  const userChangedLevelRef = useRef(false);

  useEffect(() => {
    Promise.all([api.getReadings(), api.getVocab()])
      .then(([rRes, vRes]) => {
        setArticles(rRes.items);
        if (rRes.items.length > 0) setActiveId(rRes.items[0].id);
        setSavedWords(new Set(vRes.items.map((w) => w.word.toLowerCase())));
      })
      .catch(() => {})
      .finally(() => setLoading(false));

    const fromUrl = searchParams.get('level')?.toUpperCase();
    const hasSavedLevel = Boolean(localStorage.getItem('echoline_reading_level'));
    if (!fromUrl && !hasSavedLevel) {
      placementApi
        .getStatus()
        .then((s) => {
          if (userChangedLevelRef.current) return;
          const levels = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];
          const fallback = levels[Math.min(5, Math.max(0, Math.round(s.passive_theta) - 1))];
          const next = s.anchor_cefr ?? fallback;
          if (next) setGenLevel(next);
        })
        .catch(() => {});
    }
  }, [searchParams]);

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
    setAudioLoading(false);
    setCurrentTime(0);
    setDuration(0);
    if (!activeId) {
      setAudioUrl(null);
      return;
    }
    if (audioCacheRef.current[activeId]) {
      setAudioUrl(audioCacheRef.current[activeId]);
      return;
    }
    setAudioUrl(null);
    let cancelled = false;
    fetch(`/api/reading/${activeId}/audio`, { credentials: 'same-origin' })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.blob();
      })
      .then((blob) => {
        if (cancelled) return;
        const objUrl = URL.createObjectURL(blob);
        audioCacheRef.current[activeId] = objUrl;
        setAudioUrl(objUrl);
      })
      .catch(() => {
        // Ignore preload error; clicking Play will retry or fall back to TTS.
      });
    return () => {
      cancelled = true;
    };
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

  const playSpeechFallback = useCallback(() => {
    if (!active || !('speechSynthesis' in window)) return;
    const synth = window.speechSynthesis;
    const start = () => {
      if (synth.paused) synth.resume();
      const u = new SpeechSynthesisUtterance(active.content);
      u.lang = 'en-US';
      u.rate = rate;
      u.onend = () => setTtsPlaying(false);
      u.onerror = () => setTtsPlaying(false);
      setTtsPlaying(true);
      synth.speak(u);
    };
    if (synth.speaking || synth.pending) {
      synth.cancel();
      window.setTimeout(start, 30);
    } else {
      start();
    }
  }, [active, rate]);

  const handleToggleAudio = async () => {
    if (!active || audioLoading) return;

    if (ttsPlaying && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      setTtsPlaying(false);
      return;
    }

    const el = audioRef.current;
    if (audioUrl && el) {
      if (playing) {
        el.pause();
      } else {
        el.playbackRate = rate;
        el.play().catch((err) => {
          if (err?.name !== 'AbortError') playSpeechFallback();
        });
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
      if (audioRef.current) {
        audioRef.current.src = objUrl;
        audioRef.current.playbackRate = rate;
        audioRef.current.play().catch(() => {
          // User can tap Play on the rendered seekable audio bar if autoplay is blocked.
        });
      }
    } catch {
      playSpeechFallback();
    } finally {
      setAudioLoading(false);
    }
  };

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
                userChangedLevelRef.current = true;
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
                  <p className="text-xs text-neutral-500 dark:text-neutral-400 line-clamp-1 mt-1">{a.content}</p>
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
            <article
              className={`rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-5 sm:p-6 space-y-4 ${
                mobileDetail ? '' : 'hidden lg:block'
              }`}
            >
              <button
                type="button"
                onClick={() => setMobileDetail(false)}
                className="lg:hidden inline-flex items-center gap-1.5 text-xs font-semibold text-neutral-600 dark:text-neutral-300 hover:text-neutral-900 dark:hover:text-white"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Danh sách bài đọc</span>
              </button>

              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-100 dark:border-neutral-800 pb-3">
                <h2 className="text-lg font-bold">{active.title}</h2>
                <span className="px-2 py-0.5 rounded-md text-xs font-bold bg-indigo-50 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
                  {active.level}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 rounded-xl bg-neutral-50 dark:bg-neutral-950/60 border border-neutral-200/80 dark:border-neutral-800 px-3 py-2">
                <button
                  type="button"
                  onClick={() => void handleToggleAudio()}
                  disabled={audioLoading}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 text-xs font-semibold hover:opacity-90 disabled:opacity-50 shrink-0"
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
                      className={`px-2 py-1 rounded-md font-mono transition-colors ${
                        rate === r
                          ? 'bg-indigo-600 text-white font-semibold'
                          : 'text-neutral-600 dark:text-neutral-400 hover:bg-neutral-200/70 dark:hover:bg-neutral-800'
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
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                    isLoop
                      ? 'bg-indigo-600 text-white font-semibold'
                      : 'text-neutral-600 dark:text-neutral-400 hover:bg-neutral-200/70 dark:hover:bg-neutral-800'
                  }`}
                >
                  <Repeat className="w-3.5 h-3.5" />
                  <span>Lặp</span>
                </button>

                <label
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs transition-colors ${
                    sleepEndAt !== null
                      ? 'bg-indigo-600 text-white font-semibold'
                      : 'text-neutral-600 dark:text-neutral-400 hover:bg-neutral-200/70 dark:hover:bg-neutral-800'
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
                  <div className="w-full sm:w-auto sm:flex-1 sm:min-w-[180px] flex items-center gap-2.5 px-1">
                    <span className="text-[11px] font-mono text-neutral-500 dark:text-neutral-400 tabular-nums shrink-0">
                      {formatTime(currentTime)}
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={duration || 0}
                      step={0.1}
                      value={Math.min(currentTime, duration || 0)}
                      disabled={duration <= 0}
                      onChange={(e) => {
                        const next = Number(e.target.value);
                        setCurrentTime(next);
                        if (audioRef.current) audioRef.current.currentTime = next;
                      }}
                      aria-label="Tua âm thanh"
                      className="flex-1 h-1.5 rounded-full appearance-none bg-neutral-200 dark:bg-neutral-700 accent-indigo-500 cursor-pointer disabled:opacity-40"
                    />
                    <span className="text-[11px] font-mono text-neutral-500 dark:text-neutral-400 tabular-nums shrink-0">
                      {duration > 0 ? formatTime(duration) : '--:--'}
                    </span>
                  </div>
                )}

                <audio
                  ref={audioRef}
                  src={audioUrl ?? undefined}
                  loop={isLoop}
                  onLoadedMetadata={(e) => {
                    const d = e.currentTarget.duration;
                    if (Number.isFinite(d) && d > 0) setDuration(d);
                  }}
                  onDurationChange={(e) => {
                    const d = e.currentTarget.duration;
                    if (Number.isFinite(d) && d > 0) setDuration(d);
                  }}
                  onTimeUpdate={(e) => {
                    setCurrentTime(e.currentTarget.currentTime);
                    checkSleepExpiry();
                  }}
                  onCanPlay={() => setAudioLoading(false)}
                  onPlay={() => {
                    setAudioLoading(false);
                    setPlaying(true);
                  }}
                  onPause={() => setPlaying(false)}
                  onEnded={() => setPlaying(false)}
                  onError={() => {
                    if (!audioUrl) return;
                    setAudioLoading(false);
                    setAudioUrl(null);
                    playSpeechFallback();
                  }}
                  className="hidden"
                />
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

      <MicroProbeCard />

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
