import type { SrsRating } from './api';

export interface DictationMetrics {
  replays?: number;
  hintsUsed?: number;
  revealed?: boolean;
  responseTimeMs?: number;
}

export interface DictationGrade {
  ratingNum: 1 | 2 | 3 | 4;
  rating: SrsRating;
  accuracy: number;
  label: string;
}

export function normalizeText(str: string): string {
  return str
    .toLowerCase()
    .replace(/[.,!?;:'"()-]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function levenshtein(a: string, b: string): number {
  const matrix = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 0; j <= b.length; j++) matrix[0][j] = j;

  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      matrix[i][j] = Math.min(
        matrix[i - 1][j] + 1,
        matrix[i][j - 1] + 1,
        matrix[i - 1][j - 1] + cost
      );
    }
  }
  return matrix[a.length][b.length];
}

export function evaluateDictationRating(
  target: string,
  input: string,
  metrics: DictationMetrics = {}
): DictationGrade {
  const { replays = 1, hintsUsed = 0, revealed = false, responseTimeMs = 0 } = metrics;
  const cleanTarget = normalizeText(target);
  const cleanInput = normalizeText(input);

  if (revealed || !cleanInput) {
    return { ratingNum: 1, rating: 'again', accuracy: 0, label: '1. Quên' };
  }

  const distance = levenshtein(cleanTarget, cleanInput);
  const maxLen = Math.max(cleanTarget.length, cleanInput.length);
  const accuracy = maxLen === 0 ? 1 : (maxLen - distance) / maxLen;

  // Short words (<= 4 chars) require exact match so a single typo doesn't pass at 75%+
  if ((cleanTarget.length <= 4 && distance > 0) || accuracy < 0.8 || hintsUsed >= 2) {
    return { ratingNum: 1, rating: 'again', accuracy, label: '1. Quên' };
  }

  if (accuracy < 1 || replays >= 4 || hintsUsed === 1) {
    return { ratingNum: 2, rating: 'hard', accuracy, label: '2. Khó' };
  }

  const fastThresholdMs = cleanTarget.length * 350 + 1500;
  if (replays <= 1 && (responseTimeMs === 0 || responseTimeMs <= fastThresholdMs)) {
    return { ratingNum: 4, rating: 'easy', accuracy: 1, label: '4. Dễ' };
  }

  return { ratingNum: 3, rating: 'good', accuracy: 1, label: '3. Tốt' };
}
