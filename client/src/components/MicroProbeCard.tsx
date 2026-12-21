import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Sparkles, XCircle } from 'lucide-react';
import {
  placementApi,
  type MicroProbeSubmitResponse,
  type PlacementQuestion,
} from '../lib/placementApi';

const OPTION_LABELS = ['A', 'B', 'C', 'D'];

export function MicroProbeCard() {
  const [question, setQuestion] = useState<PlacementQuestion | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<MicroProbeSubmitResponse | null>(null);
  const [error, setError] = useState('');
  const startedAtRef = useRef<number>(0);

  useEffect(() => {
    let cancelled = false;
    placementApi
      .getMicroProbe()
      .then((q) => {
        if (!cancelled && q) {
          setQuestion(q);
          startedAtRef.current = Date.now();
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  if (!question || dismissed) return null;

  const options = question.options ?? [];

  const handleSelect = async (opt: string) => {
    if (submitting || result) return;
    setSelected(opt);
    setSubmitting(true);
    setError('');
    try {
      const time_ms = Math.max(0, Date.now() - startedAtRef.current);
      const res = await placementApi.submitMicroProbe({
        question_id: question.id,
        answer: opt,
        time_ms,
      });
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không gửi được đáp án.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="rounded-2xl border border-neutral-800 bg-neutral-900 text-neutral-100 p-4 sm:p-5 text-left shadow-sm space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-indigo-300">
          <Sparkles className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
          <span>Câu hỏi nhanh 10 giây</span>
          {question.grammar_point && (
            <span className="px-2 py-0.5 rounded-full bg-neutral-800 text-neutral-300 font-medium text-[10px]">
              {question.grammar_point}
            </span>
          )}
        </div>
        {!result && (
          <button
            type="button"
            onClick={() => setDismissed(true)}
            className="text-xs text-neutral-400 hover:text-neutral-200 transition-colors"
          >
            Bỏ qua
          </button>
        )}
      </div>

      <p className="text-sm font-medium text-neutral-100 leading-relaxed">
        {question.prompt_text}
      </p>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {options.slice(0, 4).map((opt, idx) => {
          const isPicked = selected === opt;
          const isCorrectChoice = Boolean(result?.correct_answer && opt === result.correct_answer);
          let btnClass =
            'border-neutral-700 bg-neutral-800/80 text-neutral-200 hover:bg-neutral-800 hover:border-indigo-500/60';
          if (result) {
            if (isCorrectChoice || (isPicked && result.is_correct)) {
              btnClass = 'border-emerald-500/70 bg-emerald-950/60 text-emerald-200';
            } else if (isPicked && !result.is_correct) {
              btnClass = 'border-rose-500/70 bg-rose-950/60 text-rose-200';
            } else {
              btnClass = 'border-neutral-800 bg-neutral-900/60 text-neutral-500';
            }
          } else if (isPicked && submitting) {
            btnClass = 'border-indigo-500 bg-indigo-950/50 text-indigo-200';
          }

          return (
            <button
              key={`${idx}-${opt}`}
              type="button"
              disabled={submitting || Boolean(result)}
              onClick={() => void handleSelect(opt)}
              className={`flex items-center gap-2.5 px-3 py-2 rounded-xl border text-left text-xs sm:text-sm transition-colors disabled:cursor-default ${btnClass}`}
            >
              <span className="inline-flex items-center justify-center w-5 h-5 rounded-md bg-neutral-950/60 text-[11px] font-bold shrink-0">
                {OPTION_LABELS[idx] ?? idx + 1}
              </span>
              <span className="leading-snug">{opt}</span>
            </button>
          );
        })}
      </div>

      {error && <p className="text-xs text-rose-400">{error}</p>}

      {result && (
        <div className="rounded-xl border border-neutral-800 bg-neutral-950/70 p-3 flex flex-col sm:flex-row sm:items-start justify-between gap-2.5">
          <div className="space-y-1 text-xs">
            <p
              className={`inline-flex items-center gap-1.5 font-semibold ${
                result.is_correct ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {result.is_correct ? (
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <XCircle className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{result.is_correct ? 'Chính xác!' : 'Chưa chính xác'}</span>
            </p>
            {!result.is_correct && result.correct_answer && (
              <p className="text-neutral-300">
                Đáp án đúng: <strong className="text-emerald-300">{result.correct_answer}</strong>
              </p>
            )}
            {result.explanation && (
              <p className="text-neutral-400 leading-relaxed">{result.explanation}</p>
            )}
          </div>
          <button
            type="button"
            onClick={() => setDismissed(true)}
            className="self-end sm:self-start px-3 py-1 rounded-lg border border-neutral-700 text-xs font-medium text-neutral-300 hover:bg-neutral-800 transition-colors shrink-0"
          >
            Ẩn
          </button>
        </div>
      )}
    </section>
  );
}
