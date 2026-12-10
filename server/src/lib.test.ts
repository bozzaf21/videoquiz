import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { extractYouTubeId, parseSubtitles, parseTimedTextXml, selectCaptionTrack } from './services/youtube.js';
import { calculateNextSrs } from './services/srs.js';
import { createDatabase } from './db.js';

describe('extractYouTubeId', () => {
  it('extracts from standard, short, embed, and raw IDs', () => {
    assert.equal(extractYouTubeId('https://www.youtube.com/watch?v=UF8uR6Z6KLc'), 'UF8uR6Z6KLc');
    assert.equal(extractYouTubeId('https://youtu.be/arj7oStGLkU?t=12'), 'arj7oStGLkU');
    assert.equal(extractYouTubeId('https://www.youtube.com/shorts/UF8uR6Z6KLc'), 'UF8uR6Z6KLc');
    assert.equal(extractYouTubeId('UF8uR6Z6KLc'), 'UF8uR6Z6KLc');
    assert.equal(extractYouTubeId('https://example.com/not-youtube'), null);
  });
});

describe('parseSubtitles', () => {
  it('parses SRT and VTT cues with tags stripped', () => {
    const srt = `1
00:00:01,500 --> 00:00:04,200
<i>Hello</i> world!

2
00:00:05,000 --> 00:00:08,000
Second line
continues here.`;
    const segs = parseSubtitles(srt);
    assert.equal(segs.length, 2);
    assert.equal(segs[0].start_sec, 1.5);
    assert.equal(segs[0].end_sec, 4.2);
    assert.equal(segs[0].text, 'Hello world!');
    assert.equal(segs[1].text, 'Second line continues here.');

    const vtt = `WEBVTT

00:10.000 --> 00:13.500 align:start
Testing WebVTT cues.`;
    const vttSegs = parseSubtitles(vtt);
    assert.equal(vttSegs.length, 1);
    assert.equal(vttSegs[0].start_sec, 10);
    assert.equal(vttSegs[0].text, 'Testing WebVTT cues.');
  });
});

describe('selectCaptionTrack', () => {
  it('prefers manual English, then auto English, then any auto-generated track', () => {
    const tracks = [
      { baseUrl: 'https://t/vi', languageCode: 'vi' },
      { baseUrl: 'https://t/ja-asr', languageCode: 'ja', kind: 'asr' },
      { baseUrl: 'https://t/en-asr', languageCode: 'en', kind: 'asr' },
    ];
    assert.equal(selectCaptionTrack(tracks, 'en')?.baseUrl, 'https://t/en-asr');
    assert.equal(selectCaptionTrack(tracks.slice(0, 2), 'en')?.baseUrl, 'https://t/ja-asr');
    assert.equal(
      selectCaptionTrack([...tracks, { baseUrl: 'https://t/en-manual', languageCode: 'en' }], 'en')?.baseUrl,
      'https://t/en-manual'
    );
  });
});

describe('parseTimedTextXml', () => {
  it('merges word-level auto-captions into sentence/pause segments without overlap', () => {
    const xml = `<timedtext format="3"><body>
      <p t="1309" d="2020">[music]</p>
      <p t="12900" d="7100"><s>&gt;&gt; All</s><s t="100"> right.</s><s t="1100"> My</s><s t="2000"> name</s><s t="2300"> is</s></p>
      <p t="16299" d="4901"><s>Potato.</s><s t="1101"> I</s><s t="1401"> work</s><s t="2101"> here.</s></p>
    </body></timedtext>`;
    const segs = parseTimedTextXml(xml);
    assert.equal(segs.length, 2);
    assert.equal(segs[0].text, 'All right. My name is Potato.');
    assert.equal(segs[0].start_sec, 12.9);
    assert.ok(segs[0].end_sec <= segs[1].start_sec);
    assert.equal(segs[1].text, 'I work here.');
  });
});

describe('calculateNextSrs', () => {
  it('handles again, hard, and good ratings and promotes to mastered at box 5', () => {
    const now = new Date('2026-12-09T00:00:00.000Z');
    const base = { status: 'new' as const, box: 1, interval_days: 0, ease_factor: 2.5, repetition_count: 0 };

    const g1 = calculateNextSrs(base, 'good', now);
    assert.equal(g1.box, 2);
    assert.equal(g1.interval_days, 3);
    assert.equal(g1.status, 'learning');

    const g2 = calculateNextSrs(g1, 'good', now);
    assert.equal(g2.box, 3);
    assert.equal(g2.interval_days, 7.5);

    const h = calculateNextSrs(g2, 'hard', now);
    assert.equal(h.box, 3);
    assert.equal(h.interval_days, 9);

    const a = calculateNextSrs(h, 'again', now);
    assert.equal(a.box, 1);
    assert.equal(a.interval_days, 1);

    const mastered = calculateNextSrs({ ...base, box: 4, interval_days: 6.3, status: 'learning' }, 'good', now);
    assert.equal(mastered.box, 5);
    assert.equal(mastered.status, 'mastered');
  });
});

describe('SQLite database seed', () => {
  it('seeds sample videos and segments into in-memory DB', async () => {
    const db = createDatabase(':memory:');
    await db.init();
    const videos = await db.query('SELECT * FROM videos');
    const segs = await db.query('SELECT * FROM segments');
    assert.equal(videos.length, 2);
    assert.ok(segs.length >= 14);
  });
});
