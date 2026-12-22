import { cachedFetch, clearSwrCache, invalidateSwrPrefix } from './swrCache';

export interface AuthUser {
  id: string;
  username: string;
  hasGeminiKey: boolean;
}

export interface Video {
  id: number;
  youtube_id: string;
  title: string;
  channel: string;
  thumbnail_url: string;
  lang: string;
  created_at: string;
  segment_count?: number;
  completed_count?: number;
  whisperStatus?: { total: number; done: number; failed?: number; preparing?: boolean; error?: string } | null;
}

export interface Segment {
  id: number;
  idx: number;
  start_sec: number;
  end_sec: number;
  text: string;
}

export interface ProgressEntry {
  segment_idx: number;
  mode: 'dictation' | 'shadowing';
  score: number;
  updated_at: string;
}

export interface LookupResponse {
  word: string;
  phonetic: string;
  audioUrl: string;
  partOfSpeech: string;
  definitions: Array<{ partOfSpeech: string; definition: string; example?: string }>;
  viMeaning: string;
  sentenceTranslation?: string;
  phraseInSentence?: string;
}

export interface VocabItem {
  id: number;
  word: string;
  phonetic: string;
  part_of_speech: string;
  meaning: string;
  vi_meaning: string;
  audio_url: string;
  example_sentence: string;
  video_id: number | null;
  video_title?: string | null;
  youtube_id?: string | null;
  timestamp_start?: number | null;
  timestamp_end?: number | null;
  status: 'new' | 'learning' | 'mastered';
  box?: number;
  interval_days?: number;
  ease_factor?: number;
  last_reviewed?: string | null;
  next_review?: string | null;
  repetition_count?: number;
  source?: 'video' | 'word_bank';
  cefr_level?: string | null;
  created_at: string;
}

export interface WordBankItem {
  id: number;
  word: string;
  pos: string;
  level: string;
  tier: 'core_3000' | 'advanced_2000';
  status: 'unlearned' | 'learning' | 'mastered';
  cached: boolean;
}

export interface WordBankTierStats {
  total: number;
  learning: number;
  mastered: number;
  levels: Record<string, { total: number; learning: number; mastered: number }>;
}

export interface DailyQuestsResponse {
  streak: number;
  quests: {
    newWords: { done: number; target: number };
    reviews: { done: number; target: number };
    practice: { done: number; target: number };
  };
}

export interface ReadingArticle {
  id: number;
  title: string;
  level: string;
  content: string;
  targetWords: string[];
  created_at?: string;
}

export type SrsRating = 'again' | 'hard' | 'good' | 'easy';

export interface DeepLookupEntry {
  term: string;
  ipa: string;
  pos: string;
  level: string;
  meaning: string;
  definition: string;
  family: string[];
  collocations: string[];
  usage: Array<{ part: string; sentence: string; note: string }>;
  paraphrases: Array<{ phrase: string; note: string }>;
  antonyms: Array<{ word: string; note: string }>;
  contexts: Array<{ label: string; note: string; example: string }>;
  topics: string[];
  mistakes: Array<{ wrong: string; right: string; why: string }>;
  samples: Array<{ sentence: string; why: string }>;
  pronunciation: { stress: string; tips: string[]; practice: string };
  grammar: Array<{ pattern: string; example: string; note: string }>;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error((data as { error?: string }).error || `HTTP ${res.status}`) as Error & {
      needsManualSubtitle?: boolean;
    };
    if ((data as { needsManualSubtitle?: boolean }).needsManualSubtitle) {
      err.needsManualSubtitle = true;
    }
    throw err;
  }
  return data as T;
}

