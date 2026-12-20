import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTimedTextBody } from './transcript.ts';

test('parseTimedTextBody parses json3 with tOffsetMs and strips noise', () => {
  const json3 = JSON.stringify({
    events: [
      {
        tStartMs: 1000,
        dDurationMs: 2500,
        segs: [
          { utf8: '[Music] >> Hello ', tOffsetMs: 0 },
          { utf8: 'world.', tOffsetMs: 500 },
        ],
      },
      {
        tStartMs: 4200,
        dDurationMs: 1800,
        segs: [
          { utf8: 'How ', tOffsetMs: 0 },
          { utf8: 'are ', tOffsetMs: 300 },
          { utf8: 'you?', tOffsetMs: 600 },
        ],
      },
    ],
  });

  const cues = parseTimedTextBody(json3);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].text, 'Hello world.');
  assert.equal(cues[1].text, 'How are you?');
  assert.ok(cues[0].end <= cues[1].start);
});

test('parseTimedTextBody avoids ending forced breaks on dangling function words', () => {
  const words = [
    'Today', 'we', 'are', 'going', 'to', 'talk', 'about', 'building', 'fast', 'systems',
    'that', 'scale', 'well', 'across', 'many', 'servers', 'in', 'the', 'real', 'world',
  ];
  const json3 = JSON.stringify({
    events: [
      {
        tStartMs: 1000,
        dDurationMs: 6000,
        segs: words.map((w, i) => ({ utf8: `${w} `, tOffsetMs: i * 250 })),
      },
    ],
  });

  const cues = parseTimedTextBody(json3);
  assert.ok(cues.length >= 1);
  for (const cue of cues.slice(0, -1)) {
    const lastWord = cue.text.split(/\s+/).pop()?.toLowerCase();
    assert.notEqual(lastWord, 'the');
    assert.notEqual(lastWord, 'in');
    assert.notEqual(lastWord, 'to');
  }
});

test('parseTimedTextBody parses srv3 XML fallback', () => {
  const xml = `<timedtext><body><p t="1000" d="2000">First line.</p><p t="4000" d="2000">Second line.</p></body></timedtext>`;
  const cues = parseTimedTextBody(xml);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].text, 'First line.');
  assert.equal(cues[1].text, 'Second line.');
});
