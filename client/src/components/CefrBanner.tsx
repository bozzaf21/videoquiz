import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Award, ArrowRight, CheckCircle2, Clock, History, Sparkles, XCircle } from 'lucide-react';
import {
  placementApi,
  type PlacementHistoryAnswer,
  type PlacementHistoryItem,
  type PlacementMode,
  type PlacementSkill,
  type PlacementStatus,
} from '../lib/placementApi';

const SKILL_LABELS: Record<PlacementSkill, string> = {
  vocab: 'Từ vựng',
  grammar: 'Ngữ pháp',
  listening: 'Nghe',
  reading: 'Đọc',
};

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
  const [showCooldownNote, setShowCooldownNote] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [historyItems, setHistoryItems] = useState<PlacementHistoryItem[] | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [selectedSessionId, setSelectedSessionId] = useState<number | null>(null);
  const [detailAnswers, setDetailAnswers] = useState<PlacementHistoryAnswer[] | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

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

  const handleManualClick = () => {
    if (inCooldown && !showCooldownNote) {
      setShowCooldownNote(true);
      return;
    }
    navigate(`/placement?mode=${manualMode}`);
  };

  const handleToggleHistory = async () => {
    const next = !showHistory;
    setShowHistory(next);
    if (!next || historyItems !== null) return;
    setHistoryLoading(true);
    try {
      const items = await placementApi.getHistory();
      setHistoryItems(items);
    } catch {
      setHistoryItems([]);
    } finally {
      setHistoryLoading(false);
    }
  };

  const handleSelectSession = async (sessionId: number) => {
    if (selectedSessionId === sessionId) {
      setSelectedSessionId(null);
      setDetailAnswers(null);
      return;
    }
    setSelectedSessionId(sessionId);
    setDetailAnswers(null);
    setDetailLoading(true);
    try {
      const res = await placementApi.getHistoryDetail(sessionId);
      setDetailAnswers(res.answers);
    } catch {
      setDetailAnswers([]);
    } finally {
      setDetailLoading(false);
    }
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
          <div className="flex items-center gap-2 shrink-0">
            {hasAnchor && (
              <button
                type="button"
                onClick={() => void handleToggleHistory()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-neutral-200 dark:border-neutral-700 text-xs font-medium hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors"
              >
                <History className="w-3.5 h-3.5" />
                <span>Lịch sử</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleManualClick}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-neutral-200 dark:border-neutral-700 text-xs font-semibold hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors"
            >
              <span>{hasAnchor ? 'Kiểm tra lại' : 'Đo trình độ'}</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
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
              onClick={() => navigate(`/placement?mode=${trigger}`)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 transition-colors"
            >
              <span>{TRIGGER_COPY[trigger].cta}</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
      {showHistory && (
        <div className="rounded-2xl border border-neutral-200/80 dark:border-neutral-800 bg-neutral-50/70 dark:bg-neutral-950/60 p-3.5 space-y-2.5">
          {historyLoading ? (
            <p className="text-xs text-neutral-500">Đang tải lịch sử...</p>
          ) : !historyItems || historyItems.length === 0 ? (
            <p className="text-xs text-neutral-500">Chưa có bài kiểm tra hoàn tất.</p>
          ) : (
            <ul className="space-y-2">
              {historyItems.map((item) => {
                const isOpen = selectedSessionId === item.id;
                const dateStr = item.completed_at
                  ? new Date(item.completed_at * 1000).toLocaleDateString('vi-VN')
                  : '';
                return (
                  <li
                    key={item.id}
                    className="rounded-xl border border-neutral-200/80 dark:border-neutral-800 bg-white dark:bg-neutral-900 overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => void handleSelectSession(item.id)}
                      className="w-full px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-left hover:bg-neutral-50 dark:hover:bg-neutral-800/60 transition-colors"
                    >
                      <div className="flex items-center gap-2">
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-indigo-600 text-white tabular-nums">
                          {item.estimated_cefr} · {item.current_theta.toFixed(1)}
                        </span>
                        <span className="text-xs text-neutral-600 dark:text-neutral-300">
                          {item.question_count} câu
                        </span>
                        {dateStr && <span className="text-[11px] text-neutral-400">{dateStr}</span>}
                      </div>
                      <span className="text-[11px] font-medium text-indigo-600 dark:text-indigo-400">
                        {isOpen ? 'Ẩn chi tiết' : 'Xem lại'}
                      </span>
                    </button>
                    {isOpen && (
                      <div className="border-t border-neutral-200/70 dark:border-neutral-800 px-3 py-2.5 space-y-2 max-h-96 overflow-y-auto">
                        {detailLoading ? (
                          <p className="text-xs text-neutral-500">Đang tải chi tiết...</p>
                        ) : !detailAnswers || detailAnswers.length === 0 ? (
                          <p className="text-xs text-neutral-500">Không có dữ liệu câu trả lời.</p>
                        ) : (
                          detailAnswers.map((ans, idx) => (
                            <div
                              key={`${ans.question_id}-${idx}`}
                              className="rounded-lg border border-neutral-200/70 dark:border-neutral-800 p-2.5 text-xs space-y-1"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <p className="font-medium text-neutral-800 dark:text-neutral-200">
                                  <span className="text-neutral-400 mr-1">#{idx + 1}</span>
                                  <span className="text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded bg-neutral-100 dark:bg-neutral-800 text-neutral-500 dark:text-neutral-400 mr-1.5">
                                    {SKILL_LABELS[ans.skill] ?? ans.skill}
                                  </span>
                                  {ans.prompt_text}
                                </p>
                                {ans.is_correct ? (
                                  <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                                ) : (
                                  <XCircle className="w-4 h-4 text-rose-500 shrink-0" />
                                )}
                              </div>
                              <p className="text-[11px] text-neutral-600 dark:text-neutral-400">
                                Bạn chọn:{' '}
                                <span
                                  className={
                                    ans.is_correct
                                      ? 'font-semibold text-emerald-600 dark:text-emerald-400'
                                      : 'font-semibold text-rose-600 dark:text-rose-400'
                                  }
                                >
                                  {ans.user_answer || '(bỏ trống)'}
                                </span>
                                {!ans.is_correct && ans.correct_answer && (
                                  <>
                                    {' · '}Đáp án đúng:{' '}
                                    <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                                      {ans.correct_answer}
                                    </span>
                                  </>
                                )}
                              </p>
                              {ans.explanation && (
                                <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                                  {ans.explanation}
                                </p>
                              )}
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
