import { useEffect, useRef, useState } from 'react';
import { Mic, Play, RotateCcw, Square, Volume2 } from 'lucide-react';
import type { Segment } from '../lib/api';
import { compareSentence, type DiffToken } from '../lib/diff';
import { ClickableSubtitle } from './ClickableSubtitle';

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: { results: ArrayLike<{ 0: { transcript: string } }> }) => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
}

interface ShadowingPanelProps {
  segment: Segment;
  savedWords: Set<string>;
  onPlayOriginal: () => void;
  onPauseOriginal: () => void;
  onScore: (score: number) => void;
  onSelectWord: (word: string, sentence: string) => void;
}

export function ShadowingPanel({
  segment,
  savedWords,
  onPlayOriginal,
  onPauseOriginal,
  onScore,
  onSelectWord,
}: ShadowingPanelProps) {
  const [recording, setRecording] = useState(false);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [transcript, setTranscript] = useState('');
  const [result, setResult] = useState<{ tokens: DiffToken[]; score: number } | null>(null);
  const [micError, setMicError] = useState('');

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const speechRef = useRef<SpeechRecognitionLike | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const latestTranscriptRef = useRef('');

  useEffect(() => {
    setTranscript('');
    setResult(null);
    setMicError('');
    if (audioUrl) {
      URL.revokeObjectURL(audioUrl);
      setAudioUrl(null);
    }
  }, [segment.idx]);

  useEffect(() => {
    return () => {
      if (audioUrl) URL.revokeObjectURL(audioUrl);
    };
  }, [audioUrl]);

  const startRecording = async () => {
    setMicError('');
    setResult(null);
    setTranscript('');
    latestTranscriptRef.current = '';
    onPauseOriginal();

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      chunksRef.current = [];

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };

      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        const url = URL.createObjectURL(blob);
        setAudioUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return url;
        });

        const spoken = latestTranscriptRef.current.trim();
        if (spoken) {
          const evalRes = compareSentence(segment.text, spoken);
          setResult(evalRes);
          onScore(evalRes.score);
        }
      };

      recorder.start();
      mediaRecorderRef.current = recorder;

      const SpeechCtor =
        (window as unknown as { SpeechRecognition?: new () => SpeechRecognitionLike }).SpeechRecognition ||
        (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognitionLike }).webkitSpeechRecognition;

      if (SpeechCtor) {
        const sr = new SpeechCtor();
        sr.lang = 'en-US';
        sr.continuous = true;
        sr.interimResults = true;
        sr.onresult = (e) => {
          const text = Array.from(e.results)
            .map((r) => r[0].transcript)
            .join(' ');
          latestTranscriptRef.current = text;
          setTranscript(text);
        };
        sr.onerror = () => {};
        sr.start();
        speechRef.current = sr;
      }

      setRecording(true);
    } catch {
      setMicError('Không truy cập được micro. Hãy cấp quyền micro cho trình duyệt.');
    }
  };

  const stopRecording = () => {
    setRecording(false);
    speechRef.current?.stop();
    speechRef.current = null;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
  };

  return (
    <div className="space-y-4">
      <div className="card-inset p-4">
        <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400 mb-2">
          Câu mẫu #{segment.idx + 1} (bấm từ để tra)
        </p>
        <p className="text-base leading-relaxed font-medium text-neutral-900 dark:text-neutral-50">
          <ClickableSubtitle
            text={segment.text}
            savedWords={savedWords}
            onSelectWord={onSelectWord}
          />
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onPlayOriginal}
          className="btn-secondary px-4 py-2.5 text-sm"
        >
          <Volume2 className="w-4 h-4" />
          <span>Nghe câu mẫu</span>
        </button>

        {!recording ? (
          <button
            type="button"
            onClick={startRecording}
            className="btn-primary px-5 py-2.5 text-sm"
          >
            <Mic className="w-4 h-4" />
            <span>Bắt đầu nhại giọng</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={stopRecording}
            className="px-5 py-2.5 rounded-full bg-rose-600 text-white text-sm font-normal flex items-center gap-2 animate-pulse"
          >
            <Square className="w-4 h-4 fill-current" />
            <span>Dừng ghi âm</span>
          </button>
        )}
      </div>

      {micError && <p className="text-sm text-rose-500">{micError}</p>}

      {recording && transcript && (
        <div className="rounded-2xl border border-dashed border-neutral-300 dark:border-neutral-700 p-4 text-sm text-neutral-600 dark:text-neutral-300">
          <span className="text-xs text-neutral-400 block mb-1">Đang nhận diện:</span>
          {transcript}
        </div>
      )}

      {audioUrl && !recording && (
        <div className="card-inset p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
              Bản ghi của bạn
            </span>
            {result && (
              <span
                className={`text-xs font-semibold px-2.5 py-0.5 rounded-full tabular-nums ${
                  result.score >= 80
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : result.score >= 50
                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                    : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                }`}
              >
                Khớp lời {result.score}%
              </span>
            )}
          </div>

          <audio ref={audioElRef} src={audioUrl} controls className="w-full h-9" />

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onPlayOriginal}
              className="btn-secondary px-3 py-1.5 text-xs"
            >
              <Play className="w-3 h-3" />
              <span>Nghe gốc</span>
            </button>
            <button
              type="button"
              onClick={() => audioElRef.current?.play()}
              className="btn-secondary px-3 py-1.5 text-xs"
            >
              <Play className="w-3 h-3" />
              <span>Nghe giọng bạn</span>
            </button>
            <button
              type="button"
              onClick={startRecording}
              className="btn-ghost ml-auto px-3 py-1.5 text-xs"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Thu lại</span>
            </button>
          </div>

          {result && (
            <div className="pt-2 border-t border-neutral-200/70 dark:border-neutral-700/60 flex flex-wrap gap-1.5">
              {result.tokens.map((tok, i) => (
                <span
                  key={i}
                  className={`px-2 py-0.5 rounded-lg text-xs font-medium ${
                    tok.status === 'correct'
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                  }`}
                >
                  {tok.word}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
