import { getSettings, normalizeServerUrl, patchSettings } from '../shared/storage';
import { fetchYouTubeTranscript } from './transcript';
import type {
  AuthUser,
  BgRequest,
  BgResponse,
  ContextExplainResult,
  LookupResult,
} from '../shared/types';

const lookupCache = new Map<string, { at: number; data: LookupResult }>();
const CACHE_TTL_MS = 5 * 60 * 1000;

async function apiFetch<T>(
  baseUrl: string,
  path: string,
  token: string,
  init?: RequestInit,
  timeoutMs = 15000
): Promise<BgResponse<T>> {
  const url = `${normalizeServerUrl(baseUrl)}${path}`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init?.headers as Record<string, string>) || {}),
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  try {
    const res = await fetch(url, {
      ...init,
      headers,
      credentials: 'include',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return {
        ok: false,
        error: 'Server EchoLine chưa có endpoint mới (cần build & cập nhật binary trên Orange Pi Lite).',
        status: res.status,
      };
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg =
        (data as { error?: string }).error ||
        (res.status === 401
          ? 'Chưa đăng nhập EchoLine. Mở icon extension để đăng nhập.'
          : `Lỗi server (HTTP ${res.status})`);
      return { ok: false, error: msg, status: res.status };
    }
    return { ok: true, data: data as T };
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === 'TimeoutError';
    return {
      ok: false,
      error: isTimeout
        ? 'Server EchoLine phản hồi quá lâu. Kiểm tra kết nối Orange Pi Lite.'
        : 'Không kết nối được EchoLine. Kiểm tra URL server và mạng.',
    };
  }
}

const translateCache = new Map<string, string>();

async function fastTranslateEnVi(text: string): Promise<string> {
  const clean = text.trim();
  if (!clean) return '';
  const cached = translateCache.get(clean);
  if (cached) return cached;

  // 1. Direct Google Translate endpoint (fastest, ~80-150ms, zero Tailscale hop)
  try {
    const res = await fetch(
      `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=vi&dt=t&q=${encodeURIComponent(clean)}`,
      { signal: AbortSignal.timeout(4000) }
    );
    if (res.ok) {
      const val = (await res.json()) as [Array<[string, string]>];
      const tr = (val?.[0] || []).map((c) => c?.[0] || '').join('').trim();
      if (tr && tr.toLowerCase() !== clean.toLowerCase()) {
        translateCache.set(clean, tr);
        if (translateCache.size > 500) {
          const oldest = translateCache.keys().next().value;
          if (oldest) translateCache.delete(oldest);
        }
        return tr;
      }
    }
  } catch {
    // fallback below
  }

  // 2. Fallback: MyMemory free API
  try {
    const res = await fetch(
      `https://api.mymemory.translated.net/get?q=${encodeURIComponent(clean)}&langpair=en|vi`,
      { signal: AbortSignal.timeout(4500) }
    );
    if (res.ok) {
      const val = (await res.json()) as { responseData?: { translatedText?: string } };
      const tr = (val.responseData?.translatedText || '').trim();
      if (tr && tr.toLowerCase() !== clean.toLowerCase()) {
        translateCache.set(clean, tr);
        return tr;
      }
    }
  } catch {
    // fallback below
  }

  return '';
}

