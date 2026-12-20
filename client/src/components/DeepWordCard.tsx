import { Bookmark, BookmarkCheck, Check, CheckCheck, Volume2, X } from 'lucide-react';
import { type DeepLookupEntry } from '../lib/api';
import { speakWord } from '../lib/audio';

const PART_LABELS: Record<string, string> = {
  task1: 'Writing Task 1',
  task2: 'Writing Task 2',
  speaking: 'Speaking',
};

export function normalizeDeepEntry(raw: Partial<DeepLookupEntry> | undefined): DeepLookupEntry {
  return {
    term: raw?.term ?? '',
    ipa: raw?.ipa ?? '',
    pos: raw?.pos ?? '',
    level: raw?.level ?? '',
    meaning: raw?.meaning ?? '',
    definition: raw?.definition ?? '',
    family: Array.isArray(raw?.family) ? raw.family : [],
    collocations: Array.isArray(raw?.collocations) ? raw.collocations : [],
    usage: Array.isArray(raw?.usage) ? raw.usage : [],
    paraphrases: Array.isArray(raw?.paraphrases) ? raw.paraphrases : [],
    antonyms: Array.isArray(raw?.antonyms) ? raw.antonyms : [],
    contexts: Array.isArray(raw?.contexts) ? raw.contexts : [],
    topics: Array.isArray(raw?.topics) ? raw.topics : [],
    mistakes: Array.isArray(raw?.mistakes) ? raw.mistakes : [],
    samples: Array.isArray(raw?.samples) ? raw.samples : [],
    pronunciation: {
      stress: raw?.pronunciation?.stress ?? '',
      tips: Array.isArray(raw?.pronunciation?.tips) ? raw.pronunciation.tips : [],
      practice: raw?.pronunciation?.practice ?? '',
    },
    grammar: Array.isArray(raw?.grammar) ? raw.grammar : [],
  };
}

interface DeepWordCardProps {
  entry: DeepLookupEntry;
  isSaved: boolean;
  savingCard: boolean;
  onAddToVocab: () => void;
  isMastered?: boolean;
  onMarkMastered?: () => void;
  hideSaveAction?: boolean;
}

