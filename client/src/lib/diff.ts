export interface DiffToken {
  word: string;
  typed?: string;
  status: 'correct' | 'wrong' | 'missing';
}

function normalizeWord(w: string): string {
  return w
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, '');
}

export function tokenizeWords(sentence: string): string[] {
  return sentence
    .trim()
    .split(/\s+/)
    .filter((w) => normalizeWord(w).length > 0);
}

export function compareSentence(expected: string, input: string): {
  tokens: DiffToken[];
  score: number;
} {
  const expRaw = tokenizeWords(expected);
  const inpRaw = tokenizeWords(input);

  const expNorm = expRaw.map(normalizeWord);
  const inpNorm = inpRaw.map(normalizeWord);

  const m = expNorm.length;
  const n = inpNorm.length;
  if (m === 0) return { tokens: [], score: 100 };

  // LCS matrix so an omitted or extra word doesn't cascade errors
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] =
        expNorm[i] === inpNorm[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const tokens: DiffToken[] = [];
  let i = 0;
  let j = 0;
  let correctCount = 0;

  while (i < m) {
    if (j < n && expNorm[i] === inpNorm[j]) {
      tokens.push({ word: expRaw[i], typed: inpRaw[j], status: 'correct' });
      correctCount++;
      i++;
      j++;
    } else if (j < n && dp[i + 1][j] <= dp[i][j + 1] && dp[i + 1][j + 1] >= dp[i + 1][j]) {
      // Substitution (wrong word typed in this slot)
      tokens.push({ word: expRaw[i], typed: inpRaw[j], status: 'wrong' });
      i++;
      j++;
    } else if (j < n && dp[i][j + 1] > dp[i + 1][j]) {
      // Extra word in input — skip it
      j++;
    } else {
      tokens.push({ word: expRaw[i], status: 'missing' });
      i++;
    }
  }

  const score = Math.round((correctCount / m) * 100);
  return { tokens, score };
}

export function getNextHint(expected: string, currentInput: string): string {
  const expWords = tokenizeWords(expected);
  const typedWords = tokenizeWords(currentInput);

  for (let i = 0; i < expWords.length; i++) {
    const typed = typedWords[i];
    if (!typed || normalizeWord(typed) !== normalizeWord(expWords[i])) {
      const prefix = typedWords.slice(0, i);
      return [...prefix, expWords[i]].join(' ') + ' ';
    }
  }
  return currentInput;
}

export function formatTime(sec: number): string {
  const total = Math.max(0, Math.floor(sec));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}
