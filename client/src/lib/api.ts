import { supabase } from './supabase';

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
  created_at: string;
}

export type SrsRating = 'again' | 'hard' | 'good';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let authHeader: Record<string, string> = {};
  if (supabase) {
    const { data } = await supabase.auth.getSession();
    if (data.session?.access_token) {
      authHeader = { Authorization: `Bearer ${data.session.access_token}` };
    }
  }

  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...authHeader, ...(init?.headers ?? {}) },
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
  getVideos: () => request<{ videos: Video[] }>('/api/videos'),
  getVideo: (id: number) =>
    request<{ video: Video; segments: Segment[]; progress: ProgressEntry[] }>(`/api/videos/${id}`),
  importVideo: (payload: { url: string; title?: string; subtitleText?: string; lang?: string }) =>
    request<{ video: Video; alreadyExists?: boolean; segmentCount?: number }>('/api/videos/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteVideo: (id: number) => request<{ deleted: boolean }>(`/api/videos/${id}`, { method: 'DELETE' }),
  lookupWord: (word: string, sentence?: string) => {
    const params = new URLSearchParams({ word });
    if (sentence) params.set('sentence', sentence);
    return request<LookupResponse>(`/api/lookup?${params.toString()}`);
  },
  translateSentence: (text: string) =>
    request<{ translation: string }>(`/api/lookup/translate?text=${encodeURIComponent(text)}`),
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
