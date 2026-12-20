interface ClickableSubtitleProps {
  text: string;
  savedWords: Set<string>;
  onSelectWord: (word: string, sentence: string) => void;
  className?: string;
}

export function ClickableSubtitle({ text, savedWords, onSelectWord, className = '' }: ClickableSubtitleProps) {
  const parts = text.split(/([A-Za-z0-9'-]+)/);

  return (
    <span className={className}>
      {parts.map((part, i) => {
        const clean = part.toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
        if (!clean || !/[a-zA-Z]/.test(part)) {
          return <span key={i}>{part}</span>;
        }
        const isSaved = savedWords.has(clean);
        return (
          <button
            key={i}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelectWord(clean, text);
            }}
            className={`inline rounded px-0.5 -mx-0.5 transition-colors hover:bg-indigo-100 dark:hover:bg-indigo-900/50 hover:text-indigo-700 dark:hover:text-indigo-300 cursor-pointer ${
              isSaved ? 'underline decoration-dotted decoration-indigo-500 underline-offset-4' : ''
            }`}
          >
            {part}
          </button>
        );
      })}
    </span>
  );
}
