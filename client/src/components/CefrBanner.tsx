import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Award, ArrowRight, Clock, Sparkles } from 'lucide-react';
import { placementApi, type PlacementMode, type PlacementStatus } from '../lib/placementApi';

const TRIGGER_COPY: Record<PlacementMode, { title: string; desc: string; cta: string }> = {
  baseline: {
    title: 'Đo trình độ CEFR ban đầu',
    desc: 'Chỉ 12–20 câu thích ứng để xác định chính xác mức A1–C2 cho 4 kỹ năng.',
    cta: 'Làm bài ngay',
  },
  mini: {
    title: 'Có dấu hiệu tiến bộ rõ rệt!',
    desc: 'Làm bài kiểm tra nhanh 8–10 câu để cập nhật mốc CEFR mới của bạn.',
    cta: 'Làm bài ngay',
  },
  full: {
    title: 'Đến lúc tái đánh giá định kỳ',
    desc: 'Cập nhật lại hồ sơ năng lực 4 kỹ năng để EchoLine gợi ý nội dung sát hơn.',
    cta: 'Làm bài ngay',
  },
};

export function CefrBanner() {
  const navigate = useNavigate();
  const [status, setStatus] = useState<PlacementStatus | null>(null);
  const [snoozing, setSnoozing] = useState(false);
  const [showCooldownNote, setShowCooldownNote] = useState(false);

  useEffect(() => {
    placementApi
      .getStatus()
      .then(setStatus)
      .catch(() => {});
  }, []);

  if (!status) return null;

  const hasAnchor = Boolean(status.anchor_cefr && status.anchor_theta !== null);
  const badgeLabel = hasAnchor
    ? `${status.anchor_cefr} · ${status.anchor_theta!.toFixed(1)}`
    : 'Chưa đo';
  const inCooldown = status.days_since_last !== null && status.days_since_last < 14;
  const trigger = status.trigger !== 'none' ? status.trigger : null;
  const manualMode: PlacementMode = hasAnchor ? 'full' : 'baseline';

  const handleSnooze = async () => {
    if (snoozing) return;
    setSnoozing(true);
    try {
      await placementApi.snooze(7);
      setStatus((prev) => (prev ? { ...prev, trigger: 'none' } : prev));
    } catch {
      // keep banner visible if snooze fails
    } finally {
      setSnoozing(false);
    }
  };

  const handleManualClick = () => {
    if (inCooldown && !showCooldownNote) {
      setShowCooldownNote(true);
      return;
    }
    navigate(`/placement?mode=${manualMode}`);
  };

  return (
    <section className="rounded-3xl border border-neutral-200/80 dark:border-neutral-800/80 bg-white/85 dark:bg-neutral-900/80 backdrop-blur-md p-4 sm:p-5 shadow-sm space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
            <Award className="w-5 h-5" />
          </div>
          <div>
            <p className="text-xs text-neutral-500 dark:text-neutral-400">Trình độ CEFR hiện tại</p>
            <div className="flex flex-wrap items-center gap-2 mt-0.5">
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-indigo-600 text-white tabular-nums">
                {badgeLabel}
              </span>
              {hasAnchor && status.is_stale && (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                  ước lượng cũ
                </span>
              )}
              {status.days_since_last !== null && (
                <span className="text-[11px] text-neutral-500 dark:text-neutral-400">
                  Đo cách đây {status.days_since_last} ngày
                </span>
              )}
            </div>
          </div>
        </div>

        {!trigger && (
          <button
            type="button"
            onClick={handleManualClick}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-neutral-200 dark:border-neutral-700 text-xs font-semibold hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors"
          >
            <span>{hasAnchor ? 'Kiểm tra lại' : 'Đo trình độ'}</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {!trigger && showCooldownNote && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200/80 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-300">
          <span className="flex items-center gap-2">
            <Clock className="w-3.5 h-3.5 shrink-0" />
            Bạn vừa làm bài trong 14 ngày gần đây — kết quả có thể chưa thay đổi nhiều.
          </span>
          <button
            type="button"
            onClick={() => navigate(`/placement?mode=${manualMode}`)}
            className="font-semibold underline hover:opacity-80 shrink-0"
          >
            Vẫn làm bài
          </button>
        </div>
      )}

      {trigger && (
        <div className="rounded-2xl border border-indigo-200/80 dark:border-indigo-900/60 bg-indigo-50/70 dark:bg-indigo-950/35 p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5">
            <p className="text-sm font-semibold text-indigo-900 dark:text-indigo-200 flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
              {TRIGGER_COPY[trigger].title}
            </p>
            <p className="text-xs text-indigo-700/85 dark:text-indigo-300/80">
              {TRIGGER_COPY[trigger].desc}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleSnooze()}
              disabled={snoozing}
              className="px-3 py-2 rounded-xl border border-indigo-200 dark:border-indigo-800 text-xs font-medium text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100/70 dark:hover:bg-indigo-900/40 disabled:opacity-50 transition-colors"
            >
              Để sau (7 ngày)
            </button>
            <button
              type="button"
              onClick={() => navigate(`/placement?mode=${trigger}`)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 transition-colors"
            >
              <span>{TRIGGER_COPY[trigger].cta}</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
