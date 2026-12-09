export type SrsRating = 'again' | 'hard' | 'good';

export interface SrsState {
  status: 'new' | 'learning' | 'mastered';
  box: number;
  interval_days: number;
  ease_factor: number;
  repetition_count: number;
}

export interface SrsUpdateResult extends SrsState {
  last_reviewed: string;
  next_review: string;
}

export function calculateNextSrs(
  current: SrsState,
  rating: SrsRating,
  now: Date = new Date()
): SrsUpdateResult {
  const ease = current.ease_factor || 2.5;
  const prevInterval = current.interval_days || 0;
  let box = current.box || 1;
  let interval_days: number;
  let status: SrsState['status'];

  if (rating === 'again') {
    box = 1;
    interval_days = 1;
    status = 'learning';
  } else if (rating === 'hard') {
    interval_days = Math.max(1, Math.round((prevInterval > 0 ? prevInterval : 1) * 1.2 * 10) / 10);
    status = 'learning';
  } else {
    box = Math.min(5, box + 1);
    interval_days =
      prevInterval <= 0 ? 1 : Math.round(prevInterval * ease * 10) / 10;
    status = box >= 5 ? 'mastered' : 'learning';
  }

  const nextDate = new Date(now.getTime() + interval_days * 24 * 60 * 60 * 1000);
  return {
    status,
    box,
    interval_days,
    ease_factor: ease,
    repetition_count: (current.repetition_count || 0) + 1,
    last_reviewed: now.toISOString(),
    next_review: nextDate.toISOString(),
  };
}