export const api = {
  getMe: async () => {
    const res = await request<{ user: AuthUser | null }>('/api/auth/me');
    if (!res.user) clearSwrCache();
    return res;
  },
  login: async (username: string, password: string) => {
    const res = await request<{ user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    clearSwrCache();
    return res;
  },
  register: async (username: string, password: string) => {
    const res = await request<{ user: AuthUser }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    clearSwrCache();
    return res;
  },
  logout: async () => {
    const res = await request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
    clearSwrCache();
    return res;
  },
  getVideos: () => cachedFetch('videos', () => request<{ videos: Video[] }>('/api/videos'), 30_000),
  getVideo: (id: number) =>
    cachedFetch(
      `videos:${id}`,
      () =>
        request<{
          video: Video;
          segments: Segment[];
          progress: ProgressEntry[];
          whisperStatus?: { total: number; done: number; failed?: number; preparing?: boolean; error?: string } | null;
        }>(`/api/videos/${id}`),
      30_000
    ),
  importVideo: async (payload: { url: string; title?: string; subtitleText?: string; lang?: string; useWhisper?: boolean }) => {
    const res = await request<{ video: Video; alreadyExists?: boolean; segmentCount?: number; whisperChunks?: number }>('/api/videos/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    invalidateSwrPrefix('videos');
    return res;
  },
  deleteVideo: async (id: number) => {
    const res = await request<{ deleted: boolean }>(`/api/videos/${id}`, { method: 'DELETE' });
    invalidateSwrPrefix('videos');
    return res;
  },
  lookupWord: (word: string, sentence?: string) => {
    const params = new URLSearchParams({ word });
    if (sentence) params.set('sentence', sentence);
    const qs = params.toString();
    return cachedFetch(`lookup:${qs}`, () => request<LookupResponse>(`/api/lookup?${qs}`), 300_000);
  },
  translateSentence: (text: string, mode: 'google' | 'gemini' = 'google', context?: string) => {
    const url = `/api/lookup/translate?text=${encodeURIComponent(text)}${mode === 'gemini' ? '&mode=gemini' : ''}${
      context ? `&context=${encodeURIComponent(context)}` : ''
    }`;
    return cachedFetch(`translate:${mode}:${text}:${context ?? ''}`, () => request<{ translation: string }>(url), 300_000);
  },
  getDeepRecent: () =>
    cachedFetch(
      'lookup:deep:recent',
      () => request<{ items: Array<{ term: string; result: DeepLookupEntry }> }>('/api/lookup/deep/recent'),
      60_000
    ),
  deepLookup: async (term: string) => {
    const res = await request<{
      ok: boolean;
      cached?: boolean;
      code?: string;
      error?: string;
      suggestions?: string[];
      result?: DeepLookupEntry;
    }>('/api/lookup/deep', {
      method: 'POST',
      body: JSON.stringify({ term }),
    });
    if (res.ok) invalidateSwrPrefix('lookup:deep:recent');
    return res;
  },
  getVocab: (status?: string, q?: string, opts?: { limit?: number; offset?: number }) => {
    const params = new URLSearchParams();
    if (status && status !== 'all') params.set('status', status);
    if (q?.trim()) params.set('q', q.trim());
    if (typeof opts?.limit === 'number') params.set('limit', String(opts.limit));
    if (typeof opts?.offset === 'number' && opts.offset > 0) params.set('offset', String(opts.offset));
    const qs = params.toString();
    return cachedFetch(
      `vocab:list:${qs}`,
      () =>
        request<{ items: VocabItem[]; total?: number; hasMore?: boolean }>(
          `/api/vocab${qs ? `?${qs}` : ''}`
        ),
      60_000
    );
  },
  getReviewQueue: () =>
    cachedFetch(
      'vocab:review',
      () => request<{ dueCount: number; newCount: number; readyCount: number; items: VocabItem[] }>('/api/vocab/review'),
      30_000
    ),
  submitReview: async (id: number, rating: SrsRating) => {
    const res = await request<{ item: VocabItem }>(`/api/vocab/${id}/review`, {
      method: 'POST',
      body: JSON.stringify({ rating }),
    });
    invalidateSwrPrefix('vocab:', 'bank:', 'quests', 'placement:status');
    return res;
  },
  saveVocab: async (payload: Partial<VocabItem> & { word: string }) => {
    const res = await request<{ item: VocabItem }>('/api/vocab', { method: 'POST', body: JSON.stringify(payload) });
    invalidateSwrPrefix('vocab:', 'bank:', 'quests', 'placement:status');
    return res;
  },
  updateVocabStatus: async (id: number, status: VocabItem['status']) => {
    const res = await request<{ item: VocabItem }>(`/api/vocab/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    invalidateSwrPrefix('vocab:', 'bank:', 'quests', 'placement:status');
    return res;
  },
  deleteVocab: async (id: number) => {
    const res = await request<{ deleted: boolean }>(`/api/vocab/${id}`, { method: 'DELETE' });
    invalidateSwrPrefix('vocab:', 'bank:', 'quests', 'placement:status');
    return res;
  },
  getWordBank: (params: {
    tier?: string;
    level?: string;
    status?: string;
    search?: string;
    page?: number;
    limit?: number;
  }) => {
    const q = new URLSearchParams();
    if (params.tier) q.set('tier', params.tier);
    if (params.level) q.set('level', params.level);
    if (params.status) q.set('status', params.status);
    if (params.search) q.set('search', params.search);
    if (params.page) q.set('page', String(params.page));
    if (params.limit) q.set('limit', String(params.limit));
    const qs = q.toString();
    return cachedFetch(
      `bank:list:${qs}`,
      () =>
        request<{
          items: WordBankItem[];
          total: number;
          page: number;
          limit: number;
          hasMore: boolean;
        }>(`/api/word-bank?${qs}`),
      60_000
    );
  },
  getWordBankStats: () =>
    cachedFetch(
      'bank:stats',
      () =>
        request<{
          tiers: Record<string, WordBankTierStats>;
          daily?: { limit: number; used: number; remaining: number };
        }>('/api/word-bank/stats'),
      60_000
    ),
  setWordBankDailyLimit: async (limit: number) => {
    const res = await request<{ limit: number }>('/api/word-bank/daily-limit', {
      method: 'POST',
      body: JSON.stringify({ limit }),
    });
    invalidateSwrPrefix('bank:stats');
    return res;
  },
  getDailyQuests: () => cachedFetch('quests', () => request<DailyQuestsResponse>('/api/daily-quests'), 30_000),
  getReadings: () => cachedFetch('readings', () => request<{ items: ReadingArticle[] }>('/api/reading'), 60_000),
  createReading: async (payload: { title?: string; level?: string; content: string }) => {
    const res = await request<{ item: ReadingArticle }>('/api/reading', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    invalidateSwrPrefix('readings', 'placement:status');
    return res;
  },
  generateReading: async (level = 'B1') => {
    const res = await request<{ item: ReadingArticle }>('/api/reading/generate', {
      method: 'POST',
      body: JSON.stringify({ level }),
    });
    invalidateSwrPrefix('readings', 'placement:status');
    return res;
  },
  deleteReading: async (id: number) => {
    const res = await request<{ deleted: boolean }>(`/api/reading/${id}`, { method: 'DELETE' });
    invalidateSwrPrefix('readings');
    return res;
  },
  getWordBankDetail: (word: string) =>
    cachedFetch(
      `bank:detail:${word.toLowerCase()}`,
      () =>
        request<{
          ok: boolean;
          cached: boolean;
          meta: { word: string; pos: string; level: string; tier: string; status: string };
          result: DeepLookupEntry;
        }>(`/api/word-bank/${encodeURIComponent(word)}`),
      300_000
    ),
  addVocabFromBank: async (
    word: string,
    status: 'learning' | 'mastered' = 'learning',
    markKnown = false
  ) => {
    const res = await request<{ item: VocabItem }>('/api/vocab/from-bank', {
      method: 'POST',
      body: JSON.stringify({ word, status, mark_known: markKnown || undefined }),
    });
    invalidateSwrPrefix('vocab:', 'bank:', 'quests', 'placement:status');
    return res;
  },
  saveProgress: async (payload: {
    video_id: number;
    segment_idx: number;
    mode: 'dictation' | 'shadowing';
    score: number;
  }) => {
    const res = await request<{ saved: boolean; score: number }>('/api/progress', { method: 'POST', body: JSON.stringify(payload) });
    invalidateSwrPrefix('videos', `videos:${payload.video_id}`, 'quests', 'placement:status');
    return res;
  },
  getSettings: () => cachedFetch('settings', () => request<{ hasGeminiKey: boolean }>('/api/settings'), 300_000),
  saveSettings: async (geminiApiKey: string) => {
    const res = await request<{ hasGeminiKey: boolean }>('/api/settings', {
      method: 'POST',
      body: JSON.stringify({ geminiApiKey }),
    });
    invalidateSwrPrefix('settings');
    return res;
  },
  checkUpdate: () =>
    request<{
      currentVersion: string;
      latestVersion?: string;
      hasUpdate: boolean;
      downloadUrl?: string;
      releaseUrl?: string;
    }>('/api/update/check'),
  applyUpdate: () =>
    request<{ updated: boolean; version: string }>('/api/update/apply', { method: 'POST' }),
};
