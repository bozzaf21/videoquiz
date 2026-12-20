import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, Eye, EyeOff, Lightbulb, RotateCcw } from 'lucide-react';
import { compareSentence, getNextHint, type DiffToken, type HintInfo } from '../lib/diff';
import { api, type Segment } from '../lib/api';

interface DictationPanelProps {
  segment: Segment;
  totalSegments: number;
  savedWords: Set<string>;
  onReplay: () => void;
  onNext: () => void;
  onScore: (score: number) => void;
  onSelectWord: (word: string, sentence: string) => void;
}

export function DictationPanel({
  segment,
  totalSegments,
  savedWords,
  onReplay,
  onNext,
  onScore,
  onSelectWord,
}: DictationPanelProps) {
  const [input, setInput] = useState('');
  const [result, setResult] = useState<{ tokens: DiffToken[]; score: number } | null>(null);
  const [showAnswer, setShowAnswer] = useState(false);
  const [hint, setHint] = useState<(HintInfo & { full: boolean }) | null>(null);
  const [translation, setTranslation] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setInput('');
    setResult(null);
    setShowAnswer(false);
    setHint(null);
    setTranslation('');
    inputRef.current?.focus();
  }, [segment.idx]);

  useEffect(() => {
    if (!result && !showAnswer) return;
    const text = segment.text.trim();
    if (!text) return;
    let cancelled = false;
    api
      .translateSentence(text, 'gemini')
      .then((res) => {
        if (!cancelled && res.translation) setTranslation(res.translation);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [result, showAnswer, segment.text]);

  const handleCheck = () => {
    const res = compareSentence(segment.text, input);
    setResult(res);
    onScore(res.score);
  };

  const keepInputFocus = (e: React.SyntheticEvent) => {
    e.preventDefault();
  };

  const handleHint = () => {
    const next = getNextHint(segment.text, input);
    if (!next) {
      setHint(null);
    } else if (hint && hint.index === next.index && !hint.full) {
      setHint({ ...next, full: true });
    } else {
      setHint({ ...next, full: false });
    }
    inputRef.current?.focus({ preventScroll: true });
  };

  const handleReplayClick = () => {
    onReplay();
    inputRef.current?.focus({ preventScroll: true });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.ctrlKey && e.code === 'Space') {
      e.preventDefault();
      onReplay();
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      handleHint();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (result && result.score >= 80 && segment.idx < totalSegments - 1) {
        onNext();
      } else {
        handleCheck();
      }
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between text-xs text-neutral-500 dark:text-neutral-400">
        <span>Nghe và gõ lại chính xác câu #{segment.idx + 1}</span>
        <span className="hidden sm:inline font-mono">Ctrl+Space: nghe lại • Tab: gợi ý</span>
      </div>

      <textarea
        ref={inputRef}
        value={input}
        onChange={(e) => {
          setInput(e.target.value);
          if (result) setResult(null);
        }}
        onKeyDown={handleKeyDown}
        rows={2}
        placeholder="Gõ những gì bạn nghe được..."
        className="textarea min-h-[64px] sm:min-h-[88px] text-base leading-relaxed resize-none"
      />

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handleCheck}
          className="btn-primary px-4 py-2 text-xs"
        >
          <Check className="w-3.5 h-3.5" />
          <span>Kiểm tra</span>
        </button>

        <button
          type="button"
          onPointerDown={keepInputFocus}
          onMouseDown={keepInputFocus}
          onClick={handleHint}
          className="btn-secondary px-3.5 py-2 text-xs"
        >
          <Lightbulb className="w-3.5 h-3.5" />
          <span>Gợi ý</span>
        </button>

        <button
          type="button"
          onPointerDown={keepInputFocus}
          onMouseDown={keepInputFocus}
          onClick={() => {
            setShowAnswer((v) => !v);
            inputRef.current?.focus({ preventScroll: true });
          }}
          className="btn-secondary px-3.5 py-2 text-xs"
        >
          {showAnswer ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
          <span>{showAnswer ? 'Ẩn' : 'Đáp án'}</span>
        </button>

        <button
          type="button"
          onPointerDown={keepInputFocus}
          onMouseDown={keepInputFocus}
          onClick={handleReplayClick}
          className="btn-ghost ml-auto px-3.5 py-2 text-xs"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>Nghe lại</span>
        </button>
      </div>

      {hint && (
        <div className="rounded-2xl bg-amber-500/10 px-4 py-2.5 text-xs text-amber-700 dark:text-amber-300 flex items-center justify-between gap-2">
          <span>
            Gợi ý từ #{hint.index}:{' '}
            <strong className="font-mono tracking-wider">
              {hint.full ? hint.word : `${hint.masked} (${hint.length} ký tự)`}
            </strong>
          </span>
          {!hint.full && (
            <span className="text-[11px] opacity-75 shrink-0">Bấm lần nữa để hiện từ</span>
          )}
        </div>
      )}

      {result && (
        <div className="card-inset p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
              Kết quả đối chiếu (bấm vào từ để tra)
            </span>
            <span
              className={`text-xs font-semibold px-2.5 py-0.5 rounded-full tabular-nums ${
                result.score >= 80
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : result.score >= 50
                  ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                  : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
              }`}
            >
              {result.score}% chính xác
            </span>
          </div>

          <div className="flex flex-wrap gap-1.5 leading-relaxed">
            {result.tokens.map((tok, i) => {
              const clean = tok.word.toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
              const isSaved = savedWords.has(clean);
              return (
                <button
                  key={i}
                  type="button"
                  onClick={() => clean && onSelectWord(clean, segment.text)}
                  className={`px-2 py-0.5 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                    tok.status === 'correct'
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      : tok.status === 'wrong'
                      ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                      : 'bg-neutral-200/80 text-neutral-600 dark:bg-neutral-700/60 dark:text-neutral-300 border border-dashed border-neutral-400 dark:border-neutral-600'
                  } ${isSaved ? 'underline decoration-dotted underline-offset-4' : ''}`}
                  title={tok.status === 'wrong' ? `Bạn gõ: "${tok.typed}"` : 'Bấm để tra từ'}
                >
                  {tok.word}
                </button>
              );
            })}
          </div>

          {translation && (
            <p className="text-xs text-indigo-700 dark:text-indigo-400 bg-indigo-500/10 rounded-xl px-3 py-2">
              {translation}
            </p>
          )}

          {segment.idx < totalSegments - 1 && (
            <button
              type="button"
              onClick={onNext}
              className="link text-xs font-normal flex items-center gap-1"
            >
              <span>Sang câu tiếp theo</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {showAnswer && !result && (
        <div className="card-inset p-4 space-y-2 text-sm text-neutral-700 dark:text-neutral-200">
          <p>{segment.text}</p>
          {translation && (
            <p className="text-xs text-indigo-700 dark:text-indigo-400">{translation}</p>
          )}
        </div>
      )}
    </div>
  );
}