async function fastTranslateBatchEnVi(texts: string[]): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  const missing: string[] = [];

  for (const raw of texts) {
    const clean = raw.trim();
    if (!clean) continue;
    const cached = translateCache.get(clean);
    if (cached) {
      result[clean] = cached;
    } else if (!missing.includes(clean)) {
      missing.push(clean);
    }
  }
  if (!missing.length) return result;

  // Send one newline-joined batch request (~90% fewer requests, avoids 429 & improves context)
  const joined = missing.map((t) => t.replace(/\r?\n/g, ' ')).join('\n');
  try {
    const res = await fetch(
      `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=vi&dt=t&q=${encodeURIComponent(joined)}`,
      { signal: AbortSignal.timeout(6000) }
    );
    if (res.ok) {
      const val = (await res.json()) as [Array<[string, string]>];
      const fullTr = (val?.[0] || []).map((c) => c?.[0] || '').join('');
      const lines = fullTr.split('\n').map((s) => s.trim());
      if (lines.length === missing.length) {
        for (let i = 0; i < missing.length; i++) {
          const src = missing[i];
          const tr = lines[i];
          if (tr) {
            result[src] = tr;
            translateCache.set(src, tr);
          }
        }
        if (translateCache.size > 600) {
          const keys = Array.from(translateCache.keys()).slice(0, 150);
          for (const k of keys) translateCache.delete(k);
        }
        return result;
      }
    }
  } catch {
    // Fall back to individual translation below
  }

  for (const src of missing.slice(0, 5)) {
    const tr = await fastTranslateEnVi(src);
    if (tr) result[src] = tr;
  }
  return result;
}

