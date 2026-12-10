import { Router } from 'express';
import type { DbClient } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { calculateNextSrs, type SrsRating, type SrsState } from '../services/srs.js';

const VALID_STATUSES = new Set(['new', 'learning', 'mastered']);
const VALID_RATINGS = new Set<SrsRating>(['again', 'hard', 'good', 'easy']);

export function createVocabRouter(db: DbClient): Router {
  const router = Router();

  router.get('/review', async (req, res, next) => {
    try {
      if (req.userId === 'guest') {
        res.json({ dueCount: 0, newCount: 0, readyCount: 0, items: [] });
        return;
      }

      const nowIso = new Date().toISOString();

      const dueItems = await db.query<Record<string, unknown>>(
        `SELECT v.*, vid.title AS video_title, vid.youtube_id AS youtube_id
         FROM vocab_items v
         LEFT JOIN videos vid ON vid.id = v.video_id
         WHERE v.user_id = $1
           AND v.next_review IS NOT NULL
           AND v.next_review <= $2
           AND v.status != 'mastered'
         ORDER BY v.next_review ASC
         LIMIT 20`,
        [req.userId, nowIso]
      );

      const remainingSlots = Math.max(0, 15 - dueItems.length);
      const newLimit = dueItems.length < 15 ? Math.min(10, Math.max(5, remainingSlots)) : 0;

      const newItems =
        newLimit > 0
          ? await db.query<Record<string, unknown>>(
              `SELECT v.*, vid.title AS video_title, vid.youtube_id AS youtube_id
               FROM vocab_items v
               LEFT JOIN videos vid ON vid.id = v.video_id
               WHERE v.user_id = $1
                 AND v.status = 'new'
                 AND v.next_review IS NULL
               ORDER BY v.created_at DESC, v.id DESC
               LIMIT $2`,
              [req.userId, newLimit]
            )
          : [];

      const totalDueRow = await db.queryOne<{ due_count: number | string | null; new_count: number | string | null }>(
        `SELECT
           SUM(CASE WHEN next_review IS NOT NULL AND next_review <= $2 AND status != 'mastered' THEN 1 ELSE 0 END) AS due_count,
           SUM(CASE WHEN status = 'new' AND next_review IS NULL THEN 1 ELSE 0 END) AS new_count
         FROM vocab_items
         WHERE user_id = $1`,
        [req.userId, nowIso]
      );

      const items = await Promise.all(
        [...dueItems, ...newItems].map(async (item) => {
          if (item.video_id) {
            const sentence = typeof item.example_sentence === 'string' ? item.example_sentence.trim() : '';
            const word = typeof item.word === 'string' ? item.word.trim() : '';
            let seg = sentence
              ? await db.queryOne<{ start_sec: number; end_sec: number }>(
                  'SELECT start_sec, end_sec FROM segments WHERE video_id = $1 AND LOWER(text) = LOWER($2) LIMIT 1',
                  [item.video_id, sentence]
                )
              : undefined;

            if (!seg && (item.timestamp_start === null || item.timestamp_start === undefined) && word) {
              seg = await db.queryOne<{ start_sec: number; end_sec: number }>(
                'SELECT start_sec, end_sec FROM segments WHERE video_id = $1 AND LOWER(text) LIKE $2 LIMIT 1',
                [item.video_id, `%${word}%`]
              );
            }

            if (seg) {
              return { ...item, timestamp_start: seg.start_sec, timestamp_end: seg.end_sec };
            }
          }
          return item;
        })
      );

      const dueCount = Number(totalDueRow?.due_count ?? 0);
      const newCount = Number(totalDueRow?.new_count ?? 0);
      res.json({ dueCount, newCount, readyCount: dueCount + newCount, items });
    } catch (err) {
      next(err);
    }
  });

  router.get('/', async (req, res, next) => {
    try {
      if (req.userId === 'guest') {
        res.json({ items: [] });
        return;
      }

      const status = typeof req.query.status === 'string' ? req.query.status : '';
      const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';

      const params: unknown[] = [req.userId];
      let sql = `
        SELECT v.*, vid.title AS video_title, vid.youtube_id AS youtube_id
        FROM vocab_items v
        LEFT JOIN videos vid ON vid.id = v.video_id
        WHERE v.user_id = $1
      `;

      if (VALID_STATUSES.has(status)) {
        params.push(status);
        sql += ` AND v.status = $${params.length}`;
      }
      if (q) {
        params.push(`%${q}%`);
        const p = `$${params.length}`;
        sql += ` AND (LOWER(v.word) LIKE ${p} OR LOWER(v.meaning) LIKE ${p} OR LOWER(v.vi_meaning) LIKE ${p})`;
      }
      sql += ' ORDER BY v.created_at DESC, v.id DESC';

      const items = await db.query(sql, params);
      res.json({ items });
    } catch (err) {
      next(err);
    }
  });

  router.post('/', requireAuth, async (req, res, next) => {
    try {
      const body = (req.body ?? {}) as {
        word?: string;
        phonetic?: string;
        part_of_speech?: string;
        meaning?: string;
        vi_meaning?: string;
        audio_url?: string;
        example_sentence?: string;
        video_id?: number | null;
        timestamp_start?: number | null;
        timestamp_end?: number | null;
      };

      const word = body.word?.trim().toLowerCase();
      if (!word) {
        res.status(400).json({ error: 'Thiếu từ vựng.' });
        return;
      }

      await db.run(
        `INSERT INTO vocab_items (user_id, word, phonetic, part_of_speech, meaning, vi_meaning, audio_url, example_sentence, video_id, timestamp_start, timestamp_end)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT(user_id, word) DO UPDATE SET
           phonetic = CASE WHEN excluded.phonetic != '' THEN excluded.phonetic ELSE vocab_items.phonetic END,
           part_of_speech = CASE WHEN excluded.part_of_speech != '' THEN excluded.part_of_speech ELSE vocab_items.part_of_speech END,
           meaning = CASE WHEN excluded.meaning != '' THEN excluded.meaning ELSE vocab_items.meaning END,
           vi_meaning = CASE WHEN excluded.vi_meaning != '' THEN excluded.vi_meaning ELSE vocab_items.vi_meaning END,
           audio_url = CASE WHEN excluded.audio_url != '' THEN excluded.audio_url ELSE vocab_items.audio_url END,
           example_sentence = CASE WHEN excluded.example_sentence != '' THEN excluded.example_sentence ELSE vocab_items.example_sentence END,
           video_id = COALESCE(excluded.video_id, vocab_items.video_id),
           timestamp_start = COALESCE(excluded.timestamp_start, vocab_items.timestamp_start),
           timestamp_end = COALESCE(excluded.timestamp_end, vocab_items.timestamp_end)`,
        [
          req.userId,
          word,
          body.phonetic ?? '',
          body.part_of_speech ?? '',
          body.meaning ?? '',
          body.vi_meaning ?? '',
          body.audio_url ?? '',
          body.example_sentence ?? '',
          body.video_id ?? null,
          typeof body.timestamp_start === 'number' ? body.timestamp_start : null,
          typeof body.timestamp_end === 'number' ? body.timestamp_end : null,
        ]
      );

      const item = await db.queryOne('SELECT * FROM vocab_items WHERE user_id = $1 AND word = $2', [
        req.userId,
        word,
      ]);
      res.status(201).json({ item });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/review', requireAuth, async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID không hợp lệ.' });
        return;
      }

      const { rating } = (req.body ?? {}) as { rating?: SrsRating };
      if (!rating || !VALID_RATINGS.has(rating)) {
        res.status(400).json({ error: 'Đánh giá phải là again, hard, good hoặc easy.' });
        return;
      }

      const current = await db.queryOne<SrsState>(
        'SELECT status, box, interval_days, ease_factor, repetition_count FROM vocab_items WHERE id = $1 AND user_id = $2',
        [id, req.userId]
      );

      if (!current) {
        res.status(404).json({ error: 'Không tìm thấy từ vựng.' });
        return;
      }

      const updated = calculateNextSrs(current, rating);
      await db.run(
        `UPDATE vocab_items
         SET status = $1, box = $2, interval_days = $3, ease_factor = $4, repetition_count = $5, last_reviewed = $6, next_review = $7
         WHERE id = $8 AND user_id = $9`,
        [
          updated.status,
          updated.box,
          updated.interval_days,
          updated.ease_factor,
          updated.repetition_count,
          updated.last_reviewed,
          updated.next_review,
          id,
          req.userId,
        ]
      );

      const item = await db.queryOne('SELECT * FROM vocab_items WHERE id = $1 AND user_id = $2', [
        id,
        req.userId,
      ]);
      res.json({ item });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/:id', requireAuth, async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID không hợp lệ.' });
        return;
      }

      const { status } = (req.body ?? {}) as { status?: string };
      if (!status || !VALID_STATUSES.has(status)) {
        res.status(400).json({ error: 'Trạng thái phải là new, learning hoặc mastered.' });
        return;
      }

      let result;
      if (status === 'new') {
        result = await db.run(
          'UPDATE vocab_items SET status = $1, box = 1, interval_days = 0, next_review = NULL WHERE id = $2 AND user_id = $3',
          [status, id, req.userId]
        );
      } else if (status === 'learning') {
        const nowIso = new Date().toISOString();
        result = await db.run(
          'UPDATE vocab_items SET status = $1, next_review = COALESCE(next_review, $2) WHERE id = $3 AND user_id = $4',
          [status, nowIso, id, req.userId]
        );
      } else {
        result = await db.run('UPDATE vocab_items SET status = $1 WHERE id = $2 AND user_id = $3', [
          status,
          id,
          req.userId,
        ]);
      }

      if (result.changes === 0) {
        res.status(404).json({ error: 'Không tìm thấy từ vựng.' });
        return;
      }

      const item = await db.queryOne('SELECT * FROM vocab_items WHERE id = $1 AND user_id = $2', [
        id,
        req.userId,
      ]);
      res.json({ item });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id', requireAuth, async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID không hợp lệ.' });
        return;
      }
      const result = await db.run('DELETE FROM vocab_items WHERE id = $1 AND user_id = $2', [
        id,
        req.userId,
      ]);
      if (result.changes === 0) {
        res.status(404).json({ error: 'Không tìm thấy từ vựng.' });
        return;
      }
      res.json({ deleted: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
