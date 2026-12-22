import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EFFORT_THRESHOLDS,
  buildRadarSegments,
  calcLevelProgress,
  detectWeakestSkill,
  effortToMomentum,
  sigmaToStability,
} from './cefrStats.ts';

test('sigmaToStability matches reference values and clamps bounds', () => {
  assert.equal(Number(sigmaToStability(0.44).toFixed(2)), 4.4);
  assert.equal(Number(sigmaToStability(0.55).toFixed(2)), 2.75);
  assert.equal(sigmaToStability(0.1), 6.5);
  assert.equal(sigmaToStability(1.2), 0.5);
});

test('effortToMomentum uses real thresholds and caps at 6.5', () => {
  const half = effortToMomentum({
    new_vocab_7d: EFFORT_THRESHOLDS.new_vocab_7d / 2,
    new_segments: EFFORT_THRESHOLDS.new_segments / 2,
    new_readings: EFFORT_THRESHOLDS.new_readings / 2,
  });
  assert.equal(Number(half.ratio.toFixed(2)), 0.5);
  assert.equal(Number(half.value.toFixed(2)), 3.5);

  const maxed = effortToMomentum({
    new_vocab_7d: 999,
    new_segments: 999,
    new_readings: 999,
  });
  assert.equal(maxed.ratio, 1);
  assert.equal(maxed.value, 6.5);

  const empty = effortToMomentum(null);
  assert.equal(empty.ratio, 0);
  assert.equal(empty.value, 0.5);
});

test('calcLevelProgress computes A2 progress and handles C2 cap', () => {
  const a2 = calcLevelProgress(1.69);
  assert.equal(a2.level, 'A2');
  assert.equal(a2.nextLevel, 'B1');
  assert.equal(a2.percent, 19);

  const c2 = calcLevelProgress(6.5);
  assert.equal(c2.level, 'C2');
  assert.equal(c2.nextLevel, null);
  assert.equal(c2.percent, 100);
});

test('buildRadarSegments bridges missing vertex with dashed line instead of pulling to 0', () => {
  const seg = buildRadarSegments([3.5, null, 2.5, 4.0], 180, 160, 100);
  assert.equal(seg.points[1], null);
  assert.equal(seg.solidEdges.length, 2);
  assert.equal(seg.dashedBridges.length, 1);
});

test('detectWeakestSkill ignores null skills and flags boundary proximity', () => {
  const weak = detectWeakestSkill({
    vocab: null,
    grammar: 2.1,
    listening: 1.45,
    reading: 1.9,
  });
  assert.ok(weak);
  assert.equal(weak.skill, 'listening');
  assert.equal(weak.nearBoundary, true);
  assert.equal(detectWeakestSkill({ vocab: null }), null);
});
