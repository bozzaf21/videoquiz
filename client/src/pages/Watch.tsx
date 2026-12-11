import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  CheckCircle2,
  Languages,
  Mic,
  PanelRight,
  Pause,
  PenLine,
  Play,
  Repeat,
  SkipBack,
  SkipForward,
  Subtitles,
} from 'lucide-react';
import { api, type ProgressEntry, type Segment, type Video } from '../lib/api';
import { formatTime } from '../lib/diff';
import { YouTubePlayer, type YouTubePlayerHandle } from '../components/YouTubePlayer';
import { ClickableSubtitle } from '../components/ClickableSubtitle';
import { WordPopover } from '../components/WordPopover';
import { DictationPanel } from '../components/DictationPanel';
import { ShadowingPanel } from '../components/ShadowingPanel';

type Mode = 'transcript' | 'dictation' | 'shadowing';
const SPEEDS = [0.75, 1, 1.25];

interface WatchProps {
  onVocabChanged: () => void;
}

export function Watch({ onVocabChanged }: WatchProps) {
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const videoId = Number(id);
  const targetSentence = searchParams.get('sentence') || '';
  const targetWord = searchParams.get('word') || '';

  const [video, setVideo] = useState<Video | null>(null);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [progress, setProgress] = useState<ProgressEntry[]>([]);
  const [whisperStatus, setWhisperStatus] = useState<{
    total: number;
    done: number;
    failed?: number;
    preparing?: boolean;
    error?: string;
  } | null>(null);
  const [savedWords, setSavedWords] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [activeIdx, setActiveIdx] = useState(0);
  const [mode, setMode] = useState<Mode>('transcript');
  const [loop, setLoop] = useState(false);
  const [rate, setRate] = useState(1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [lookup, setLookup] = useState<{ word: string; sentence: string } | null>(null);
  const [showBottomSub, setShowBottomSub] = useState(() => localStorage.getItem('echoline_bottom_sub') !== '0');
  const [showSidePanel, setShowSidePanel] = useState(() => localStorage.getItem('echoline_side_panel') !== '0');
  const [showTrans, setShowTrans] = useState(() => localStorage.getItem('echoline_show_trans') === '1');
  const toggleTrans = () =>
    setShowTrans((v) => {
      const next = !v;
      localStorage.setItem('echoline_show_trans', next ? '1' : '0');
      return next;
    });
  const [transMap, setTransMap] = useState<Record<string, string>>({});
  const [translating, setTranslating] = useState(false);

  const playerRef = useRef<YouTubePlayerHandle>(null);
  const transcriptListRef = useRef<HTMLDivElement>(null);
  const activeItemRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (mode !== 'transcript') return;
    const box = transcriptListRef.current;
    const item = activeItemRef.current;
    if (!box || !item) return;
    const itemTop = item.offsetTop - box.offsetTop;
    const target = itemTop - box.clientHeight / 2 + item.clientHeight / 2;
    box.scrollTo({ top: Math.max(0, target), behavior: 'smooth' });
  }, [activeIdx, mode]);

  useEffect(() => {
    const active = whisperStatus && (whisperStatus.preparing || whisperStatus.done < whisperStatus.total);
    if (!active) return;
    const ms = segments.length === 0 ? 3000 : 10000;
    const t = setInterval(() => {
      api
        .getVideo(videoId)
        .then((vRes) => {
          setSegments(vRes.segments);
          setWhisperStatus(vRes.whisperStatus ?? null);
        })
        .catch(() => {});
    }, ms);
    return () => clearInterval(t);
  }, [videoId, segments.length, whisperStatus?.preparing, whisperStatus?.done, whisperStatus?.total]);

  useEffect(() => {
    if (!Number.isInteger(videoId) || videoId <= 0) {
      setError('ID video không hợp lệ.');
      setLoading(false);
      return;
    }

    setLoading(true);
    Promise.all([api.getVideo(videoId), api.getVocab()])
      .then(([vidRes, vocRes]) => {
        setVideo(vidRes.video);
        setSegments(vidRes.segments);
        setProgress(vidRes.progress);
        setWhisperStatus(vidRes.whisperStatus ?? null);
        setSavedWords(new Set(vocRes.items.map((w) => w.word.toLowerCase())));

        if (vidRes.segments.length && (targetSentence || targetWord)) {
          const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
          const want = norm(targetSentence);
          let matchIdx = want
            ? vidRes.segments.findIndex((s) => norm(s.text) === want)
            : -1;
          if (matchIdx === -1 && want) {
            matchIdx = vidRes.segments.findIndex((s) => norm(s.text).includes(want) || want.includes(norm(s.text)));
          }
          if (matchIdx === -1 && targetWord) {
            const wordRe = new RegExp(`\\b${targetWord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
            matchIdx = vidRes.segments.findIndex((s) => wordRe.test(s.text));
          }
          if (matchIdx !== -1) {
            const seg = vidRes.segments[matchIdx];
            setActiveIdx(matchIdx);
            setTimeout(() => playerRef.current?.playSegment(seg.start_sec, seg.end_sec), 0);
          }
        }
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Không tải được video.'))
      .finally(() => setLoading(false));
  }, [videoId]);

  const activeSegment = segments[activeIdx] ?? null;

  useEffect(() => {
    if (!showTrans) return;
    let cancelled = false;
    const targets = [activeIdx, activeIdx + 1, activeIdx + 2]
      .map((i) => ({
        idx: i,
        text: segments[i]?.text.trim() ?? '',
      }))
      .filter((item) => item.text && !transMap[item.text]);
    if (!targets.length) return;

    const currentText = activeSegment?.text.trim();
    if (currentText && !transMap[currentText]) setTranslating(true);

    Promise.all(
      targets.map(({ idx, text }) => {
        const ctx = [segments[idx - 1]?.text.trim(), segments[idx + 1]?.text.trim()]
          .filter(Boolean)
          .join(' ... ');
        return api
          .translateSentence(text, 'gemini', ctx || undefined)
          .then((res) => {
            if (!cancelled && res.translation) {
              setTransMap((prev) => (prev[text] ? prev : { ...prev, [text]: res.translation }));
            }
          })
          .catch(() => {});
      })
    ).finally(() => {
      if (!cancelled) setTranslating(false);
    });

    return () => {
      cancelled = true;
    };
  }, [showTrans, activeIdx, segments, activeSegment?.text, transMap]);

  const scoreMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of progress) {
      map.set(`${p.segment_idx}:${p.mode}`, p.score);
    }
    return map;
  }, [progress]);

  const playSegmentAt = (idx: number) => {
    const seg = segments[idx];
    if (!seg) return;
    setActiveIdx(idx);
    playerRef.current?.playSegment(seg.start_sec, seg.end_sec);
  };

  const handleReplay = () => {
    if (!activeSegment) return;
    playerRef.current?.playSegment(activeSegment.start_sec, activeSegment.end_sec);
  };

  const shortcutRef = useRef({ activeIdx, segments, playSegmentAt, handleReplay });
  shortcutRef.current = { activeIdx, segments, playSegmentAt, handleReplay };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable;

      const { activeIdx: idx, segments: segs, playSegmentAt: go, handleReplay: replay } =
        shortcutRef.current;
      if (!segs.length) return;

      if (e.ctrlKey && e.code === 'Space') {
        e.preventDefault();
        replay();
        return;
      }

      const lowerKey = e.key.toLowerCase();

      if (e.altKey && lowerKey === 'a') {
        e.preventDefault();
        if (idx > 0) go(idx - 1);
        return;
      }

      if (e.altKey && lowerKey === 'd') {
        e.preventDefault();
        if (idx < segs.length - 1) go(idx + 1);
        return;
      }

      if (isTyping || e.ctrlKey || e.metaKey) return;

      if (lowerKey === 'a') {
        e.preventDefault();
        if (idx > 0) go(idx - 1);
      } else if (lowerKey === 'd') {
        e.preventDefault();
        if (idx < segs.length - 1) go(idx + 1);
      } else if (e.code === 'Space' || lowerKey === 'r') {
        e.preventDefault();
        replay();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleSpeedChange = (nextRate: number) => {
    setRate(nextRate);
    playerRef.current?.setRate(nextRate);
  };

  const handleSaveScore = (targetMode: 'dictation' | 'shadowing', score: number) => {
    if (!video || !activeSegment) return;
    api.saveProgress({ video_id: video.id, segment_idx: activeSegment.idx, mode: targetMode, score }).catch(() => {});
    setProgress((prev) => {
      const rest = prev.filter((p) => !(p.segment_idx === activeSegment.idx && p.mode === targetMode));
      const old = prev.find((p) => p.segment_idx === activeSegment.idx && p.mode === targetMode);
      return [
        ...rest,
        {
          segment_idx: activeSegment.idx,
          mode: targetMode,
          score: Math.max(old?.score ?? 0, score),
          updated_at: new Date().toISOString(),
        },
      ];
    });
  };

  const handleTimeUpdate = (sec: number) => {
    if (mode !== 'transcript' || loop) return;
    let found = -1;
    for (let i = segments.length - 1; i >= 0; i--) {
      if (sec >= segments[i].start_sec && sec <= segments[i].end_sec) {
        found = i;
        break;
      }
    }
    if (found !== -1 && found !== activeIdx) {
      setActiveIdx(found);
    }
  };

  if (loading) {
    return (
      <main className="max-w-6xl mx-auto px-4 py-12 text-sm text-neutral-500">
        Đang tải bài học...
      </main>
    );
  }

  if (error || !video) {
    return (
      <main className="max-w-6xl mx-auto px-4 py-16 text-center space-y-3">
        <p className="text-neutral-500">{error || 'Không tìm thấy video.'}</p>
        <Link to="/" className="text-sm font-medium underline">
          Quay lại thư viện
        </Link>
      </main>
    );
  }

  return (
    <main className="max-w-[1560px] mx-auto px-3 sm:px-6 py-3 sm:py-5 space-y-3 sm:space-y-4">
      <div className="flex items-center gap-3">
        <Link
          to="/"
          aria-label="Quay lại thư viện"
          className="p-2 rounded-xl border border-neutral-200 dark:border-neutral-800 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors shrink-0"
        >
          <ArrowLeft className="w-4 h-4" />
        </Link>
        <div className="min-w-0">
          <h1 className="font-semibold text-base md:text-lg truncate">{video.title}</h1>
          <p className="text-xs text-neutral-500">
            {video.channel} • {segments.length} câu phụ đề
            {whisperStatus?.preparing ? (
              <span className="text-indigo-500 font-medium"> • Đang tải audio & bóc ~20 câu đầu...</span>
            ) : whisperStatus && whisperStatus.done < whisperStatus.total ? (
              <span className="text-indigo-500 font-medium">
                {' '}• Whisper AI đang bóc {whisperStatus.done}/{whisperStatus.total} phần...
              </span>
            ) : whisperStatus?.failed && whisperStatus.error && segments.length === 0 ? (
              <span className="text-rose-500 font-medium"> • Lỗi Whisper: {whisperStatus.error}</span>
            ) : null}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left column: Video + Controls + Desktop Bottom Subtitle */}
        <div className={showSidePanel ? 'lg:col-span-8 space-y-3.5' : 'lg:col-span-12 max-w-5xl mx-auto w-full space-y-3.5'}>
          <div className="sticky top-14 z-20 lg:static bg-neutral-50 dark:bg-neutral-950">
            <YouTubePlayer
              ref={playerRef}
              youtubeId={video.youtube_id}
              loop={loop}
              onTimeUpdate={handleTimeUpdate}
              onPlayStateChange={setIsPlaying}
            />
          </div>

          {showBottomSub && activeSegment && mode !== 'dictation' && (
            <div className="hidden lg:grid lg:grid-cols-[5rem_1fr_5rem] items-start gap-2 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 px-4 py-4">
              <div />
              <div className="space-y-1.5 text-center min-w-0">
                <p className="text-lg xl:text-xl leading-relaxed font-medium">
                  <ClickableSubtitle
                    text={activeSegment.text}
                    savedWords={savedWords}
                    onSelectWord={(word, sentence) => setLookup({ word, sentence })}
                  />
                </p>
                {showTrans && (
                  <p className="text-sm text-amber-600 dark:text-amber-300">
                    {transMap[activeSegment.text] ||
                      (translating ? 'Đang dịch...' : 'Không có bản dịch cho câu này.')}
                  </p>
                )}
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={toggleTrans}
                  aria-pressed={showTrans}
                  title="Bật/tắt dịch phụ đề"
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                    showTrans
                      ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300'
                      : 'text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800'
                  }`}
                >
                  <Languages className="w-3.5 h-3.5" />
                  <span>Dịch</span>
                </button>
              </div>
            </div>
          )}

          <div className="flex items-center justify-between gap-1.5 sm:gap-2 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 px-2.5 sm:px-3.5 py-1.5 sm:py-2.5 overflow-x-auto">
            <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
              <button
                type="button"
                onPointerDown={(e) => e.preventDefault()}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => playSegmentAt(Math.max(0, activeIdx - 1))}
                disabled={activeIdx === 0}
                aria-label="Câu trước"
                title="Câu trước (A hoặc Alt+A)"
                className="p-2 rounded-xl hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-30 transition-colors"
              >
                <SkipBack className="w-4 h-4" />
              </button>

              <button
                type="button"
                onPointerDown={(e) => e.preventDefault()}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => (isPlaying ? playerRef.current?.pause() : handleReplay())}
                aria-label={isPlaying ? 'Tạm dừng' : 'Phát câu hiện tại'}
                title="Nghe lại câu (Space / R hoặc Ctrl+Space)"
                className="px-3 sm:px-3.5 py-2 rounded-xl bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 text-xs font-medium flex items-center gap-1.5 hover:opacity-90 transition-opacity"
              >
                {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 fill-current" />}
                <span>{isPlaying ? 'Tạm dừng' : 'Nghe câu'}</span>
              </button>

              <button
                type="button"
                onPointerDown={(e) => e.preventDefault()}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => playSegmentAt(Math.min(segments.length - 1, activeIdx + 1))}
                disabled={activeIdx >= segments.length - 1}
                aria-label="Câu tiếp theo"
                title="Câu sau (D hoặc Alt+D)"
                className="p-2 rounded-xl hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-30 transition-colors"
              >
                <SkipForward className="w-4 h-4" />
              </button>

              <button
                type="button"
                onPointerDown={(e) => e.preventDefault()}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setLoop((v) => !v)}
                aria-pressed={loop}
                title="Lặp lại câu hiện tại"
                className={`p-2 rounded-xl transition-colors ${
                  loop
                    ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300'
                    : 'text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800'
                }`}
              >
                <Repeat className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
              {SPEEDS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onPointerDown={(e) => e.preventDefault()}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => handleSpeedChange(s)}
                  className={`px-2 py-1.5 sm:py-1 rounded-lg text-[11px] sm:text-xs font-mono transition-colors ${
                    rate === s
                      ? 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 font-semibold'
                      : 'text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800'
                  }`}
                >
                  {s}x
                </button>
              ))}

              <button
                type="button"
                onPointerDown={(e) => e.preventDefault()}
                onMouseDown={(e) => e.preventDefault()}
                onClick={toggleTrans}
                aria-pressed={showTrans}
                title="Bật/tắt dịch phụ đề"
                className={`p-1.5 rounded-lg transition-colors inline-flex items-center gap-1 text-xs font-medium ${
                  showTrans
                    ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300'
                    : 'text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800'
                }`}
              >
                <Languages className="w-4 h-4" />
                <span className="hidden sm:inline">Dịch</span>
              </button>

              <span className="hidden lg:inline-block w-px h-4 bg-neutral-200 dark:bg-neutral-800 mx-1" />

              <button
                type="button"
                onClick={() => {
                  setShowBottomSub((v) => {
                    const next = !v;
                    localStorage.setItem('echoline_bottom_sub', next ? '1' : '0');
                    return next;
                  });
                }}
                aria-pressed={showBottomSub}
                title="Bật/tắt phụ đề dưới video"
                className={`hidden lg:inline-flex p-1.5 rounded-lg transition-colors ${
                  showBottomSub
                    ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300'
                    : 'text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800'
                }`}
              >
                <Subtitles className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowSidePanel((v) => {
                    const next = !v;
                    localStorage.setItem('echoline_side_panel', next ? '1' : '0');
                    return next;
                  });
                }}
                aria-pressed={showSidePanel}
                title="Bật/tắt bảng phụ đề bên cạnh"
                className={`hidden lg:inline-flex p-1.5 rounded-lg transition-colors ${
                  showSidePanel
                    ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300'
                    : 'text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800'
                }`}
              >
                <PanelRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Right column: 3 Learning Tabs (always visible on mobile, toggleable on desktop) */}
        <div
          className={`${
            showSidePanel ? 'lg:col-span-4' : 'lg:hidden'
          } rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 overflow-hidden`}
        >
          <div className="grid grid-cols-3 border-b border-neutral-200 dark:border-neutral-800 p-1.5 gap-1 bg-neutral-50 dark:bg-neutral-950/60">
            {[
              { key: 'transcript' as const, label: 'Phụ đề', icon: Subtitles },
              { key: 'dictation' as const, label: 'Dictation', icon: PenLine },
              { key: 'shadowing' as const, label: 'Shadowing', icon: Mic },
            ].map(({ key, label, icon: Icon }) => (
              <button
                key={key}
                type="button"
                onClick={() => setMode(key)}
                className={`py-2 px-2 rounded-xl text-xs sm:text-sm font-medium flex items-center justify-center gap-1.5 transition-colors ${
                  mode === key
                    ? 'bg-white dark:bg-neutral-900 text-neutral-900 dark:text-white shadow-sm'
                    : 'text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-200'
                }`}
              >
                <Icon className="w-4 h-4" />
                <span>{label}</span>
              </button>
            ))}
          </div>

          <div className="p-4">
            {mode === 'transcript' && (
              <div ref={transcriptListRef} className="space-y-1.5 max-h-[42vh] lg:max-h-[620px] overflow-y-auto pr-1">
                {segments.map((seg, i) => {
                  const isActive = i === activeIdx;
                  const dictScore = scoreMap.get(`${seg.idx}:dictation`);
                  const shadScore = scoreMap.get(`${seg.idx}:shadowing`);
                  const best = Math.max(dictScore ?? 0, shadScore ?? 0);

                  return (
                    <div
                      key={seg.id}
                      ref={isActive ? activeItemRef : undefined}
                      onClick={() => playSegmentAt(i)}
                      className={`p-3 rounded-xl border transition-colors cursor-pointer ${
                        isActive
                          ? 'border-neutral-900 dark:border-white bg-neutral-50 dark:bg-neutral-800/70'
                          : 'border-transparent hover:bg-neutral-50 dark:hover:bg-neutral-800/40'
                      }`}
                    >
                      <div className="flex items-center justify-between text-[11px] text-neutral-400 font-mono mb-1">
                        <span>
                          #{i + 1} • {formatTime(seg.start_sec)}
                        </span>
                        {best >= 80 && (
                          <span className="text-emerald-600 dark:text-emerald-400 flex items-center gap-0.5 font-sans">
                            <CheckCircle2 className="w-3 h-3" /> {best}%
                          </span>
                        )}
                      </div>
                      <p className="text-sm leading-relaxed text-neutral-800 dark:text-neutral-200">
                        <ClickableSubtitle
                          text={seg.text}
                          savedWords={savedWords}
                          onSelectWord={(word, sentence) => setLookup({ word, sentence })}
                        />
                      </p>
                      {showTrans && (transMap[seg.text] || (isActive && translating)) && (
                        <p className="text-xs leading-relaxed text-amber-600 dark:text-amber-300 mt-1">
                          {transMap[seg.text] || 'Đang dịch...'}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {mode === 'dictation' && activeSegment && (
              <DictationPanel
                segment={activeSegment}
                totalSegments={segments.length}
                savedWords={savedWords}
                onReplay={handleReplay}
                onNext={() => playSegmentAt(Math.min(segments.length - 1, activeIdx + 1))}
                onScore={(score) => handleSaveScore('dictation', score)}
                onSelectWord={(word, sentence) => setLookup({ word, sentence })}
              />
            )}

            {mode === 'shadowing' && activeSegment && (
              <ShadowingPanel
                segment={activeSegment}
                savedWords={savedWords}
                onPlayOriginal={handleReplay}
                onPauseOriginal={() => playerRef.current?.pause()}
                onScore={(score) => handleSaveScore('shadowing', score)}
                onSelectWord={(word, sentence) => setLookup({ word, sentence })}
              />
            )}
          </div>
        </div>
      </div>

      {lookup && (() => {
        const lookupSeg = segments.find((s) => s.text === lookup.sentence) ?? activeSegment;
        return (
          <WordPopover
            word={lookup.word}
            sentence={lookup.sentence}
            videoId={video.id}
            timestampStart={lookupSeg?.start_sec}
            timestampEnd={lookupSeg?.end_sec}
            isSaved={savedWords.has(lookup.word.toLowerCase())}
            onClose={() => setLookup(null)}
            onSaved={(w) => {
              setSavedWords((prev) => new Set(prev).add(w.toLowerCase()));
              onVocabChanged();
            }}
          />
        );
      })()}
    </main>
  );
}
