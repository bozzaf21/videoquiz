import { cachedFetch, invalidateSwrPrefix } from './swrCache';

export type CefrLevel = 'A1' | 'A2' | 'B1' | 'B2' | 'C1' | 'C2';
export type PlacementSkill = 'vocab' | 'grammar' | 'listening' | 'reading';
export type PlacementMode = 'baseline' | 'mini' | 'full';
export type PlacementTrigger = 'none' | 'baseline' | 'mini' | 'full';
export type PlacementQuestionType = 'mcq' | 'dictation' | 'lextale';

export interface EffortProgress {
  new_vocab_7d?: number;
  new_segments?: number;
  new_readings?: number;
  [key: string]: number | undefined;
}

export interface PlacementStatus {
  anchor_cefr: CefrLevel | null;
  anchor_theta: number | null;
  effective_sigma?: number;
  is_stale?: boolean;
  passive_theta: number;
  passive_confidence: number;
  trigger: PlacementTrigger;
  days_since_last: number | null;
  effort_progress?: EffortProgress | null;
}

export interface MicroProbeSubmitPayload {
  question_id: number;
  answer: string;
  time_ms: number;
}

export interface MicroProbeSubmitResponse {
  is_correct: boolean;
  explanation?: string;
  correct_answer?: string;
}

export interface PlacementSnoozeResponse {
  ok: boolean;
  snoozed_until: number;
}

export interface PlacementQuestion {
  id: number;
  skill: PlacementSkill;
  question_type: PlacementQuestionType;
  cefr_level?: number;
  prompt_text: string;
  options?: string[];
  passage?: string;
  audio_url?: string | null;
  target_word?: string | null;
  grammar_point?: string | null;
}

export interface PlacementProgress {
  current: number;
  total?: number;
  min_questions?: number;
  max_questions?: number;
}

export interface PlacementStartResponse {
  session_id: number;
  question: PlacementQuestion;
  progress: PlacementProgress;
  resumed?: boolean;
}

export interface PlacementSkillScores {
  vocab?: number | null;
  grammar?: number | null;
  listening?: number | null;
  reading?: number | null;
}

export interface PlacementWrongItem {
  question_id: number;
  skill: PlacementSkill;
  prompt_text: string;
  user_answer: string;
  correct_answer?: string;
  explanation?: string;
  target_word?: string | null;
  cefr_level?: number;
}

export interface PlacementSummary {
  cefr: CefrLevel;
  theta: number;
  previous_theta?: number | null;
  delta?: number | null;
  skill_scores: PlacementSkillScores;
  wrong_answers?: PlacementWrongItem[];
  question_count?: number;
  correct_count?: number;
}

export interface PlacementAnswerPayload {
  question_id: number;
  answer: string;
  time_ms: number;
  accuracy?: number;
}

export interface PlacementAnswerResponse {
  is_correct: boolean;
  explanation?: string;
  correct_answer?: string;
  finished?: boolean;
  next_question?: PlacementQuestion | null;
  progress?: PlacementProgress;
  summary?: PlacementSummary;
}

export interface PlacementHistoryItem {
  id: number;
  mode: PlacementMode;
  estimated_cefr: CefrLevel;
  current_theta: number;
  skill_scores?: PlacementSkillScores | null;
  question_count: number;
  completed_at: number;
}

export interface PlacementHistoryAnswer {
  question_id: number;
  skill: PlacementSkill;
  cefr_level: number;
  user_answer: string;
  is_correct: boolean;
  accuracy: number;
  prompt_text: string;
  correct_answer: string;
  explanation?: string;
  target_word?: string | null;
}

export interface PlacementHistoryDetail {
  session_id: number;
  answers: PlacementHistoryAnswer[];
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
  }
  return data as T;
}

export function getPlacementAudioUrl(questionId: number): string {
  return `/api/placement/audio/${questionId}`;
}

export const placementApi = {
  getStatus: () =>
    cachedFetch('placement:status', () => request<PlacementStatus>('/api/placement/status'), 60_000),
  snooze: async (days = 7) => {
    const res = await request<PlacementSnoozeResponse>('/api/placement/snooze', {
      method: 'POST',
      body: JSON.stringify({ days }),
    });
    invalidateSwrPrefix('placement:status');
    return res;
  },
  start: (mode: PlacementMode) =>
    request<PlacementStartResponse>('/api/placement/start', {
      method: 'POST',
      body: JSON.stringify({ mode }),
    }),
  answer: async (sessionId: number, payload: PlacementAnswerPayload) => {
    const res = await request<PlacementAnswerResponse>(`/api/placement/${sessionId}/answer`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (res.finished) {
      invalidateSwrPrefix('placement:status', 'placement:history');
    }
    return res;
  },
  getHistory: (): Promise<PlacementHistoryItem[]> =>
    cachedFetch(
      'placement:history',
      async () => {
        const res = await request<PlacementHistoryItem[] | { items?: PlacementHistoryItem[]; history?: PlacementHistoryItem[] }>(
          '/api/placement/history'
        );
        if (Array.isArray(res)) return res;
        return res.items ?? res.history ?? [];
      },
      120_000
    ),
  getHistoryDetail: (sessionId: number) =>
    cachedFetch(
      `placement:history:${sessionId}`,
      () => request<PlacementHistoryDetail>(`/api/placement/history/${sessionId}`),
      300_000
    ),
  getMicroProbe: async (): Promise<PlacementQuestion | null> => {
    const res = await request<PlacementQuestion | { question: PlacementQuestion | null } | null>(
      '/api/placement/micro-probe'
    );
    if (!res) return null;
    if ('question' in res) return res.question ?? null;
    return res;
  },
  submitMicroProbe: async (payload: MicroProbeSubmitPayload) => {
    const res = await request<MicroProbeSubmitResponse>('/api/placement/micro-probe', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    invalidateSwrPrefix('placement:status');
    return res;
  },
};
