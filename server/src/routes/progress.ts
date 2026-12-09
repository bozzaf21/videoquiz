import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';

export function createProgressRouter(db: DatabaseSync): Router {
  const router = Router();

  router.post('/', (req, res) => {
    const { video_id, segment_idx, mode, score } = (req.body ?? {}) as {
      video_id?: number;
      segment_idx?: number;
      mode?: string;
      score?: number;
    };

    if (
      !Number.isInteger(video_id) ||
      !Number.isInteger(segment_idx) ||
      (mode !== 'dictation' && mode !== 'shadowing') ||
      typeof score !== 'number' ||
      score < 0 ||
      score > 100
    ) {
      res.status(400).json({ error: 'Dữ liệu tiến độ không hợp lệ.' });
      return;
    }

    const clamped = Math.round(score);
    db.prepare(
      `INSERT INTO practice_progress (video_id, segment_idx, mode, score, updated_at)
       VALUES (?, ?, ?, ?, datetime('now'))
       ON CONFLICT(video_id, segment_idx, mode) DO UPDATE SET
         score = MAX(practice_progress.score, excluded.score),
         updated_at = datetime('now')`
    ).run(video_id!, segment_idx!, mode, clamped);

    res.json({ saved: true, score: clamped });
  });

  return router;
}
