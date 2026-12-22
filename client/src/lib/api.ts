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
  getMe: () => request<{ user: AuthUser | null }>('/api/auth/me'),
  login: (username: string, password: string) =>
    request<{ user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  register: (username: string, password: string) =>
    request<{ user: AuthUser }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  getVideos: () => request<{ videos: Video[] }>('/api/videos'),
  getVideo: (id: number) =>
    request<{
      video: Video;
      segments: Segment[];
      progress: ProgressEntry[];
      whisperStatus?: { total: number; done: number; failed?: number; preparing?: boolean; error?: string } | null;
    }>(`/api/videos/${id}`),
  importVideo: (payload: { url: string; title?: string; subtitleText?: string; lang?: string; useWhisper?: boolean }) =>
    request<{ video: Video; alreadyExists?: boolean; segmentCount?: number; whisperChunks?: number }>('/api/videos/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteVideo: (id: number) => request<{ deleted: boolean }>(`/api/videos/${id}`, { method: 'DELETE' }),
  lookupWord: (word: string, sentence?: string) => {
    const params = new URLSearchParams({ word });
    if (sentence) params.set('sentence', sentence);
    return request<LookupResponse>(`/api/lookup?${params.toString()}`);
  },
  translateSentence: (text: string, mode: 'google' | 'gemini' = 'google', context?: string) =>
    request<{ translation: string }>(
      `/api/lookup/translate?text=${encodeURIComponent(text)}${mode === 'gemini' ? '&mode=gemini' : ''}${
        context ? `&context=${encodeURIComponent(context)}` : ''
      }`
    ),
  getDeepRecent: () =>
    request<{ items: Array<{ term: string; result: DeepLookupEntry }> }>('/api/lookup/deep/recent'),
  deepLookup: (term: string) =>
    request<{
      ok: boolean;
      cached?: boolean;
      code?: string;
      error?: string;
      suggestions?: string[];
      result?: DeepLookupEntry;
    }>('/api/lookup/deep', {
      method: 'POST',
      body: JSON.stringify({ term }),
    }),
  getVocab: (status?: string, q?: string) => {
    const params = new URLSearchParams();
    if (status && status !== 'all') params.set('status', status);
    if (q?.trim()) params.set('q', q.trim());
    const qs = params.toString();
    return request<{ items: VocabItem[] }>(`/api/vocab${qs ? `?${qs}` : ''}`);
  },
  getReviewQueue: () =>
    request<{ dueCount: number; newCount: number; readyCount: number; items: VocabItem[] }>('/api/vocab/review'),
  submitReview: (id: number, rating: SrsRating) =>
    request<{ item: VocabItem }>(`/api/vocab/${id}/review`, {
      method: 'POST',
      body: JSON.stringify({ rating }),
    }),
  saveVocab: (payload: Partial<VocabItem> & { word: string }) =>
    request<{ item: VocabItem }>('/api/vocab', { method: 'POST', body: JSON.stringify(payload) }),
  updateVocabStatus: (id: number, status: VocabItem['status']) =>
    request<{ item: VocabItem }>(`/api/vocab/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),
  deleteVocab: (id: number) => request<{ deleted: boolean }>(`/api/vocab/${id}`, { method: 'DELETE' }),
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
    return request<{
      items: WordBankItem[];
      total: number;
      page: number;
      limit: number;
      hasMore: boolean;
    }>(`/api/word-bank?${q.toString()}`);
  },
  getWordBankStats: () =>
    request<{
      tiers: Record<string, WordBankTierStats>;
      daily?: { limit: number; used: number; remaining: number };
    }>('/api/word-bank/stats'),
  setWordBankDailyLimit: (limit: number) =>
    request<{ limit: number }>('/api/word-bank/daily-limit', {
      method: 'POST',
      body: JSON.stringify({ limit }),
    }),
  getDailyQuests: () => request<DailyQuestsResponse>('/api/daily-quests'),
  getReadings: () => request<{ items: ReadingArticle[] }>('/api/reading'),
  createReading: (payload: { title?: string; level?: string; content: string }) =>
    request<{ item: ReadingArticle }>('/api/reading', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  generateReading: (level = 'B1') =>
    request<{ item: ReadingArticle }>('/api/reading/generate', {
      method: 'POST',
      body: JSON.stringify({ level }),
    }),
  deleteReading: (id: number) =>
    request<{ deleted: boolean }>(`/api/reading/${id}`, { method: 'DELETE' }),
  getWordBankDetail: (word: string) =>
    request<{
      ok: boolean;
      cached: boolean;
      meta: { word: string; pos: string; level: string; tier: string; status: string };
      result: DeepLookupEntry;
    }>(`/api/word-bank/${encodeURIComponent(word)}`),
  addVocabFromBank: (
    word: string,
    status: 'learning' | 'mastered' = 'learning',
    markKnown = false
  ) =>
    request<{ item: VocabItem }>('/api/vocab/from-bank', {
      method: 'POST',
      body: JSON.stringify({ word, status, mark_known: markKnown || undefined }),
    }),
  saveProgress: (payload: {
    video_id: number;
    segment_idx: number;
    mode: 'dictation' | 'shadowing';
    score: number;
  }) => request<{ saved: boolean; score: number }>('/api/progress', { method: 'POST', body: JSON.stringify(payload) }),
  getSettings: () => request<{ hasGeminiKey: boolean }>('/api/settings'),
  saveSettings: (geminiApiKey: string) =>
    request<{ hasGeminiKey: boolean }>('/api/settings', {
      method: 'POST',
      body: JSON.stringify({ geminiApiKey }),
    }),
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
