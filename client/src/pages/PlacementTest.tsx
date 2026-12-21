import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Award,
  BookmarkCheck,
  BookmarkPlus,
  BookOpenText,
  CheckCircle2,
  Loader2,
  Volume2,
  XCircle,
} from 'lucide-react';
import { api } from '../lib/api';
import { compareSentence, type DiffToken } from '../lib/diff';
import { evaluateDictationRating } from '../lib/grading';
import {
  getPlacementAudioUrl,
  placementApi,
  type PlacementAnswerResponse,
  type PlacementMode,
  type PlacementProgress,
  type PlacementQuestion,
  type PlacementSkill,
  type PlacementSummary,
} from '../lib/placementApi';

const MAX_AUDIO_PLAYS = 2;

const SKILL_LABELS: Record<PlacementSkill, string> = {
  vocab: 'Từ vựng',
  grammar: 'Ngữ pháp',
  listening: 'Nghe hiểu',
  reading: 'Đọc hiểu',
};

const SKILL_ORDER: PlacementSkill[] = ['vocab', 'grammar', 'listening', 'reading'];

function parseMode(raw: string | null): PlacementMode {
  if (raw === 'mini' || raw === 'full' || raw === 'baseline') return raw;
  return 'baseline';
}

function skillScoreToPercent(value: number | null | undefined): number {
  if (value === null || value === undefined || Number.isNaN(value)) return 0;
  // Support either 0..100 percentages or 1..6 CEFR theta scale
  if (value > 6) return Math.max(0, Math.min(100, Math.round(value)));
  return Math.max(0, Math.min(100, Math.round((value / 6) * 100)));
}

function formatSkillValue(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  return value > 6 ? `${Math.round(value)}%` : value.toFixed(1);
}

interface PlacementTestProps {
  onVocabChanged: () => void;
}

