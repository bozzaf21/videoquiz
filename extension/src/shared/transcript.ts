import type { TranscriptCue } from './types';

export interface Json3Seg {
  utf8?: string;
  tOffsetMs?: number;
}

export interface Json3Event {
  tStartMs?: number;
  dDurationMs?: number;
  segs?: Json3Seg[];
}

const DANGLING_END_WORDS = new Set([
  'the', 'a', 'an', 'to', 'of', 'in', 'on', 'for', 'with', 'at', 'by', 'from',
  'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'and', 'or', 'but', 'so', 'nor', 'yet',
  'that', 'which', 'who', 'whom', 'whose', 'my', 'your', 'his', 'her', 'its', 'our', 'their',
]);

const BREAK_BEFORE_WORDS = new Set([
  'and', 'but', 'so', 'because', 'however', 'which', 'that', 'when', 'if', 'although', 'while',
  'though', 'unless', 'since', 'until', 'before', 'after',
]);

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function cleanCueText(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/\[(?:music|applause|laughter|cheering|sound|sighs?)\]/gi, ' ')
    .replace(/>>\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeWordKey(w: string): string {
  return w.toLowerCase().replace(/^[^a-z']+|[^a-z']+$/g, '');
}

interface WordToken {
  start: number;
  end: number;
  text: string;
}

export function parseJson3ToWords(data: { events?: Json3Event[] }): WordToken[] {
  const words: WordToken[] = [];
  for (const ev of data.events || []) {
    if (!ev.segs?.length || typeof ev.tStartMs !== 'number') continue;
    const evStart = ev.tStartMs / 1000;
    const evDur = Math.max(0.4, (ev.dDurationMs ?? 2000) / 1000);
    const hasOffsets = ev.segs.some((s) => typeof s.tOffsetMs === 'number');

    if (hasOffsets) {
      for (let i = 0; i < ev.segs.length; i++) {
        const seg = ev.segs[i];
        const cleaned = cleanCueText(seg.utf8 || '');
        if (!cleaned) continue;
        const wStart = evStart + (seg.tOffsetMs ?? 0) / 1000;
        const nextSeg = ev.segs[i + 1];
        const wEnd =
          nextSeg && typeof nextSeg.tOffsetMs === 'number'
            ? Math.max(wStart + 0.12, evStart + nextSeg.tOffsetMs / 1000)
            : Math.max(wStart + 0.35, evStart + evDur);
        const tokens = cleaned.split(/\s+/).filter(Boolean);
        const step = (wEnd - wStart) / Math.max(1, tokens.length);
        tokens.forEach((tok, idx) => {
          words.push({
            start: wStart + idx * step,
            end: wStart + (idx + 1) * step,
            text: tok,
          });
        });
      }
    } else {
      const cleaned = cleanCueText(ev.segs.map((s) => s.utf8 || '').join(''));
      if (!cleaned) continue;
      const tokens = cleaned.split(/\s+/).filter(Boolean);
      const step = evDur / Math.max(1, tokens.length);
      tokens.forEach((tok, idx) => {
        words.push({
          start: evStart + idx * step,
          end: evStart + (idx + 1) * step,
          text: tok,
        });
      });
    }
  }
  return words;
}

export function parseXmlToPieces(xml: string): TranscriptCue[] {
  const pieces: TranscriptCue[] = [];
  const textRe = /<text\s+[^>]*start="([\d.]+)"(?:\s+dur="([\d.]+)")?[^>]*>([\s\S]*?)<\/text>/g;
  let m: RegExpExecArray | null;
  while ((m = textRe.exec(xml)) !== null) {
    const start = parseFloat(m[1]);
    const dur = m[2] ? parseFloat(m[2]) : 2.0;
    const text = cleanCueText(decodeXmlEntities(m[3]));
    if (!text || Number.isNaN(start)) continue;
    pieces.push({ start, end: start + Math.max(0.4, dur), text });
  }
  if (pieces.length) return pieces;

  const pRe = /<p\s+[^>]*t="(\d+)"(?:\s+d="(\d+)")?[^>]*>([\s\S]*?)<\/p>/g;
  while ((m = pRe.exec(xml)) !== null) {
    const start = parseInt(m[1], 10) / 1000;
    const dur = m[2] ? parseInt(m[2], 10) / 1000 : 2.0;
    const text = cleanCueText(decodeXmlEntities(m[3]));
    if (!text || Number.isNaN(start)) continue;
    pieces.push({ start, end: start + Math.max(0.4, dur), text });
  }
  return pieces;
}

function piecesToWords(pieces: TranscriptCue[]): WordToken[] {
  const words: WordToken[] = [];
  for (const p of pieces) {
    const tokens = p.text.split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    const dur = Math.max(0.4, p.end - p.start);
    const step = dur / tokens.length;
    tokens.forEach((tok, idx) => {
      words.push({
        start: p.start + idx * step,
        end: p.start + (idx + 1) * step,
        text: tok,
      });
    });
  }
  return words;
}

function groupWordsIntoSentences(rawWords: WordToken[]): TranscriptCue[] {
  const deduped: WordToken[] = [];
  for (const w of rawWords) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.text === w.text && Math.abs(prev.start - w.start) < 0.08) continue;
    deduped.push(w);
  }
  deduped.sort((a, b) => a.start - b.start);

  const SOFT_WORDS = 11;
  const HARD_WORDS = 20;
  const SOFT_CHARS = 70;
  const HARD_CHARS = 120;
  const PAUSE_GAP_SEC = 0.65;

  const sentences: TranscriptCue[] = [];
  let buf: WordToken[] = [];
  let bufChars = 0;

  const flushCount = (count: number) => {
    if (count <= 0) return;
    const slice = buf.slice(0, count);
    buf = buf.slice(count);
    bufChars = buf.reduce((acc, w) => acc + w.text.length + 1, 0);
    const text = slice.map((w) => w.text).join(' ').trim();
    if (!text) return;
    const start = slice[0].start;
    const end = Math.max(slice[slice.length - 1].end, start + 0.5);
    sentences.push({ start, end, text });
  };

  for (let i = 0; i < deduped.length; i++) {
    const w = deduped[i];
    const next = deduped[i + 1];
    buf.push(w);
    bufChars += w.text.length + (buf.length > 1 ? 1 : 0);

    const endsSentence = /[.!?]["']?$/.test(w.text) && buf.length >= 2;
    const hasPause = next ? next.start - w.end >= PAUSE_GAP_SEC : true;
    const atSoft = buf.length >= SOFT_WORDS || bufChars >= SOFT_CHARS;
    const atHard = buf.length >= HARD_WORDS || bufChars >= HARD_CHARS;
    const endsClause = /[,;:—]["']?$/.test(w.text);
    const nextIsConnector = next ? BREAK_BEFORE_WORDS.has(normalizeWordKey(next.text)) : false;

    if (endsSentence || (hasPause && buf.length >= 3)) {
      flushCount(buf.length);
      continue;
    }

    if (atSoft && (endsClause || nextIsConnector)) {
      flushCount(buf.length);
      continue;
    }

    if (atHard) {
      let cut = buf.length;
      while (cut > 5 && DANGLING_END_WORDS.has(normalizeWordKey(buf[cut - 1].text))) {
        cut--;
      }
      flushCount(cut);
    }
  }
  flushCount(buf.length);

  for (let i = 0; i < sentences.length - 1; i++) {
    if (sentences[i].end > sentences[i + 1].start) {
      sentences[i].end = Math.max(sentences[i].start + 0.25, sentences[i + 1].start);
    }
  }
  return sentences;
}

export function parseTimedTextBody(body: string): TranscriptCue[] {
  const trimmed = body.trim();
  if (!trimmed) return [];
  const words = trimmed.startsWith('{')
    ? parseJson3ToWords(JSON.parse(trimmed) as { events?: Json3Event[] })
    : piecesToWords(parseXmlToPieces(trimmed));
  return groupWordsIntoSentences(words);
}

export function groupPiecesIntoSentences(rawPieces: TranscriptCue[]): TranscriptCue[] {
  return groupWordsIntoSentences(piecesToWords(rawPieces));
}
