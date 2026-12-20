import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { CheckCircle2, FileText, Flame, Loader2, Play, Plus, Trash2, Upload } from 'lucide-react';
import { api, type DailyQuestsResponse, type Video } from '../lib/api';

export function Home() {
  const navigate = useNavigate();
  const [videos, setVideos] = useState<Video[]>([]);
  const [loading, setLoading] = useState(true);
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [subtitleText, setSubtitleText] = useState('');
  const [showManualSub, setShowManualSub] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');
  const [quests, setQuests] = useState<DailyQuestsResponse | null>(null);

  const loadVideos = () => {
    api
      .getVideos()
      .then((res) => setVideos(res.videos))
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadVideos();
    api.getDailyQuests().then(setQuests).catch(() => {});
  }, []);

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim() || importing) return;
    setImporting(true);
    setError('');
    try {
      const res = await api.importVideo({
        url: url.trim(),
        title: title.trim() || undefined,
        subtitleText: subtitleText.trim() || undefined,
      });
      navigate(`/watch/${res.video.id}`);
    } catch (err) {
      const e2 = err as Error & { needsManualSubtitle?: boolean };
      setError(e2.message);
      if (e2.needsManualSubtitle) setShowManualSub(true);
    } finally {
      setImporting(false);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    file.text().then((txt) => {
      setSubtitleText(txt);
      setShowManualSub(true);
    });
  };

  const handleDelete = async (e: React.MouseEvent, id: number) => {
    e.preventDefault();
    e.stopPropagation();
    await api.deleteVideo(id);
    setVideos((prev) => prev.filter((v) => v.id !== id));
  };

  return (
    <main className="max-w-6xl mx-auto px-4 py-8 md:py-16 space-y-16">
      {quests && (
        <section className="card p-5 sm:p-7 flex flex-col lg:flex-row lg:items-center justify-between gap-5">
          <div className="flex items-center gap-3.5">
            <div className="w-11 h-11 rounded-[20%] bg-amber-500/15 text-amber-500 flex items-center justify-center shrink-0">
              <Flame className="w-5 h-5" />
            </div>
            <div>
              <p className="text-sm font-semibold tracking-tight">{quests.streak} ngày liên tiếp</p>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">Nhiệm vụ hôm nay để giữ chuỗi học</p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 flex-1 lg:max-w-2xl">
            {[
              { label: 'Từ mới', to: '/vocab', ...quests.quests.newWords },
              { label: 'Ôn tập SM-2', to: '/review', ...quests.quests.reviews },
              { label: 'Nghe / Nhại', to: '#library', ...quests.quests.practice },
            ].map((q) => {
              const ok = q.done >= q.target;
              const qPct = q.target > 0 ? Math.min(100, Math.round((q.done / q.target) * 100)) : 0;
              const inner = (
                <div
                  className={`rounded-2xl px-4 py-3 space-y-2 text-xs transition-colors duration-150 ${
                    ok
                      ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'card-inset hover:bg-neutral-200/80 dark:hover:bg-neutral-800'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium flex items-center gap-1.5">
                      {ok && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />}
                      {q.label}
                    </span>
                    <span className="font-mono font-semibold tabular-nums">
                      {Math.min(q.done, q.target)}/{q.target}
                    </span>
                  </div>
                  <div className="h-1 rounded-full bg-neutral-200/80 dark:bg-neutral-700/60 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${
                        ok ? 'bg-emerald-500' : 'bg-indigo-600 dark:bg-indigo-500'
                      }`}
                      style={{ width: `${qPct}%` }}
                    />
                  </div>
                </div>
              );
              return q.to.startsWith('#') ? (
                <a key={q.label} href={q.to}>
                  {inner}
                </a>
              ) : (
                <Link key={q.label} to={q.to}>
                  {inner}
                </Link>
              );
            })}
          </div>
        </section>
      )}

      <section className="max-w-3xl space-y-5">
        <p className="eyebrow">EchoLine Studio</p>
        <h1 className="page-title text-balance">
          Luyện nghe, chép chính tả &amp; nhại giọng
        </h1>
        <p className="body-copy max-w-2xl text-pretty">
          Dán link YouTube để tự lấy phụ đề, luyện từng câu với Dictation &amp; Shadowing, và bấm trực tiếp vào bất kỳ từ nào để tra nghĩa.
        </p>

        <form onSubmit={handleImport} className="space-y-3 pt-2">
          <div className="flex flex-col sm:flex-row gap-2 rounded-full p-1.5 card border border-neutral-200 dark:border-neutral-800 focus-within:border-indigo-600 transition-colors">
            <input
              type="text"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="Dán link YouTube (VD: https://youtu.be/...)"
              className="flex-1 rounded-full bg-transparent px-4 py-2 text-sm focus:outline-none placeholder:text-neutral-400 dark:placeholder:text-neutral-500"
            />
            <button
              type="submit"
              disabled={importing || !url.trim()}
              className="btn-primary px-6 py-2.5 shrink-0"
            >
              {importing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
              <span>Thêm video</span>
            </button>
          </div>

          <div className="flex items-center gap-3 text-xs pl-2">
            <button
              type="button"
              onClick={() => setShowManualSub((v) => !v)}
              className="link flex items-center gap-1"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>{showManualSub ? 'Ẩn nhập phụ đề thủ công' : 'Hoặc dán / tải file .srt, .vtt'}</span>
            </button>
          </div>

          {showManualSub && (
            <div className="card p-5 space-y-3">
              <div className="flex flex-col sm:flex-row gap-2 sm:items-center justify-between">
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Tiêu đề tùy chọn (để trống sẽ tự lấy từ YouTube)"
                  className="input flex-1 py-2"
                />
                <label className="btn-secondary cursor-pointer px-4 py-2 text-xs shrink-0">
                  <Upload className="w-3.5 h-3.5" />
                  <span>Chọn file .srt / .vtt</span>
                  <input type="file" accept=".srt,.vtt,.txt" onChange={handleFileUpload} className="hidden" />
                </label>
              </div>
              <textarea
                value={subtitleText}
                onChange={(e) => setSubtitleText(e.target.value)}
                rows={4}
                placeholder={'1\n00:00:01,000 --> 00:00:04,000\nHello world...'}
                className="textarea text-xs font-mono"
              />
            </div>
          )}

          {error && <p className="text-sm text-rose-500 pl-2">{error}</p>}
        </form>
      </section>

      <section id="library" className="space-y-6">
        <div className="flex items-center justify-between">
          <h2 className="section-title">
            Thư viện của bạn ({videos.length})
          </h2>
        </div>

        {loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {[1, 2, 3].map((n) => (
              <div
                key={n}
                className="card overflow-hidden animate-pulse"
              >
                <div className="aspect-video bg-neutral-200 dark:bg-neutral-800" />
                <div className="p-6 space-y-2">
                  <div className="h-4 bg-neutral-200 dark:bg-neutral-800 rounded-full w-3/4" />
                  <div className="h-3 bg-neutral-200 dark:bg-neutral-800 rounded-full w-1/3" />
                </div>
              </div>
            ))}
          </div>
        ) : videos.length === 0 ? (
          <div className="card border border-dashed border-neutral-300 dark:border-neutral-800 p-12 text-center body-copy">
            Chưa có video nào. Hãy dán một link YouTube ở phía trên để bắt đầu.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {videos.map((v, i) => {
              const total = v.segment_count ?? 0;
              const done = v.completed_count ?? 0;
              const pct = total > 0 ? Math.round((done / total) * 100) : 0;
              return (
                <Link
                  key={v.id}
                  to={`/watch/${v.id}`}
                  style={{ animationDelay: `${Math.min(i, 6) * 45}ms` }}
                  onClick={(e) => {
                    if (total === 0) e.preventDefault();
                  }}
                  className={`stagger-item group card overflow-hidden transition-transform duration-200 flex flex-col active:scale-[0.985] ${
                    total === 0
                      ? 'opacity-80 cursor-wait'
                      : 'hover:-translate-y-0.5'
                  }`}
                >
                  <div className="relative aspect-video bg-black overflow-hidden">
                    <img
                      src={v.thumbnail_url}
                      alt={v.title}
                      loading="lazy"
                      className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                    />
                    <div className="absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/55 to-transparent pointer-events-none" />
                    <div className="absolute inset-0 bg-black/0 group-hover:bg-black/25 transition-colors flex items-center justify-center">
                      <span className="w-12 h-12 rounded-full bg-[rgba(66,66,69,0.72)] backdrop-blur-md text-white flex items-center justify-center opacity-0 group-hover:opacity-100 scale-90 group-hover:scale-100 transition-all">
                        <Play className="w-5 h-5 fill-current ml-0.5" />
                      </span>
                    </div>
                    {done > 0 && (
                      <span className="absolute top-3 left-3 px-2.5 py-1 rounded-full bg-[rgba(66,66,69,0.72)] backdrop-blur-md text-white text-[11px] font-semibold tabular-nums">
                        {pct}%
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={(e) => handleDelete(e, v.id)}
                      aria-label={`Xóa ${v.title}`}
                      className="absolute top-3 right-3 p-2 rounded-full bg-[rgba(66,66,69,0.72)] backdrop-blur-md text-white opacity-0 group-hover:opacity-100 hover:bg-rose-600 transition-all"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="p-6 flex-1 flex flex-col justify-between gap-4">
                    <div>
                      <h3 className="font-semibold text-[17px] leading-snug tracking-[-0.015em] line-clamp-2 text-balance">{v.title}</h3>
                      <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1.5">
                        {v.channel} •{' '}
                        {total === 0 ? (
                          <span className="text-indigo-500 font-medium">Đang bóc ~20 câu đầu...</span>
                        ) : (
                          <>
                            {total} câu
                            {v.whisperStatus && v.whisperStatus.done < v.whisperStatus.total && (
                              <span className="text-indigo-500 font-medium">
                                {' '}• Whisper {v.whisperStatus.done}/{v.whisperStatus.total}
                              </span>
                            )}
                          </>
                        )}
                      </p>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex justify-between text-[11px] text-neutral-500 dark:text-neutral-400 tabular-nums">
                        <span>Tiến độ</span>
                        <span>{done}/{total} ({pct}%)</span>
                      </div>
                      <div className="h-1 rounded-full bg-neutral-200/80 dark:bg-neutral-800 overflow-hidden">
                        <div
                          className="h-full bg-indigo-600 rounded-full transition-all"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </section>
    </main>
  );
}
