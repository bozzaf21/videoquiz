import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDictationRating, normalizeText } from './grading.ts';

test('normalizeText strips punctuation and collapses whitespace', () => {
  assert.equal(normalizeText('  Hello,   World! '), 'hello world');
});

test('evaluateDictationRating grades exact fast answer as easy', () => {
  const res = evaluateDictationRating('emphasize', 'Emphasize', {
    replays: 1,
    hintsUsed: 0,
    responseTimeMs: 1200,
  });
  assert.equal(res.rating, 'easy');
  assert.equal(res.accuracy, 1);
});

test('evaluateDictationRating rejects typo in short word', () => {
  const res = evaluateDictationRating('slop', 'slap', { replays: 1 });
  assert.equal(res.rating, 'again');
});

test('evaluateDictationRating grades revealed answer as again and 1 hint as hard', () => {
  assert.equal(evaluateDictationRating('journey', '', { revealed: true }).rating, 'again');
  assert.equal(
    evaluateDictationRating('journey', 'journey', { replays: 1, hintsUsed: 1 }).rating,
    'hard'
  );
});
