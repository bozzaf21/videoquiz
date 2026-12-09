export interface ParsedSegment {
  start_sec: number;
  end_sec: number;
  text: string;
}

export function extractYouTubeId(input: string): string | null {
  const trimmed = input.trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(trimmed)) return trimmed;

  try {
    const url = new URL(trimmed);
    const host = url.hostname.replace(/^www\./, '');
    if (host === 'youtu.be') {
      const id = url.pathname.slice(1).split('/')[0];
      return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
      const v = url.searchParams.get('v');
      if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v;
      const parts = url.pathname.split('/').filter(Boolean);
      if (['embed', 'shorts', 'live'].includes(parts[0]) && parts[1] && /^[A-Za-z0-9_-]{11}$/.test(parts[1])) {
        return parts[1];
      }
    }
  } catch {
    return null;
  }
  return null;
}

function parseTimestamp(raw: string): number {
  const clean = raw.trim().replace(',', '.');
  const parts = clean.split(':').map(Number);
  if (parts.some((n) => Number.isNaN(n))) return NaN;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return NaN;
}

export function parseSubtitles(raw: string): ParsedSegment[] {
  const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/^WEBVTT[^\n]*\n?/i, '').trim();
  if (!normalized) return [];

  const blocks = normalized.split(/\n{2,}/);
  const segments: ParsedSegment[] = [];

  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) continue;

    const timeIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeIdx === -1) continue;

    const [startRaw, endPart] = lines[timeIdx].split('-->');
    const endRaw = endPart?.trim().split(/\s+/)[0] ?? '';
    const start_sec = parseTimestamp(startRaw);
    const end_sec = parseTimestamp(endRaw);
    if (Number.isNaN(start_sec) || Number.isNaN(end_sec) || end_sec <= start_sec) continue;

    const text = lines
      .slice(timeIdx + 1)
      .join(' ')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (text) {
      segments.push({ start_sec, end_sec, text });
    }
  }

  return segments;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/\s+/g, ' ')
    .trim();
}

export async function fetchYouTubeMetadata(youtubeId: string): Promise<{ title: string; channel: string; thumbnail_url: string }> {
  const thumbnail_url = `https://i.ytimg.com/vi/${youtubeId}/hqdefault.jpg`;
  try {
    const res = await fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${youtubeId}`)}&format=json`,
      { signal: AbortSignal.timeout(8000) }
    );
    if (res.ok) {
      const data = (await res.json()) as { title?: string; author_name?: string; thumbnail_url?: string };
      return {
        title: data.title?.trim() || `YouTube Video (${youtubeId})`,
        channel: data.author_name?.trim() || 'YouTube',
        thumbnail_url: data.thumbnail_url || thumbnail_url,
      };
    }
  } catch {
    // Fallback to minimal metadata when oEmbed is unavailable
  }
  return { title: `YouTube Video (${youtubeId})`, channel: 'YouTube', thumbnail_url };
}

export interface CaptionTrack {
  baseUrl: string;
  languageCode: string;
  kind?: string;
}

export function selectCaptionTrack(tracks: CaptionTrack[], preferredLang = 'en'): CaptionTrack | null {
  if (!tracks.length) return null;
  return (
    tracks.find((t) => t.languageCode.startsWith(preferredLang) && t.kind !== 'asr') ??
    tracks.find((t) => t.languageCode.startsWith(preferredLang) && t.kind === 'asr') ??
    tracks.find((t) => t.kind === 'asr') ??
    tracks[0]
  );
}

function clampSegmentOverlaps(segments: ParsedSegment[]): ParsedSegment[] {
  for (let i = 0; i < segments.length - 1; i++) {
    const curr = segments[i];
    const next = segments[i + 1];
    if (next.start_sec > curr.start_sec && curr.end_sec > next.start_sec) {
      curr.end_sec = next.start_sec;
    }
  }
  return segments;
}

function cleanCueText(raw: string): string {
  return decodeHtmlEntities(raw.replace(/<[^>]+>/g, ''))
    .replace(/^>>\s*/, '')
    .trim();
}