export function DeepWordCard({
  entry,
  isSaved,
  savingCard,
  onAddToVocab,
  isMastered,
  onMarkMastered,
  hideSaveAction,
}: DeepWordCardProps) {
  const jumpTabs = [
    { id: 'exam', label: 'Bài thi', show: entry.usage.length > 0 },
    { id: 'syn', label: 'Đồng nghĩa', show: entry.paraphrases.length > 0 || entry.antonyms.length > 0 },
    { id: 'context', label: 'Ngữ cảnh', show: entry.contexts.length > 0 || entry.topics.length > 0 },
    { id: 'mistakes', label: 'Lỗi hay gặp', show: entry.mistakes.length > 0 },
    { id: 'samples', label: 'Câu mẫu', show: entry.samples.length > 0 },
    { id: 'sound', label: 'Phát âm', show: Boolean(entry.pronunciation.stress || entry.pronunciation.tips.length) },
    { id: 'grammar', label: 'Ngữ pháp', show: entry.grammar.length > 0 },
  ].filter((t) => t.show);

  return (
    <article className="card overflow-hidden">
      <header className="p-7 bg-neutral-900 text-neutral-50 dark:bg-black/40 border-b border-neutral-800 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 lang="en" className="text-[32px] font-semibold tracking-[0.004em] leading-[1.13]">
              {entry.term}
            </h2>
            <button
              type="button"
              onClick={() => speakWord(entry.term)}
              aria-label="Nghe phát âm"
              className="p-2 rounded-full bg-white/10 hover:bg-white/20 transition-colors"
            >
              <Volume2 className="w-4 h-4" />
            </button>
            {entry.level && (
              <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-500/20 text-indigo-300">
                {entry.level}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm text-neutral-300">
            {entry.ipa && <span className="font-mono">{entry.ipa}</span>}
            {entry.pos && <span className="px-2.5 py-0.5 rounded-full bg-white/10 text-xs">{entry.pos}</span>}
          </div>
          <p className="text-lg font-medium text-indigo-400">{entry.meaning}</p>
          {entry.definition && (
            <p lang="en" className="text-sm text-neutral-300">
              {entry.definition}
            </p>
          )}
        </div>

        {!hideSaveAction && (
          <div className="shrink-0 flex flex-col items-start sm:items-end gap-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onAddToVocab}
                disabled={isSaved || savingCard}
                className={
                  isSaved
                    ? 'inline-flex items-center gap-2 px-4 py-2 rounded-full text-xs font-normal bg-emerald-500/20 text-emerald-300 transition-colors'
                    : 'btn-primary px-5 py-2 text-xs'
                }
              >
                {isSaved ? <BookmarkCheck className="w-4 h-4" /> : <Bookmark className="w-4 h-4" />}
                <span>
                  {isMastered
                    ? 'Đã thuộc'
                    : isSaved
                      ? 'Đã vào đang học'
                      : savingCard
                        ? 'Đang lưu...'
                        : 'Thêm vào sổ từ'}
                </span>
              </button>
              {onMarkMastered && !isMastered && (
                <button
                  type="button"
                  onClick={onMarkMastered}
                  disabled={savingCard}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-normal bg-white/10 text-neutral-200 hover:bg-emerald-500/25 hover:text-emerald-200 transition-colors disabled:opacity-50"
                >
                  <CheckCheck className="w-4 h-4" />
                  <span>Đã thuộc (bỏ qua)</span>
                </button>
              )}
            </div>
            <span className="text-[11px] text-neutral-400">
              {isMastered
                ? 'Đã đánh dấu thuộc — bỏ qua khỏi lịch ôn.'
                : isSaved
                  ? 'Đã thêm vào Đang học & Ôn tập SRS.'
                  : 'Lưu để ôn tập bằng Spaced Repetition.'}
            </span>
          </div>
        )}
      </header>

      {jumpTabs.length > 1 && (
        <nav className="px-7 py-3 border-b border-neutral-200/70 dark:border-neutral-800 flex flex-wrap gap-1.5">
          {jumpTabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() =>
                document.getElementById(`lookup-sec-${t.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
              }
              className="btn-ghost px-3 py-1 text-xs"
            >
              {t.label}
            </button>
          ))}
        </nav>
      )}

      <div className="p-7 space-y-8">
        {(entry.family.length > 0 || entry.collocations.length > 0) && (
          <section className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">Họ từ và cụm hay đi cùng</h3>
            <div className="grid sm:grid-cols-2 gap-4">
              {entry.family.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400">Cùng gốc</p>
                  <div className="flex flex-wrap gap-1.5">
                    {entry.family.map((f) => (
                      <span key={f} lang="en" className="px-3 py-1 rounded-full text-xs bg-neutral-200/70 dark:bg-neutral-800 font-medium">
                        {f}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {entry.collocations.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400">Hay đi cùng (Collocations)</p>
                  <div className="flex flex-wrap gap-1.5">
                    {entry.collocations.map((c) => (
                      <span
                        key={c}
                        lang="en"
                        className="px-3 py-1 rounded-full text-xs bg-indigo-500/15 text-indigo-700 dark:text-indigo-400 font-medium"
                      >
                        {c}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </section>
        )}

        {entry.usage.length > 0 && (
          <section id="lookup-sec-exam" className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">Dùng trong bài thi IELTS</h3>
            <div className="grid sm:grid-cols-3 gap-3">
              {entry.usage.map((u) => (
                <div
                  key={u.part}
                  className="card-inset p-4 space-y-2"
                >
                  <p className="text-xs font-semibold text-indigo-700 dark:text-indigo-400">{PART_LABELS[u.part] ?? u.part}</p>
                  {u.sentence ? (
                    <p lang="en" className="text-sm font-medium leading-relaxed">
                      {u.sentence}
                    </p>
                  ) : (
                    <p className="text-xs italic text-neutral-400">Ít hợp với phần thi này</p>
                  )}
                  {u.note && <p className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">{u.note}</p>}
                </div>
              ))}
            </div>
          </section>
        )}

        {(entry.paraphrases.length > 0 || entry.antonyms.length > 0) && (
          <section id="lookup-sec-syn" className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">Đồng nghĩa và trái nghĩa</h3>
            <div className="grid sm:grid-cols-2 gap-4">
              <div className="card-inset p-4 space-y-2.5">
                <h4 className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">Đồng nghĩa, dùng để paraphrase</h4>
                {entry.paraphrases.length > 0 ? (
                  <ul className="space-y-2">
                    {entry.paraphrases.map((p) => (
                      <li key={p.phrase} className="text-xs space-y-0.5">
                        <span lang="en" className="font-semibold text-sm text-neutral-900 dark:text-neutral-50">
                          {p.phrase}
                        </span>
                        {p.note && <p className="text-neutral-500 dark:text-neutral-400">{p.note}</p>}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-neutral-400">Không có từ đồng nghĩa sát nghĩa.</p>
                )}
              </div>
              <div className="card-inset p-4 space-y-2.5">
                <h4 className="text-xs font-semibold text-rose-600 dark:text-rose-400">Trái nghĩa</h4>
                {entry.antonyms.length > 0 ? (
                  <ul className="space-y-2">
                    {entry.antonyms.map((a) => (
                      <li key={a.word} className="text-xs space-y-0.5">
                        <span lang="en" className="font-semibold text-sm text-neutral-900 dark:text-neutral-50">
                          {a.word}
                        </span>
                        {a.note && <p className="text-neutral-500 dark:text-neutral-400">{a.note}</p>}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-neutral-400">Không có từ trái nghĩa rõ ràng.</p>
                )}
              </div>
            </div>
          </section>
        )}

        {(entry.contexts.length > 0 || entry.topics.length > 0) && (
          <section id="lookup-sec-context" className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">Dùng trong ngữ cảnh nào</h3>
            {entry.topics.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-neutral-500 dark:text-neutral-400">Chủ đề IELTS hay gặp:</span>
                {entry.topics.map((tp) => (
                  <span key={tp} className="px-2.5 py-0.5 rounded-full text-xs font-medium bg-neutral-200/70 dark:bg-neutral-800">
                    {tp}
                  </span>
                ))}
              </div>
            )}
            {entry.contexts.length > 0 && (
              <div className="grid sm:grid-cols-3 gap-3">
                {entry.contexts.map((c) => (
                  <div key={c.label} className="card-inset p-4 space-y-1.5">
                    <p className="text-xs font-semibold">{c.label}</p>
                    {c.note && <p className="text-xs text-neutral-500 dark:text-neutral-400">{c.note}</p>}
                    {c.example && (
                      <p lang="en" className="text-xs italic text-neutral-700 dark:text-neutral-300 pt-1">
                        &ldquo;{c.example}&rdquo;
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {entry.mistakes.length > 0 && (
          <section id="lookup-sec-mistakes" className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">Lỗi người Việt hay mắc</h3>
            <div className="space-y-3">
              {entry.mistakes.map((m) => (
                <div key={m.wrong} className="card-inset p-4 space-y-1.5">
                  <p lang="en" className="text-sm text-rose-600 dark:text-rose-400 flex items-start gap-2">
                    <X className="w-4 h-4 shrink-0 mt-0.5" />
                    <s className="opacity-90">{m.wrong}</s>
                  </p>
                  <p lang="en" className="text-sm text-emerald-600 dark:text-emerald-400 font-medium flex items-start gap-2">
                    <Check className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{m.right}</span>
                  </p>
                  {m.why && <p className="text-xs text-neutral-500 dark:text-neutral-400 pl-6">{m.why}</p>}
                </div>
              ))}
            </div>
          </section>
        )}

        {entry.samples.length > 0 && (
          <section id="lookup-sec-samples" className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">Câu mẫu band cao</h3>
            <div className="space-y-3">
              {entry.samples.map((s) => (
                <div key={s.sentence} className="card-inset p-4 space-y-1">
                  <p lang="en" className="text-sm font-medium">
                    {s.sentence}
                  </p>
                  {s.why && <p className="text-xs text-neutral-500 dark:text-neutral-400">{s.why}</p>}
                </div>
              ))}
            </div>
          </section>
        )}

        {(entry.pronunciation.stress || entry.pronunciation.tips.length > 0) && (
          <section id="lookup-sec-sound" className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">Phát âm cho người Việt</h3>
            <div className="card-inset p-4 space-y-2.5">
              {entry.pronunciation.stress && <p className="text-sm font-medium">{entry.pronunciation.stress}</p>}
              {entry.pronunciation.tips.length > 0 && (
                <ol className="list-decimal list-inside space-y-1 text-xs text-neutral-600 dark:text-neutral-300">
                  {entry.pronunciation.tips.map((tip) => (
                    <li key={tip}>{tip}</li>
                  ))}
                </ol>
              )}
              {entry.pronunciation.practice && (
                <p className="text-xs pt-1 text-neutral-500 dark:text-neutral-400">
                  <span className="font-semibold mr-1.5">Câu luyện:</span>
                  <q lang="en" className="text-neutral-800 dark:text-neutral-200 font-medium">
                    {entry.pronunciation.practice}
                  </q>
                </p>
              )}
            </div>
          </section>
        )}

        {entry.grammar.length > 0 && (
          <section id="lookup-sec-grammar" className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">Ngữ pháp đi kèm</h3>
            <div className="grid sm:grid-cols-2 gap-3">
              {entry.grammar.map((g) => (
                <div key={g.pattern} className="card-inset p-4 space-y-1.5">
                  <code lang="en" className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-400">
                    {g.pattern}
                  </code>
                  {g.example && (
                    <p lang="en" className="text-sm font-medium">
                      {g.example}
                    </p>
                  )}
                  {g.note && <p className="text-xs text-neutral-500 dark:text-neutral-400">{g.note}</p>}
                </div>
              ))}
            </div>
          </section>
        )}

        <p className="text-[11px] text-neutral-400 pt-3 border-t border-neutral-200/70 dark:border-neutral-800">
          Nội dung do AI soạn để tự học, có thể có sai sót nhỏ. Khi cần chắc chắn, hãy đối chiếu với từ điển.
        </p>
      </div>
    </article>
  );
}
