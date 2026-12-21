export type LangCode = 'en' | 'vi';

export interface ExtensionSettings {
  serverUrl: string;
  token: string;
  username: string;
  enabled: boolean;
  ytDualSubs: boolean;
  disabledDomains: string[];
  sourceLang: LangCode;
  targetLang: LangCode;
}

export const DEFAULT_SETTINGS: ExtensionSettings = {
  serverUrl: 'http://192.168.1.100:3001',
  token: '',
  username: '',
  enabled: true,
  ytDualSubs: true,
  disabledDomains: [],
  sourceLang: 'en',
  targetLang: 'vi',
};

export interface DefinitionItem {
  partOfSpeech: string;
  definition: string;
  example?: string;
}

export interface LookupResult {
  word: string;
  phonetic: string;
  audioUrl: string;
  partOfSpeech: string;
  definitions: DefinitionItem[];
  viMeaning: string;
  sentenceTranslation?: string;
  phraseInSentence?: string;
  synonyms?: string[];
  level?: string;
}

export interface ContextExplainResult {
  explanation: string;
  sentenceTranslation?: string;
  examples: Array<{ en: string; vi: string }>;
}

export interface AuthUser {
  id: string;
  username: string;
  hasGeminiKey: boolean;
}

export interface TranscriptCue {
  start: number;
  end: number;
  text: string;
}

export type BgRequest =
  | { type: 'LOOKUP'; word: string; sentence: string; sl: LangCode; tl: LangCode }
  | { type: 'TRANSLATE'; text: string }
  | { type: 'TRANSLATE_BATCH'; texts: string[] }
  | { type: 'GET_YT_TRANSCRIPT'; videoId: string }
  | { type: 'CONTEXT_EXPLAIN'; word: string; sentence: string }
  | { type: 'SAVE_VOCAB'; payload: SaveVocabPayload }
  | { type: 'CHECK_VOCAB'; word: string }
  | { type: 'LOGIN'; serverUrl: string; username: string; password: string }
  | { type: 'LOGOUT' }
  | { type: 'GET_STATUS' }
  | { type: 'HEALTH'; serverUrl: string }
  | { type: 'TOGGLE_DOMAIN'; domain: string; disabled: boolean };

export interface SaveVocabPayload {
  word: string;
  phonetic: string;
  part_of_speech: string;
  meaning: string;
  vi_meaning: string;
  audio_url: string;
  example_sentence: string;
}

export type BgResponse<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: string; status?: number };
