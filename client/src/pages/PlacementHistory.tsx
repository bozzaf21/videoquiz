import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, BookmarkPlus, CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { api } from '../lib/api';
import { CefrStatusWindow } from '../components/CefrStatusWindow';
import {
  placementApi,
  type PlacementHistoryAnswer,
  type PlacementHistoryItem,
  type PlacementSkill,
} from '../lib/placementApi';

const SKILL_LABELS: Record<PlacementSkill, string> = {
  vocab: 'Từ vựng',
  grammar: 'Ngữ pháp',
  listening: 'Nghe',
  reading: 'Đọc',
};

const MODE_LABELS: Record<string, string> = {
  baseline: 'Đánh giá ban đầu',
  mini: 'Kiểm tra nhanh',
  full: 'Đánh giá lại',
};

type AnswerFilter = 'all' | 'wrong' | 'correct';

export function PlacementHistory() {
  const [sessions, setSessions] = useState<PlacementHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [answers, setAnswers] = useState<PlacementHistoryAnswer[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [filter, setFilter] = useState<AnswerFilter>('all');
  const [savedWords, setSavedWords] = useState<Record<string, boolean>>({});

  useEffect(() => {
    placementApi
      .getHistory()
      .then((items) => {
        setSessions(items);
        if (items.length > 0) {
          setSelectedId(items[0].id);
        }
      })
      .catch(() => setSessions([]))
      .finally(() => setLoading(false));

    api
      .getVocab()
      .then((res) => {
        const map: Record<string, boolean> = {};
        for (const item of res.items ?? []) {
          const key = item.word.trim().toLowerCase();
          if (key) map[key] = true;
        }
        setSavedWords(map);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (selectedId === null) {
      setAnswers([]);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    placementApi
      .getHistoryDetail(selectedId)
      .then((res) => {
        if (!cancelled) setAnswers(res.answers);
      })
      .catch(() => {
        if (!cancelled) setAnswers([]);
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  const handleSaveWord = async (ans: PlacementHistoryAnswer) => {
    const word = ans.target_word?.trim();
    const key = word?.toLowerCase();
    if (!word || !key || savedWords[key]) return;
    try {
      await api.saveVocab({
        word,
        vi_meaning: ans.explanation || '',
        example_sentence: ans.prompt_text,
      });
      setSavedWords((prev) => ({ ...prev, [key]: true }));
    } catch {
      // ignore save errors here
    }
  };

  const selected = sessions.find((s) => s.id === selectedId) ?? null;
  const wrongCount = answers.filter((a) => !a.is_correct).length;
  const correctCount = answers.length - wrongCount;
  const filtered =
    filter === 'wrong'
      ? answers.filter((a) => !a.is_correct)
      : filter === 'correct'
        ? answers.filter((a) => a.is_correct)
        : answers;

  return (
    <main className="max-w-5xl mx-auto px-4 py-6 md:py-10 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-500 hover:text-neutral-900 dark:hover:text-white transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Trang chủ</span>
          </Link>
          <h1 className="text-2xl font-bold tracking-tight">Lịch sử đánh giá CEFR</h1>
        </div>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-16 text-neutral-500 text-sm gap-2">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Đang tải lịch sử...</span>
        </div>
      ) : sessions.length === 0 ? (
        <div className="rounded-3xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-8 text-center space-y-3">
          <p className="text-sm text-neutral-500">Chưa có bài kiểm tra CEFR nào hoàn tất.</p>
          <Link
            to="/placement?mode=baseline"
            className="inline-flex items-center px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 transition-colors"
          >
            Bắt đầu đo trình độ
          </Link>
        </div>
      ) : (
        <div className="space-y-6">
          <CefrStatusWindow sessions={sessions} />

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 items-start">
          <aside className="space-y-2">
            {sessions.map((s) => {
              const active = s.id === selectedId;
              const dateStr = s.completed_at
                ? new Date(s.completed_at * 1000).toLocaleDateString('vi-VN')
                : '';
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(s.id);
                    setFilter('all');
                  }}
                  className={`w-full text-left rounded-2xl border p-3.5 transition-colors space-y-2 ${
                    active
                      ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/35'
                      : 'border-neutral-200/80 dark:border-neutral-800 bg-white dark:bg-neutral-900 hover:bg-neutral-50 dark:hover:bg-neutral-800/60'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-indigo-600 text-white tabular-nums">
                      {s.estimated_cefr} · {s.current_theta.toFixed(1)}
                    </span>
                    {dateStr && <span className="text-[11px] text-neutral-400">{dateStr}</span>}
                  </div>
                  <div className="flex items-center justify-between text-xs text-neutral-600 dark:text-neutral-300">
                    <span>{MODE_LABELS[s.mode] ?? s.mode}</span>
                    <span>{s.question_count} câu</span>
                  </div>
                </button>
              );
            })}
          </aside>

          <section className="lg:col-span-2 rounded-3xl border border-neutral-200/80 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4 sm:p-5 space-y-4">
            {selected && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-200/70 dark:border-neutral-800 pb-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-indigo-600 text-white tabular-nums">
                    {selected.estimated_cefr} · {selected.current_theta.toFixed(1)}
                  </span>
                  <span className="text-xs text-neutral-500">
                    {correctCount}/{answers.length} câu đúng
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  {(
                    [
                      ['all', `Tất cả (${answers.length})`],
                      ['wrong', `Sai (${wrongCount})`],
                      ['correct', `Đúng (${correctCount})`],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setFilter(key)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                        filter === key
                          ? 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-900'
                          : 'text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {detailLoading ? (
              <div className="flex items-center justify-center py-10 text-neutral-500 text-xs gap-2">
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Đang tải chi tiết...</span>
              </div>
            ) : filtered.length === 0 ? (
              <p className="text-xs text-neutral-500 py-6 text-center">Không có câu hỏi nào.</p>
            ) : (
              <div className="space-y-3">
                {filtered.map((ans, idx) => (
                  <article
                    key={`${ans.question_id}-${idx}`}
                    className="rounded-2xl border border-neutral-200/80 dark:border-neutral-800 p-3.5 text-sm space-y-1.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="font-medium text-neutral-900 dark:text-neutral-100 leading-snug">
                        <span className="text-xs text-neutral-400 mr-1.5">#{idx + 1}</span>
                        <span className="text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded bg-neutral-100 dark:bg-neutral-800 text-neutral-500 dark:text-neutral-400 mr-2">
                          {SKILL_LABELS[ans.skill] ?? ans.skill}
                        </span>
                        {ans.prompt_text}
                      </p>
                      {ans.is_correct ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                      ) : (
                        <XCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                      )}
                    </div>
                    <p className="text-xs text-neutral-600 dark:text-neutral-400">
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
                      <p className="text-xs text-neutral-500 dark:text-neutral-400">{ans.explanation}</p>
                    )}
                    {!ans.is_correct && ans.target_word && (() => {
                      const isSaved = Boolean(savedWords[ans.target_word.trim().toLowerCase()]);
                      return (
                        <button
                          type="button"
                          onClick={() => void handleSaveWord(ans)}
                          disabled={isSaved}
                          className="mt-1 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-neutral-200 dark:border-neutral-700 text-[11px] font-medium hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-60 transition-colors"
                        >
                          <BookmarkPlus className="w-3.5 h-3.5" />
                          <span>
                            {isSaved ? `Đã lưu "${ans.target_word}"` : `Lưu từ "${ans.target_word}"`}
                          </span>
                        </button>
                      );
                    })()}
                  </article>
                ))}
              </div>
            )}
          </section>
        </div>
        </div>
      )}
    </main>
  );
}
