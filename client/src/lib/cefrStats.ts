import type { CefrLevel, EffortProgress, PlacementSkill, PlacementSkillScores } from './placementApi.ts';

export const THETA_MIN = 0.5;
export const THETA_MAX = 6.5;
export const STALE_SIGMA_THRESHOLD = 0.55;

/** Mirrors Effort Gate thresholds in portable-web/src/placement/passive.rs */
export const EFFORT_THRESHOLDS = {
  new_vocab_7d: 40,
  new_segments: 15,
  new_readings: 5,
} as const;

export const CEFR_BANDS: ReadonlyArray<{ level: CefrLevel; lower: number; upper: number }> = [
  { level: 'A1', lower: 0.5, upper: 1.5 },
  { level: 'A2', lower: 1.5, upper: 2.5 },
  { level: 'B1', lower: 2.5, upper: 3.5 },
  { level: 'B2', lower: 3.5, upper: 4.5 },
  { level: 'C1', lower: 4.5, upper: 5.5 },
  { level: 'C2', lower: 5.5, upper: 6.5 },
];

export type RadarMode = 'rpg6' | 'cat4';
export type RadarAxisGroup = 'cefr' | 'status';

export interface RadarAxis {
  key: string;
  label: string;
  value: number | null;
  rawText: string;
  group: RadarAxisGroup;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface RadarPolygonSegments {
  points: Array<Point2D | null>;
  solidEdges: Array<[Point2D, Point2D]>;
  dashedBridges: Array<[Point2D, Point2D]>;
}

export interface LevelProgress {
  level: CefrLevel;
  nextLevel: CefrLevel | null;
  progress: number;
  percent: number;
}

export interface WeakestSkillInfo {
  skill: PlacementSkill;
  label: string;
  score: number;
  level: CefrLevel;
  nearBoundary: boolean;
  hint: string;
  to: string;
  cta: string;
}

export const SKILL_META: Record<
  PlacementSkill,
  { label: string; to: string; cta: string }
> = {
  listening: { label: 'Nghe', to: '/', cta: 'Luyện nghe video' },
  reading: { label: 'Đọc', to: '/reading', cta: 'Đọc bài mới' },
  grammar: { label: 'Ngữ pháp', to: '/reading', cta: 'Đọc & ngữ pháp' },
  vocab: { label: 'Từ vựng', to: '/vocab', cta: 'Ôn từ vựng' },
};

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function thetaToCefr(theta: number): CefrLevel {
  if (theta < 1.5) return 'A1';
  if (theta < 2.5) return 'A2';
  if (theta < 3.5) return 'B1';
  if (theta < 4.5) return 'B2';
  if (theta < 5.5) return 'C1';
  return 'C2';
}

/** Maps effective sigma to 0.5..6.5 stability scale (sigma=0.30 -> 6.5, sigma=0.44 -> 4.4, sigma=0.55 -> 2.75). */
export function sigmaToStability(sigma: number): number {
  return clamp(6.5 - (sigma - 0.3) * 15, THETA_MIN, THETA_MAX);
}

/** Average completion ratio across the 3 Effort Gate metrics, mapped to 0.5..6.5. */
export function effortToMomentum(effort?: EffortProgress | null): {
  ratio: number;
  value: number;
  vocabRatio: number;
  segmentRatio: number;
  readingRatio: number;
} {
  const vocab = Math.max(0, effort?.new_vocab_7d ?? 0);
  const segments = Math.max(0, effort?.new_segments ?? 0);
  const readings = Math.max(0, effort?.new_readings ?? 0);
  const vocabRatio = clamp(vocab / EFFORT_THRESHOLDS.new_vocab_7d, 0, 1);
  const segmentRatio = clamp(segments / EFFORT_THRESHOLDS.new_segments, 0, 1);
  const readingRatio = clamp(readings / EFFORT_THRESHOLDS.new_readings, 0, 1);
  const ratio = (vocabRatio + segmentRatio + readingRatio) / 3;
  return {
    ratio,
    value: THETA_MIN + ratio * (THETA_MAX - THETA_MIN),
    vocabRatio,
    segmentRatio,
    readingRatio,
  };
}

export function calcLevelProgress(theta: number): LevelProgress {
  const clamped = clamp(theta, THETA_MIN, THETA_MAX);
  const idx = CEFR_BANDS.findIndex((b, i) =>
    i === CEFR_BANDS.length - 1 ? clamped <= b.upper : clamped < b.upper
  );
  const band = CEFR_BANDS[idx === -1 ? CEFR_BANDS.length - 1 : idx];
  const nextBand = CEFR_BANDS[idx + 1] ?? null;
  const progress = clamp((clamped - band.lower) / (band.upper - band.lower), 0, 1);
  return {
    level: band.level,
    nextLevel: nextBand ? nextBand.level : null,
    progress,
    percent: Math.round(progress * 100),
  };
}

export function valueToRadius(value: number, maxRadius: number): number {
  const ratio = clamp((value - THETA_MIN) / (THETA_MAX - THETA_MIN), 0, 1);
  return ratio * maxRadius;
}

export function polarPoint(
  cx: number,
  cy: number,
  radius: number,
  index: number,
  total: number
): Point2D {
  const angle = -Math.PI / 2 + (index * 2 * Math.PI) / total;
  return {
    x: cx + Math.cos(angle) * radius,
    y: cy + Math.sin(angle) * radius,
  };
}

/**
 * Converts axis values to SVG points and splits edges so missing (null) vertices
 * are never pulled to 0; instead a dashed bridge connects the nearest valid neighbors.
 */
export function buildRadarSegments(
  values: ReadonlyArray<number | null>,
  cx: number,
  cy: number,
  maxRadius: number
): RadarPolygonSegments {
  const total = values.length;
  const points: Array<Point2D | null> = values.map((v, i) =>
    v === null || !Number.isFinite(v)
      ? null
      : polarPoint(cx, cy, valueToRadius(v, maxRadius), i, total)
  );

  const solidEdges: Array<[Point2D, Point2D]> = [];
  const dashedBridges: Array<[Point2D, Point2D]> = [];

  const validIndices = points
    .map((p, i) => (p ? i : -1))
    .filter((i) => i !== -1);

  if (validIndices.length >= 2) {
    for (let k = 0; k < validIndices.length; k++) {
      const a = validIndices[k];
      const b = validIndices[(k + 1) % validIndices.length];
      const pA = points[a]!;
      const pB = points[b]!;
      const step = (b - a + total) % total;
      if (step === 1) {
        solidEdges.push([pA, pB]);
      } else if (validIndices.length > 2 || k === 0) {
        dashedBridges.push([pA, pB]);
      }
    }
  }

  return { points, solidEdges, dashedBridges };
}

export function detectWeakestSkill(
  scores?: PlacementSkillScores | null
): WeakestSkillInfo | null {
  if (!scores) return null;
  const entries: Array<[PlacementSkill, number]> = [];
  const keys: PlacementSkill[] = ['listening', 'reading', 'grammar', 'vocab'];
  for (const key of keys) {
    const val = scores[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      entries.push([key, val]);
    }
  }
  if (entries.length === 0) return null;

  entries.sort((a, b) => a[1] - b[1]);
  const [skill, score] = entries[0];
  const level = thetaToCefr(score);
  const progress = calcLevelProgress(score);
  const nearBoundary =
    progress.nextLevel !== null && (progress.progress <= 0.15 || progress.progress >= 0.85);
  const meta = SKILL_META[skill];
  const boundaryLabel =
    progress.nextLevel && progress.progress >= 0.85
      ? `sát ${level}/${progress.nextLevel}`
      : progress.progress <= 0.15 && level !== 'A1'
        ? `sát ranh ${CEFR_BANDS[Math.max(0, CEFR_BANDS.findIndex((b) => b.level === level) - 1)].level}/${level}`
        : `mức ${level}`;

  return {
    skill,
    label: meta.label,
    score,
    level,
    nearBoundary,
    hint: `${meta.label} ${score.toFixed(2)} — ${boundaryLabel}`,
    to: meta.to,
    cta: meta.cta,
  };
}

export function formatSkillRaw(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'Chưa đo';
  return `${thetaToCefr(value)} · θ = ${value.toFixed(2)}`;
}