export function PlacementTest({ onVocabChanged }: PlacementTestProps) {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const mode = parseMode(searchParams.get('mode'));

  const [sessionId, setSessionId] = useState<number | null>(null);
  const [question, setQuestion] = useState<PlacementQuestion | null>(null);
  const [progress, setProgress] = useState<PlacementProgress>({ current: 1, total: mode === 'mini' ? 10 : 20 });
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const [selectedOption, setSelectedOption] = useState<string>('');
  const [dictationInput, setDictationInput] = useState('');
  const [diffTokens, setDiffTokens] = useState<DiffToken[] | null>(null);
  const [playsUsed, setPlaysUsed] = useState(0);
  const [audioError, setAudioError] = useState('');
  const [audioBlobUrl, setAudioBlobUrl] = useState<string | null>(null);
  const [audioLoading, setAudioLoading] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const questionStartRef = useRef<number>(Date.now());

  const [feedback, setFeedback] = useState<PlacementAnswerResponse | null>(null);
  const [summary, setSummary] = useState<PlacementSummary | null>(null);
  const [savedWords, setSavedWords] = useState<Set<string>>(new Set());
  const [savingWord, setSavingWord] = useState<string | null>(null);

  const startSession = useCallback(() => {
    setLoading(true);
    setError('');
    setSummary(null);
    setFeedback(null);
    setSelectedOption('');
    setDictationInput('');
    setDiffTokens(null);
    setPlaysUsed(0);
    setAudioError('');
    placementApi
      .start(mode)
      .then((res) => {
        setSessionId(res.session_id);
        setQuestion(res.question);
        setProgress(res.progress);
        questionStartRef.current = Date.now();
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Không thể bắt đầu bài đánh giá.');
      })
      .finally(() => setLoading(false));
  }, [mode]);

  useEffect(() => {
    startSession();
  }, [startSession]);

  useEffect(() => {
    if (!question || question.question_type !== 'dictation') {
      setAudioBlobUrl(null);
      setAudioLoading(false);
      return;
    }
    const rawUrl = question.audio_url || getPlacementAudioUrl(question.id);
    let cancelled = false;
    let objectUrl: string | null = null;
    setAudioLoading(true);
    setAudioError('');
    setAudioBlobUrl(null);

    fetch(rawUrl, { credentials: 'same-origin' })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.blob();
      })
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setAudioBlobUrl(objectUrl);
      })
      .catch(() => {
        if (!cancelled) setAudioError('Không tải được file âm thanh.');
      })
      .finally(() => {
        if (!cancelled) setAudioLoading(false);
      });

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [question?.id, question?.question_type, question?.audio_url]);

  const handlePlayAudio = () => {
    if (!question || playsUsed >= MAX_AUDIO_PLAYS || audioLoading || !audioBlobUrl) return;
    setAudioError('');
    const el = audioRef.current;
    if (!el) return;
    el.pause();
    el.currentTime = 0;
    void el
      .play()
      .then(() => setPlaysUsed((n) => n + 1))
      .catch(() => setAudioError('Không phát được file âm thanh.'));
  };

  const handleSubmit = async (answerValue?: string) => {
    if (!question || sessionId === null || submitting || feedback) return;
    const isDictation = question.question_type === 'dictation';
    const finalAnswer = isDictation ? dictationInput.trim() : (answerValue ?? selectedOption);
    if (!finalAnswer) return;

    const timeMs = Math.max(0, Date.now() - questionStartRef.current);
    let accuracy: number | undefined;
    if (isDictation) {
      const grade = evaluateDictationRating(question.prompt_text, finalAnswer, {
        replays: Math.max(1, playsUsed),
        responseTimeMs: timeMs,
      });
      accuracy = Number(grade.accuracy.toFixed(4));
      setDiffTokens(compareSentence(question.prompt_text, finalAnswer).tokens);
    }

    setSubmitting(true);
    setError('');
    try {
      const res = await placementApi.answer(sessionId, {
        question_id: question.id,
        answer: finalAnswer,
        time_ms: timeMs,
        accuracy,
      });
      setFeedback(res);
      if (res.progress) setProgress(res.progress);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không gửi được câu trả lời.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleNext = () => {
    if (!feedback) return;
    if (feedback.finished && feedback.summary) {
      setSummary(feedback.summary);
      setQuestion(null);
      setFeedback(null);
      return;
    }
    if (feedback.next_question) {
      setQuestion(feedback.next_question);
      setFeedback(null);
      setSelectedOption('');
      setDictationInput('');
      setDiffTokens(null);
      setPlaysUsed(0);
      setAudioError('');
      questionStartRef.current = Date.now();
    }
  };

  const handleSaveWord = async (word: string, example?: string) => {
    const clean = word.trim();
    if (!clean || savedWords.has(clean.toLowerCase()) || savingWord === clean) return;
    setSavingWord(clean);
    try {
      await api.saveVocab({ word: clean, example_sentence: example ?? '' });
      setSavedWords((prev) => new Set(prev).add(clean.toLowerCase()));
      onVocabChanged();
    } catch {
      // ignore duplicate or network error
    } finally {
      setSavingWord(null);
    }
  };

  const totalQuestions = progress.total ?? progress.max_questions ?? (mode === 'mini' ? 10 : 20);
  const progressPct = totalQuestions > 0 ? Math.min(100, Math.round((progress.current / totalQuestions) * 100)) : 0;

  if (loading) {
    return (
      <main className="max-w-2xl mx-auto px-4 py-16 text-center space-y-3">
        <Loader2 className="w-7 h-7 animate-spin mx-auto text-indigo-600" />
        <p className="text-sm text-neutral-500 dark:text-neutral-400">Đang chuẩn bị bài đánh giá CEFR...</p>
      </main>
    );
  }

  if (error && !question && !summary) {
    return (
      <main className="max-w-xl mx-auto px-4 py-16 text-center space-y-4">
        <p className="text-sm text-rose-500">{error}</p>
        <div className="flex items-center justify-center gap-3">
          <Link
            to="/"
            className="px-4 py-2 rounded-xl border border-neutral-200 dark:border-neutral-800 text-xs font-semibold hover:bg-neutral-100 dark:hover:bg-neutral-800"
          >
            Về trang chủ
          </Link>
          <button
            type="button"
            onClick={startSession}
            className="px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700"
          >
            Thử lại
          </button>
        </div>
      </main>
    );
  }

  if (summary) {
    const delta = summary.delta ?? (summary.previous_theta !== null && summary.previous_theta !== undefined ? summary.theta - summary.previous_theta : null);
    const wrongItems = summary.wrong_answers ?? [];

    return (
      <main className="max-w-3xl mx-auto px-4 py-8 md:py-12 space-y-6">
        <section className="rounded-3xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-6 sm:p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center mx-auto">
            <Award className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <p className="text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
              Kết quả đánh giá trình độ
            </p>
            <div className="flex items-center justify-center gap-3">
              <span className="text-4xl font-extrabold tracking-tight text-indigo-600 dark:text-indigo-400">
                {summary.cefr}
              </span>
              <span className="text-lg font-mono font-semibold text-neutral-600 dark:text-neutral-300 tabular-nums">
                {summary.theta.toFixed(1)}
              </span>
            </div>
            {delta !== null && (
              <p
                className={`text-xs font-semibold tabular-nums ${
                  delta > 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : delta < 0
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-neutral-500'
                }`}
              >
                {delta > 0 ? `+${delta.toFixed(2)}` : delta.toFixed(2)} so với mốc Anchor trước
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => navigate(`/reading?level=${summary.cefr}`)}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 transition-colors"
            >
              <BookOpenText className="w-4 h-4" />
              <span>Tạo bài đọc mức vừa đo ({summary.cefr})</span>
            </button>
            <Link
              to="/"
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-700 text-xs font-semibold hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors"
            >
              Về trang chủ
            </Link>
          </div>
        </section>

        <section className="rounded-3xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-5 sm:p-6 space-y-4">
          <h2 className="text-sm font-bold">Điểm 4 kỹ năng</h2>
          <div className="space-y-3">
            {SKILL_ORDER.map((skill) => {
              const raw = summary.skill_scores?.[skill];
              const pct = skillScoreToPercent(raw);
              return (
                <div key={skill} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-neutral-700 dark:text-neutral-300">
                      {SKILL_LABELS[skill]}
                    </span>
                    <span className="font-mono font-semibold tabular-nums text-neutral-500 dark:text-neutral-400">
                      {formatSkillValue(raw)}
                    </span>
                  </div>
                  <div className="h-2.5 rounded-full bg-neutral-100 dark:bg-neutral-800 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-indigo-600 dark:bg-indigo-500 transition-all duration-500"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {wrongItems.length > 0 && (
          <section className="rounded-3xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-5 sm:p-6 space-y-4">
            <h2 className="text-sm font-bold">Câu làm sai ({wrongItems.length})</h2>
            <div className="space-y-3">
              {wrongItems.map((item) => {
                const candidateWord = item.target_word?.trim() || item.correct_answer?.trim() || '';
                const canSave = candidateWord.length > 0 && candidateWord.split(/\s+/).length <= 3;
                const isSaved = canSave && savedWords.has(candidateWord.toLowerCase());
                return (
                  <div
                    key={item.question_id}
                    className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50/70 dark:bg-neutral-950/40 p-4 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                        {SKILL_LABELS[item.skill]}
                      </span>
                      {canSave && (
                        <button
                          type="button"
                          onClick={() => void handleSaveWord(candidateWord, item.prompt_text)}
                          disabled={isSaved || savingWord === candidateWord}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors ${
                            isSaved
                              ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                              : 'border border-neutral-200 dark:border-neutral-700 hover:bg-neutral-100 dark:hover:bg-neutral-800'
                          }`}
                        >
                          {isSaved ? (
                            <BookmarkCheck className="w-3.5 h-3.5" />
                          ) : (
                            <BookmarkPlus className="w-3.5 h-3.5" />
                          )}
                          <span>{isSaved ? 'Đã lưu' : 'Lưu từ vào sổ từ'}</span>
                        </button>
                      )}
                    </div>
                    <p className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
                      {item.prompt_text}
                    </p>
                    <div className="text-xs space-y-0.5">
                      <p className="text-rose-600 dark:text-rose-400">
                        Bạn chọn: <span className="font-medium">{item.user_answer || '(bỏ trống)'}</span>
                      </p>
                      {item.correct_answer && (
                        <p className="text-emerald-600 dark:text-emerald-400">
                          Đáp án đúng: <span className="font-semibold">{item.correct_answer}</span>
                        </p>
                      )}
                    </div>
                    {item.explanation && (
                      <p className="text-xs text-neutral-600 dark:text-neutral-400 pt-1">{item.explanation}</p>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </main>
    );
  }

  if (!question) return null;

  const isDictation = question.question_type === 'dictation';
  const playsLeft = Math.max(0, MAX_AUDIO_PLAYS - playsUsed);

  return (
    <main className="max-w-2xl mx-auto px-4 py-8 md:py-12 space-y-6">
      <div className="space-y-3">
        <div className="flex items-center justify-between text-xs text-neutral-500 dark:text-neutral-400">
          <Link to="/" className="inline-flex items-center gap-1 hover:text-neutral-900 dark:hover:text-white">
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Thoát</span>
          </Link>
          <span className="font-mono font-semibold tabular-nums">
            Câu {progress.current} / {totalQuestions}
          </span>
        </div>
        <div className="h-2 rounded-full bg-neutral-200 dark:bg-neutral-800 overflow-hidden">
          <div
            className="h-full rounded-full bg-indigo-600 dark:bg-indigo-500 transition-all duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>

      <section className="rounded-3xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-5 sm:p-7 space-y-5 shadow-sm">
        <div className="flex items-center justify-between gap-2">
          <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
            {SKILL_LABELS[question.skill]}
          </span>
          {isDictation && (
            <span className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400 tabular-nums">
              Còn {playsLeft}/{MAX_AUDIO_PLAYS} lượt nghe
            </span>
          )}
        </div>

        {question.passage && (
          <div className="rounded-2xl border border-neutral-200/80 dark:border-neutral-800 bg-neutral-50/70 dark:bg-neutral-950/50 p-4 text-sm leading-relaxed text-neutral-800 dark:text-neutral-200">
            {question.passage}
          </div>
        )}

        {isDictation ? (
          <div className="space-y-4">
            <p className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
              Nghe và chép lại chính xác câu bạn nghe được:
            </p>
            <audio key={audioBlobUrl ?? 'none'} ref={audioRef} src={audioBlobUrl ?? undefined} preload="auto" />
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={handlePlayAudio}
                disabled={playsUsed >= MAX_AUDIO_PLAYS || audioLoading || !audioBlobUrl}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 text-sm font-semibold hover:opacity-90 disabled:opacity-40 transition-opacity"
              >
                <Volume2 className="w-4 h-4" />
                <span>
                  {audioLoading
                    ? 'Đang tải âm thanh...'
                    : playsUsed === 0
                      ? 'Nghe câu hỏi'
                      : 'Nghe lại'}
                </span>
              </button>
              {audioError && <span className="text-xs text-rose-500">{audioError}</span>}
            </div>
            <textarea
              value={dictationInput}
              onChange={(e) => setDictationInput(e.target.value)}
              disabled={Boolean(feedback)}
              rows={3}
              placeholder="Gõ lại câu bạn nghe được..."
              className="w-full rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/60"
            />
            {!feedback && (
              <button
                type="button"
                onClick={() => void handleSubmit()}
                disabled={submitting || !dictationInput.trim()}
                className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-40 transition-colors"
              >
                {submitting ? 'Đang chấm...' : 'Kiểm tra đáp án'}
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <h1 className="text-base sm:text-lg font-semibold leading-snug text-neutral-900 dark:text-white">
              {question.prompt_text}
            </h1>
            <div className="grid grid-cols-1 gap-2.5">
              {(question.options ?? []).map((opt, idx) => {
                const isSelected = selectedOption === opt;
                const isCorrectOpt = feedback?.correct_answer === opt;
                const showWrong = feedback && isSelected && !feedback.is_correct;
                const showCorrect = feedback && (isCorrectOpt || (isSelected && feedback.is_correct));
                return (
                  <button
                    key={`${idx}-${opt}`}
                    type="button"
                    disabled={Boolean(feedback) || submitting}
                    onClick={() => {
                      setSelectedOption(opt);
                      void handleSubmit(opt);
                    }}
                    className={`w-full text-left px-4 py-3 rounded-2xl border text-sm transition-all flex items-center gap-3 ${
                      showCorrect
                        ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 font-semibold'
                        : showWrong
                          ? 'border-rose-500 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200'
                          : isSelected
                            ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/40'
                            : 'border-neutral-200 dark:border-neutral-800 hover:border-indigo-400 dark:hover:border-indigo-600 hover:bg-neutral-50 dark:hover:bg-neutral-800/50'
                    }`}
                  >
                    <span className="w-6 h-6 rounded-lg bg-neutral-100 dark:bg-neutral-800 text-xs font-bold flex items-center justify-center shrink-0">
                      {String.fromCharCode(65 + idx)}
                    </span>
                    <span className="flex-1">{opt}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {error && <p className="text-xs text-rose-500">{error}</p>}

        {feedback && (
          <div
            className={`rounded-2xl border p-4 space-y-2.5 ${
              feedback.is_correct
                ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30'
                : 'border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30'
            }`}
          >
            <div className="flex items-center gap-2 text-sm font-bold">
              {feedback.is_correct ? (
                <>
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span className="text-emerald-800 dark:text-emerald-200">Chính xác!</span>
                </>
              ) : (
                <>
                  <XCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
                  <span className="text-rose-800 dark:text-rose-200">Chưa chính xác</span>
                </>
              )}
            </div>

            {diffTokens && (
              <p className="text-sm leading-relaxed flex flex-wrap gap-1.5">
                {diffTokens.map((t, i) => (
                  <span
                    key={`${i}-${t.word}`}
                    className={
                      t.status === 'correct'
                        ? 'text-emerald-700 dark:text-emerald-300 font-medium'
                        : t.status === 'wrong'
                          ? 'text-rose-700 dark:text-rose-300 underline decoration-wavy font-medium'
                          : 'text-neutral-400 line-through'
                    }
                  >
                    {t.word}
                  </span>
                ))}
              </p>
            )}

            {!feedback.is_correct && feedback.correct_answer && !isDictation && (
              <p className="text-xs text-neutral-700 dark:text-neutral-300">
                Đáp án đúng: <span className="font-semibold">{feedback.correct_answer}</span>
              </p>
            )}

            {feedback.explanation && (
              <p className="text-xs text-neutral-600 dark:text-neutral-400">{feedback.explanation}</p>
            )}

            <div className="pt-1">
              <button
                type="button"
                onClick={handleNext}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 text-xs font-semibold hover:opacity-90 transition-opacity"
              >
                <span>{feedback.finished ? 'Xem kết quả' : 'Câu tiếp theo'}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </section>
    </main>
  );
}
