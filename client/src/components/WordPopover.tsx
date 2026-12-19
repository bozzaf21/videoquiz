import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bookmark, BookmarkCheck, Languages, Loader2, Volume2, X } from 'lucide-react';
import { api, type LookupResponse } from '../lib/api';
import { speakWord as playWordAudio } from '../lib/audio';

interface WordPopoverProps {
  word: string;
  sentence: string;
  videoId: number;
  timestampStart?: number;
  timestampEnd?: number;
  isSaved: boolean;
  onClose: () => void;
  onSaved: (word: string) => void;
}

export function WordPopover({
  word,
  sentence,
  videoId,
  timestampStart,
  timestampEnd,
  isSaved,
  onClose,
  onSaved,
}: WordPopoverProps) {
  const [activeTerm, setActiveTerm] = useState(word);
  const [data, setData] = useState<LookupResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedLocal, setSavedLocal] = useState(isSaved);
  const [showSentenceTrans, setShowSentenceTrans] = useState(false);
  const [sentenceTrans, setSentenceTrans] = useState('');
  const [loadingTrans, setLoadingTrans] = useState(false);

  useEffect(() => {
    setActiveTerm(word);
    setSavedLocal(isSaved);
  }, [isSaved, word]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    setData(null);
    setShowSentenceTrans(false);
    setSentenceTrans('');

    api
      .lookupWord(activeTerm, sentence)
      .then((res) => {
        if (active) {
          setData(res);
          if (res.sentenceTranslation) setSentenceTrans(res.sentenceTranslation);
        }
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Không tra được từ.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [activeTerm, sentence]);

  const speakWord = () => {
    playWordAudio(activeTerm, data?.audioUrl);
  };

  const handleSave = async () => {
    if (saving || !data) return;
    setSaving(true);
    try {
      await api.saveVocab({
        word: data.word,
        phonetic: data.phonetic,
        part_of_speech: data.partOfSpeech,
        meaning: data.definitions[0]?.definition ?? '',
        vi_meaning: data.viMeaning,
        audio_url: data.audioUrl,
        example_sentence: sentence,
        video_id: videoId,
        timestamp_start: timestampStart ?? null,
        timestamp_end: timestampEnd ?? null,
      });
      setSavedLocal(true);
      onSaved(data.word);
    } finally {
      setSaving(false);
    }
  };

  const handleTranslateSentence = async () => {
    if (sentenceTrans) {
      setShowSentenceTrans((v) => !v);
      return;
    }
    setShowSentenceTrans(true);
    setLoadingTrans(true);
    try {
      const res = await api.lookupWord(word, sentence);
      setSentenceTrans(res.sentenceTranslation || 'Không dịch được câu này.');
    } catch {
      setSentenceTrans('Không dịch được câu này.');
    } finally {
      setLoadingTrans(false);
    }
  };

  return createPortal(
    <div
      role="dialog"
      aria-label={`Tra từ ${word}`}
      className="fixed bottom-0 left-0 right-0 sm:bottom-4 sm:right-4 sm:left-auto sm:w-96 z-50 rounded-t-3xl sm:rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 shadow-2xl p-4 pb-[max(1rem,env(safe-area-inset-bottom))] animate-in fade-in"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <h3 className="text-lg font-semibold tracking-tight truncate">{activeTerm}</h3>
          {data?.phonetic && (
            <span className="text-xs font-mono text-neutral-500 dark:text-neutral-400">
              {data.phonetic}
            </span>
          )}
          <button
            type="button"
            onClick={speakWord}
            aria-label="Nghe phát âm"
            className="p-1.5 rounded-lg text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors"
          >
            <Volume2 className="w-4 h-4" />
          </button>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Đóng bảng tra từ"
          className="p-1 rounded-lg text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {loading ? (
        <div className="py-6 flex items-center justify-center gap-2 text-sm text-neutral-500">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Đang tra từ...</span>
        </div>
      ) : error ? (
        <p className="py-4 text-sm text-rose-500">{error}</p>
      ) : data ? (
        <div className="mt-2.5 space-y-3">
          {data.viMeaning && (
            <div className="px-3 py-2 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 text-sm font-medium">
              {data.viMeaning}
            </div>
          )}

          {data.definitions.length > 0 ? (
            <ul className="space-y-2 max-h-40 overflow-y-auto pr-1">
              {data.definitions.map((d, i) => (
                <li key={i} className="text-sm leading-relaxed text-neutral-700 dark:text-neutral-300">
                  {d.partOfSpeech && (
                    <span className="inline-block mr-1.5 text-[11px] uppercase tracking-wider font-medium text-neutral-400">
                      {d.partOfSpeech}
                    </span>
                  )}
                  {d.definition}
                </li>
              ))}
            </ul>
          ) : (
            !data.viMeaning && (
              <p className="text-sm text-neutral-500">Không tìm thấy định nghĩa cho từ này.</p>
            )
          )}

          {data.phraseInSentence &&
            data.phraseInSentence.toLowerCase() !== activeTerm.toLowerCase() && (
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <span className="text-xs text-neutral-500">Cụm trong câu</span>
                <button
                  type="button"
                  onClick={() => {
                    setSavedLocal(false);
                    setActiveTerm(data.phraseInSentence!);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800/80 hover:bg-neutral-100 dark:hover:bg-neutral-800 text-xs font-semibold text-neutral-900 dark:text-neutral-100 transition-colors"
                >
                  <Bookmark className="w-3.5 h-3.5 text-indigo-500" />
                  <span>{data.phraseInSentence}</span>
                </button>
              </div>
            )}

          {showSentenceTrans && (
            <div className="text-xs px-3 py-2 rounded-xl bg-neutral-100 dark:bg-neutral-800/80 text-neutral-600 dark:text-neutral-300">
              {loadingTrans ? 'Đang dịch câu...' : sentenceTrans}
            </div>
          )}

          <div className="pt-2 flex items-center justify-between gap-2 border-t border-neutral-100 dark:border-neutral-800">
            <button
              type="button"
              onClick={handleTranslateSentence}
              className="text-xs sm:text-sm font-medium text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100 flex items-center gap-1.5 px-3 py-2 rounded-xl hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors"
            >
              <Languages className="w-4 h-4" />
              <span>Dịch cả câu</span>
            </button>

            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className={`text-xs sm:text-sm font-medium px-3.5 py-2 rounded-xl flex items-center gap-1.5 transition-colors ${
                savedLocal
                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                  : 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 hover:opacity-90'
              }`}
            >
              {savedLocal ? <BookmarkCheck className="w-4 h-4" /> : <Bookmark className="w-4 h-4" />}
              <span>{savedLocal ? 'Đã lưu' : 'Lưu vào sổ từ'}</span>
            </button>
          </div>
        </div>
      ) : null}
    </div>,
    document.body
  );
}