export function parseTimedTextXml(xml: string): ParsedSegment[] {
  const segments: ParsedSegment[] = [];
  const textRegex = /<text\s+start="([\d.]+)"(?:\s+dur="([\d.]+)")?[^>]*>([\s\S]*?)<\/text>/g;
  let m: RegExpExecArray | null;

  while ((m = textRegex.exec(xml)) !== null) {
    const start_sec = Number(m[1]);
    const dur = Number(m[2] || '3');
    const text = cleanCueText(m[3].replace(/<[^>]+>/g, ' '));
    if (text && !/^\[[^\]]+\]$/.test(text) && !Number.isNaN(start_sec)) {
      segments.push({
        start_sec: Math.round(start_sec * 100) / 100,
        end_sec: Math.round((start_sec + Math.max(dur, 1)) * 100) / 100,
        text,
      });
    }
  }

  // YouTube timedtext format="3" (used by ANDROID InnerTube & auto-captions): <p t="ms" d="ms"><s>word</s>...</p>
  if (!segments.length) {
    const words: Array<{ startMs: number; text: string }> = [];
    const plainLines: ParsedSegment[] = [];
    const pRegex = /<p\b[^>]*\bt="(\d+)"[^>]*>([\s\S]*?)<\/p>/g;

    while ((m = pRegex.exec(xml)) !== null) {
      const tag = m[0].slice(0, m[0].indexOf('>'));
      const dMatch = tag.match(/\bd="(\d+)"/);
      const pStartMs = Number(m[1]);
      const pDurMs = Number(dMatch?.[1] || '3000');
      const inner = m[2];
      const rawLine = cleanCueText(inner);
      if (!rawLine || /^\[[^\]]+\]$/.test(rawLine) || Number.isNaN(pStartMs)) continue;

      const sRegex = /<s\b([^>]*)>([\s\S]*?)<\/s>/g;
      let sm: RegExpExecArray | null;
      let foundS = false;
      while ((sm = sRegex.exec(inner)) !== null) {
        foundS = true;
        const tMatch = sm[1].match(/\bt="(\d+)"/);
        const offsetMs = tMatch ? Number(tMatch[1]) : 0;
        const wText = cleanCueText(sm[2]);
        if (wText && !/^\[[^\]]+\]$/.test(wText)) {
          words.push({ startMs: pStartMs + offsetMs, text: wText });
        }
      }

      if (!foundS) {
        plainLines.push({
          start_sec: Math.round((pStartMs / 1000) * 100) / 100,
          end_sec: Math.round(((pStartMs + Math.max(pDurMs, 800)) / 1000) * 100) / 100,
          text: rawLine,
        });
      }
    }

    if (words.length > 0) {
      // Group word tokens into natural sentence/pause segments so lines don't cut mid-phrase
      let buf: typeof words = [];
      const flush = (nextStartMs?: number) => {
        if (!buf.length) return;
        const startMs = buf[0].startMs;
        const lastMs = buf[buf.length - 1].startMs;
        const endMs = nextStartMs && nextStartMs > lastMs ? Math.min(lastMs + 650, nextStartMs) : lastMs + 650;
        const text = buf.map((w) => w.text).join(' ').replace(/\s+/g, ' ').trim();
        if (text) {
          segments.push({
            start_sec: Math.round((startMs / 1000) * 100) / 100,
            end_sec: Math.round((Math.max(endMs, startMs + 500) / 1000) * 100) / 100,
            text,
          });
        }
        buf = [];
      };

      for (let i = 0; i < words.length; i++) {
        const w = words[i];
        const next = words[i + 1];
        buf.push(w);
        const endsSentence = /[.!?]["']?$/.test(w.text) && buf.length >= 3;
        const longPause = next ? next.startMs - w.startMs >= 1200 : true;
        const tooLong = buf.length >= 16;
        if (endsSentence || longPause || tooLong) {
          flush(next?.startMs);
        }
      }
      flush();
    } else {
      segments.push(...plainLines);
    }
  }

  return clampSegmentOverlaps(segments);
}

const INNERTUBE_CLIENTS = [
  {
    name: 'ANDROID',
    version: '20.10.38',
    userAgent: 'com.google.android.youtube/20.10.38 (Linux; U; Android 14)',
  },
  {
    name: 'IOS',
    version: '19.45.4',
    userAgent: 'com.google.ios.youtube/19.45.4 (iPhone16,2; U; CPU iOS 18_1 like Mac OS X)',
  },
  {
    name: 'TVHTML5_SIMPLY_EMBEDDED_PLAYER',
    version: '2.0',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  },
];

async function fetchCaptionTracks(youtubeId: string, preferredLang: string): Promise<{ tracks: CaptionTrack[]; userAgent: string }> {
  for (const client of INNERTUBE_CLIENTS) {
    try {
      const playerRes = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': client.userAgent,
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: client.name,
              clientVersion: client.version,
              hl: preferredLang,
              gl: 'US',
            },
          },
          videoId: youtubeId,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!playerRes.ok) continue;
      const data = (await playerRes.json()) as {
        captions?: { playerCaptionsTracklistRenderer?: { captionTracks?: CaptionTrack[] } };
      };
      const tracks = data?.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? [];
      if (tracks.length > 0) {
        return { tracks, userAgent: client.userAgent };
      }
    } catch {
      continue;
    }
  }

  // Final fallback: parse captionTracks from watch HTML
  try {
    const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    const watchRes = await fetch(`https://www.youtube.com/watch?v=${youtubeId}`, {
      headers: { 'User-Agent': ua, 'Accept-Language': 'en-US,en;q=0.9' },
      signal: AbortSignal.timeout(8000),
    });
    if (watchRes.ok) {
      const html = await watchRes.text();
      const match = html.match(/"captionTracks":(\[[\s\S]*?\])/);
      if (match) {
        const tracks = JSON.parse(match[1]) as CaptionTrack[];
        if (tracks.length > 0) return { tracks, userAgent: ua };
      }
    }
  } catch {
    // Ignore fallback error
  }

  return { tracks: [], userAgent: INNERTUBE_CLIENTS[0].userAgent };
}

// shortcut: uses YouTube InnerTube player clients; cloud datacenter IPs may still require manual .srt/.vtt fallback
export async function fetchYouTubeTranscript(youtubeId: string, preferredLang = 'en'): Promise<ParsedSegment[]> {
  const { tracks, userAgent } = await fetchCaptionTracks(youtubeId, preferredLang);
  const track = selectCaptionTrack(tracks, preferredLang);

  if (!track) {
    throw new Error('Không lấy được phụ đề tự động từ YouTube (video tắt CC hoặc YouTube chặn IP server). Hãy dán hoặc tải lên file .srt / .vtt.');
  }

  const capRes = await fetch(track.baseUrl, {
    headers: { 'User-Agent': userAgent },
    signal: AbortSignal.timeout(10000),
  });
  if (!capRes.ok) {
    throw new Error(`Không tải được nội dung phụ đề (HTTP ${capRes.status}).`);
  }

  const xml = await capRes.text();
  const segments = parseTimedTextXml(xml);

  if (!segments.length) {
    throw new Error('Phụ đề YouTube trả về rỗng. Hãy dán hoặc tải lên file .srt / .vtt.');
  }

  return segments;
}