async function handleMessage(msg: BgRequest): Promise<BgResponse> {
  const settings = await getSettings();

  switch (msg.type) {
    case 'HEALTH': {
      return apiFetch<{ ok: boolean; db?: string; version?: string }>(
        msg.serverUrl || settings.serverUrl,
        '/api/health',
        ''
      );
    }

    case 'GET_STATUS': {
      const res = await apiFetch<{ user: AuthUser | null }>(
        settings.serverUrl,
        '/api/auth/me',
        settings.token
      );
      if (res.ok && res.data.user) {
        if (res.data.user.username !== settings.username) {
          await patchSettings({ username: res.data.user.username });
        }
      }
      return res;
    }

    case 'LOGIN': {
      const cleanUrl = normalizeServerUrl(msg.serverUrl);
      const res = await apiFetch<{ token?: string; user: AuthUser }>(
        cleanUrl,
        '/api/auth/login',
        '',
        {
          method: 'POST',
          body: JSON.stringify({ username: msg.username, password: msg.password }),
        }
      );
      if (res.ok) {
        lookupCache.clear();
        await patchSettings({
          serverUrl: cleanUrl,
          token: res.data.token || '',
          username: res.data.user.username,
        });
      }
      return res;
    }

    case 'LOGOUT': {
      await apiFetch(settings.serverUrl, '/api/auth/logout', settings.token, { method: 'POST' });
      lookupCache.clear();
      await patchSettings({ token: '', username: '' });
      return { ok: true, data: { loggedOut: true } };
    }

    case 'LOOKUP': {
      const key = `${settings.serverUrl}|${msg.sl}->${msg.tl}|${msg.word.toLowerCase()}|${msg.sentence}`;
      const cached = lookupCache.get(key);
      if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
        return { ok: true, data: cached.data };
      }
      const params = new URLSearchParams({
        word: msg.word,
        sl: msg.sl,
        tl: msg.tl,
      });
      if (msg.sentence) params.set('sentence', msg.sentence);

      const res = await apiFetch<LookupResult>(
        settings.serverUrl,
        `/api/lookup?${params.toString()}`,
        settings.token
      );
      if (res.ok) {
        lookupCache.set(key, { at: Date.now(), data: res.data });
      }
      return res;
    }

    case 'TRANSLATE': {
      const direct = await fastTranslateEnVi(msg.text);
      if (direct) {
        return { ok: true, data: { translation: direct } };
      }
      const params = new URLSearchParams({ text: msg.text });
      return apiFetch<{ translation: string }>(
        settings.serverUrl,
        `/api/lookup/translate?${params.toString()}`,
        settings.token,
        undefined,
        8000
      );
    }

    case 'TRANSLATE_BATCH': {
      const translations = await fastTranslateBatchEnVi(msg.texts);
      if (Object.keys(translations).length > 0) {
        return { ok: true, data: { translations } };
      }
      return { ok: false, error: 'Không dịch được batch phụ đề (Google Translate không phản hồi).' };
    }

    case 'GET_YT_TRANSCRIPT': {
      try {
        const result = await fetchYouTubeTranscript(msg.videoId, settings.serverUrl, settings.token);
        if (!result.cues.length) {
          return { ok: false, error: 'Video không có phụ đề.' };
        }
        return { ok: true, data: result };
      } catch {
        return { ok: false, error: 'Không tải được transcript YouTube.' };
      }
    }

    case 'CONTEXT_EXPLAIN': {
      const fast = await apiFetch<ContextExplainResult>(
        settings.serverUrl,
        '/api/lookup/context-explain',
        settings.token,
        {
          method: 'POST',
          body: JSON.stringify({ word: msg.word, sentence: msg.sentence }),
        }
      );
      if (fast.ok && (fast.data?.explanation || fast.data?.sentenceTranslation || fast.data?.examples?.length)) {
        return fast;
      }

      // Fallback for older EchoLine servers without /api/lookup/context-explain
      const isMissingEndpoint = !fast.ok && (fast.status === 404 || fast.error.includes('chưa có endpoint mới'));
      if (!isMissingEndpoint) {
        return fast;
      }

      const deep = await apiFetch<{
        ok: boolean;
        error?: string;
        result?: {
          meaning?: string;
          definition?: string;
          level?: string;
          collocations?: string[];
          samples?: Array<{ sentence: string; why: string }>;
          usage?: Array<{ part: string; sentence: string; note: string }>;
        };
      }>(settings.serverUrl, '/api/lookup/deep', settings.token, {
        method: 'POST',
        body: JSON.stringify({ term: msg.word }),
      }, 35000);

      if (!deep.ok) return deep;
      if (!deep.data.ok || !deep.data.result) {
        return { ok: false, error: deep.data.error || 'Không lấy được giải thích AI từ server.' };
      }

      const r = deep.data.result;
      const examples = (r.samples?.length ? r.samples : r.usage || [])
        .slice(0, 2)
        .map((item) => ({
          en: item.sentence,
          vi: 'why' in item ? item.why : item.note,
        }));
      const explanationParts = [
        r.level ? `[${r.level}]` : '',
        r.definition || r.meaning || '',
      ].filter(Boolean);

      return {
        ok: true,
        data: {
          explanation: explanationParts.join(' '),
          sentenceTranslation: r.collocations?.length
            ? `Cụm từ hay dùng: ${r.collocations.slice(0, 4).join(' · ')}`
            : '',
          examples,
        },
      };
    }

    case 'CHECK_VOCAB': {
      const target = msg.word.trim().toLowerCase();
      if (!target) {
        return { ok: true, data: { saved: false } };
      }
      const res = await apiFetch<{ items?: Array<{ word?: string }> }>(
        settings.serverUrl,
        `/api/vocab?q=${encodeURIComponent(target)}`,
        settings.token
      );
      if (!res.ok) return { ok: true, data: { saved: false } };
      const saved = Boolean(
        res.data.items?.some((item) => (item.word || '').trim().toLowerCase() === target)
      );
      return { ok: true, data: { saved } };
    }

    case 'SAVE_VOCAB': {
      return apiFetch(settings.serverUrl, '/api/vocab', settings.token, {
        method: 'POST',
        body: JSON.stringify(msg.payload),
      });
    }

    case 'TOGGLE_DOMAIN': {
      const set = new Set(settings.disabledDomains);
      if (msg.disabled) {
        set.add(msg.domain);
      } else {
        set.delete(msg.domain);
      }
      const updated = await patchSettings({ disabledDomains: Array.from(set) });
      return { ok: true, data: { disabledDomains: updated.disabledDomains } };
    }
  }
}

chrome.runtime.onMessage.addListener((msg: BgRequest, _sender, sendResponse) => {
  handleMessage(msg)
    .then(sendResponse)
    .catch((err) => {
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : 'Lỗi không xác định.',
      });
    });
  return true;
});
