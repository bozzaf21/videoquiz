export interface DiffToken {
  word: string;
  typed?: string;
  status: 'correct' | 'wrong' | 'missing';
}

const CONTRACTIONS: Record<string, string[]> = {
  im: ['i', 'am'],
  ive: ['i', 'have'],
  ill: ['i', 'will'],
  id: ['i', 'would'],
  youre: ['you', 'are'],
  youve: ['you', 'have'],
  youll: ['you', 'will'],
  youd: ['you', 'would'],
  hes: ['he', 'is'],
  shes: ['she', 'is'],
  its: ['it', 'is'],
  were: ['we', 'are'],
  weve: ['we', 'have'],
  well: ['we', 'will'],
  theyre: ['they', 'are'],
  theyve: ['they', 'have'],
  theyll: ['they', 'will'],
  thats: ['that', 'is'],
  whats: ['what', 'is'],
  whos: ['who', 'is'],
  wheres: ['where', 'is'],
  heres: ['here', 'is'],
  theres: ['there', 'is'],
  isnt: ['is', 'not'],
  arent: ['are', 'not'],
  wasnt: ['was', 'not'],
  werent: ['were', 'not'],
  dont: ['do', 'not'],
  doesnt: ['does', 'not'],
  didnt: ['did', 'not'],
  cant: ['can', 'not'],
  cannot: ['can', 'not'],
  wont: ['will', 'not'],
  wouldnt: ['would', 'not'],
  couldnt: ['could', 'not'],
  shouldnt: ['should', 'not'],
  havent: ['have', 'not'],
  hasnt: ['has', 'not'],
  hadnt: ['had', 'not'],
  lets: ['let', 'us'],
  gonna: ['going', 'to'],
  wanna: ['want', 'to'],
  gotta: ['got', 'to'],
  kinda: ['kind', 'of'],
  sorta: ['sort', 'of'],
  dunno: ['do', 'not', 'know'],
};

const NUMBERS: Record<string, string> = {
  '0': 'zero', '1': 'one', '2': 'two', '3': 'three', '4': 'four',
  '5': 'five', '6': 'six', '7': 'seven', '8': 'eight', '9': 'nine',
  '10': 'ten', '11': 'eleven', '12': 'twelve', '13': 'thirteen',
  '14': 'fourteen', '15': 'fifteen', '16': 'sixteen', '17': 'seventeen',
  '18': 'eighteen', '19': 'nineteen', '20': 'twenty', '30': 'thirty',
  '40': 'forty', '50': 'fifty', '60': 'sixty', '70': 'seventy',
  '80': 'eighty', '90': 'ninety', '100': 'hundred', '1000': 'thousand',
  '1st': 'first', '2nd': 'second', '3rd': 'third', '4th': 'fourth', '5th': 'fifth',
};

const FILLERS = new Set(['uh', 'um', 'uhm', 'ah', 'er', 'erm', 'hmm', 'hm']);

function normalizeWord(w: string): string {
  const clean = w
    .toLowerCase()
    .replace(/[’‘']/g, '')
    .replace(/^[^a-z0-9-]+|[^a-z0-9-]+$/g, '')
    .replace(/-/g, '');
  return NUMBERS[clean] ?? clean;
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1);
      }
    }
  }
  return dp[m][n];
}

function isWordMatch(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length >= 5 && b.length >= 5) {
    const maxDist = a.length >= 9 && b.length >= 9 ? 2 : 1;
    if (Math.abs(a.length - b.length) <= maxDist && levenshtein(a, b) <= maxDist) {
      return true;
    }
  }
  return false;
}

interface ExpandedUnit {
  norm: string;
  origIdx: number;
}

function expandTokens(rawTokens: string[]): ExpandedUnit[] {
  const out: ExpandedUnit[] = [];
  rawTokens.forEach((raw, origIdx) => {
    const norm = normalizeWord(raw);
    if (!norm) return;
    // Keep "well" / "were" ambiguous only when apostrophe was present in raw
    const hasApos = /[’‘']/.test(raw);
    const expanded =
      (norm === 'well' || norm === 'were') && !hasApos ? null : CONTRACTIONS[norm];
    if (expanded) {
      for (const part of expanded) out.push({ norm: part, origIdx });
    } else {
      out.push({ norm, origIdx });
    }
  });
  return out;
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
  if (expRaw.length === 0) return { tokens: [], score: 100 };

  const expUnits = expandTokens(expRaw);
  const inpUnits = expandTokens(inpRaw);

  const m = expUnits.length;
  const n = inpUnits.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = isWordMatch(expUnits[i].norm, inpUnits[j].norm)
        ? dp[i + 1][j + 1] + 1
        : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const origState = expRaw.map(() => ({ matched: 0, total: 0, typed: undefined as string | undefined }));
  for (const u of expUnits) origState[u.origIdx].total++;

  let i = 0;
  let j = 0;
  while (i < m) {
    const oIdx = expUnits[i].origIdx;
    if (j < n && isWordMatch(expUnits[i].norm, inpUnits[j].norm)) {
      origState[oIdx].matched++;
      origState[oIdx].typed = inpRaw[inpUnits[j].origIdx];
      i++;
      j++;
    } else if (j < n && dp[i + 1][j] <= dp[i][j + 1] && dp[i + 1][j + 1] >= dp[i + 1][j]) {
      origState[oIdx].typed = inpRaw[inpUnits[j].origIdx];
      i++;
      j++;
    } else if (j < n && dp[i][j + 1] > dp[i + 1][j]) {
      j++;
    } else {
      i++;
    }
  }

  const tokens: DiffToken[] = [];
  let scoredTotal = 0;
  let correctCount = 0;

  expRaw.forEach((word, idx) => {
    const st = origState[idx];
    const norm = normalizeWord(word);
    if (st.matched === st.total && st.total > 0) {
      tokens.push({ word, typed: st.typed, status: 'correct' });
      scoredTotal++;
      correctCount++;
    } else if (FILLERS.has(norm)) {
      // Forgive skipped spoken fillers (uh, um, hmm) from YouTube auto-captions
      tokens.push({ word, status: 'correct' });
    } else if (st.typed !== undefined) {
      tokens.push({ word, typed: st.typed, status: 'wrong' });
      scoredTotal++;
    } else {
      tokens.push({ word, status: 'missing' });
      scoredTotal++;
    }
  });

  const score = scoredTotal === 0 ? 100 : Math.round((correctCount / scoredTotal) * 100);
  return { tokens, score };
}

export interface HintInfo {
  index: number;
  word: string;
  masked: string;
  length: number;
}

export function getNextHint(expected: string, currentInput: string): HintInfo | null {
  const expWords = tokenizeWords(expected);
  const typedWords = tokenizeWords(currentInput);

  for (let i = 0; i < expWords.length; i++) {
    const typed = typedWords[i];
    if (!typed || !isWordMatch(normalizeWord(typed), normalizeWord(expWords[i]))) {
      const clean = expWords[i].replace(/^[^a-zA-Z0-9']+|[^a-zA-Z0-9']+$/g, '') || expWords[i];
      const chars = Array.from(clean);
      const masked = chars
        .map((ch, idx) => (idx === 0 || ch === "'" || ch === '-' ? ch : '_'))
        .join(' ');
      return { index: i + 1, word: clean, masked, length: chars.length };
    }
  }
  return null;
}

export function formatTime(sec: number): string {
  const total = Math.max(0, Math.floor(sec));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}
