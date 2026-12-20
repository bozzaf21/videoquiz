import { parseTimedTextBody } from '../shared/transcript';
import type { TranscriptCue } from '../shared/types';

interface CaptionTrack {
  baseUrl?: string;
  languageCode?: string;
  kind?: string;
}

const transcriptCache = new Map<string, TranscriptCue[]>();

function extractCaptionTracks(html: string): CaptionTrack[] {
  const marker = '"captionTracks":';
  const startIdx = html.indexOf(marker);
  if (startIdx === -1) return [];
  const arrStart = html.indexOf('[', startIdx + marker.length);
  if (arrStart === -1) return [];

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = arrStart; i < html.length; i++) {
    const ch = html[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(arrStart, i + 1)) as CaptionTrack[];
        } catch {
          return [];
        }
      }
    }
  }
  return [];
}

export async function fetchYouTubeTranscript(
  videoId: string,
  serverUrl?: string,
  token?: string
): Promise<{ cues: TranscriptCue[]; source: string }> {
  if (!videoId || !/^[a-zA-Z0-9_-]{6,20}$/.test(videoId)) return { cues: [], source: '' };
  const cached = transcriptCache.get(videoId);
  if (cached) return { cues: cached, source: 'cache' };

  // 1. Primary: EchoLine server (Orange Pi Lite) uses Rust InnerTube ANDROID/IOS client
  if (serverUrl) {
    try {
      const headers: Record<string, string> = {};
      if (token) headers['Authorization'] = `Bearer ${token}`;
      const res = await fetch(
        `${serverUrl.replace(/\/+$/, '')}/api/videos/transcript?videoId=${encodeURIComponent(videoId)}`,
        {
          headers,
          credentials: 'include',
          signal: AbortSignal.timeout(9000),
        }
      );
      const ct = res.headers.get('content-type') || '';
      if (res.ok && ct.includes('application/json')) {
        const data = (await res.json()) as { cues?: TranscriptCue[] };
        if (data.cues?.length) {
          transcriptCache.set(videoId, data.cues);
          if (transcriptCache.size > 10) {
            const oldest = transcriptCache.keys().next().value;
            if (oldest) transcriptCache.delete(oldest);
          }
          return { cues: data.cues, source: 'orangepi' };
        }
      }
    } catch {
      // Fall through to direct YouTube HTML fallback
    }
  }

  let tracks: CaptionTrack[] = [];
  try {
    const watchRes = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, {
      signal: AbortSignal.timeout(10000),
    });
    if (watchRes.ok) {
      tracks = extractCaptionTracks(await watchRes.text()).filter((t) => t.baseUrl);
    }
  } catch {
    // ignore
  }
  if (!tracks.length) return { cues: [], source: '' };

  const chosen =
    tracks.find((t) => (t.languageCode || '').startsWith('en') && t.kind !== 'asr') ||
    tracks.find((t) => (t.languageCode || '').startsWith('en')) ||
    tracks[0];

  const baseUrl = chosen.baseUrl!;
  for (const url of [
    baseUrl.includes('fmt=') ? baseUrl : `${baseUrl}&fmt=json3`,
    baseUrl.replace(/&fmt=[^&]+/, ''),
  ]) {
    try {
      const ttRes = await fetch(url, { signal: AbortSignal.timeout(10000) });
      if (!ttRes.ok) continue;
      const cues = parseTimedTextBody(await ttRes.text());
      if (cues.length) {
        transcriptCache.set(videoId, cues);
        if (transcriptCache.size > 10) {
          const oldest = transcriptCache.keys().next().value;
          if (oldest) transcriptCache.delete(oldest);
        }
        return { cues, source: 'youtube-html' };
      }
    } catch {
      continue;
    }
  }
  return { cues: [], source: '' };
}
