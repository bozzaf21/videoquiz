import { Router } from 'express';
import type { DbClient } from '../db.js';
import { requireAuth } from '../middleware/auth.js';

export function createProgressRouter(db: DbClient): Router {
  const router = Router();

  router.post('/', requireAuth, async (req, res, next) => {
    try {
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
      const nowIso = new Date().toISOString();
      await db.run(
        `INSERT INTO practice_progress (user_id, video_id, segment_idx, mode, score, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT(user_id, video_id, segment_idx, mode) DO UPDATE SET
           score = CASE WHEN practice_progress.score > excluded.score THEN practice_progress.score ELSE excluded.score END,
           updated_at = excluded.updated_at`,
        [req.userId, video_id!, segment_idx!, mode, clamped, nowIso]
      );

      res.json({ saved: true, score: clamped });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
