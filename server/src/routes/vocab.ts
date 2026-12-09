import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { calculateNextSrs, type SrsRating, type SrsState } from '../services/srs.js';

const VALID_STATUSES = new Set(['new', 'learning', 'mastered']);
const VALID_RATINGS = new Set<SrsRating>(['again', 'hard', 'good']);

export function createVocabRouter(db: DatabaseSync): Router {
  const router = Router();

  router.get('/review', (_req, res) => {
    const nowIso = new Date().toISOString();

    const dueItems = db
      .prepare(
        `SELECT v.*, vid.title AS video_title, vid.youtube_id AS youtube_id
         FROM vocab_items v
         LEFT JOIN videos vid ON vid.id = v.video_id
         WHERE v.next_review IS NOT NULL AND v.next_review <= ? AND v.status != 'mastered'
         ORDER BY v.next_review ASC
         LIMIT 20`
      )
      .all(nowIso) as Array<Record<string, unknown>>;

    const remainingSlots = Math.max(0, 15 - dueItems.length);
    const newLimit = dueItems.length < 15 ? Math.min(10, Math.max(5, remainingSlots)) : 0;

    const newItems =
      newLimit > 0
        ? (db
            .prepare(
              `SELECT v.*, vid.title AS video_title, vid.youtube_id AS youtube_id
               FROM vocab_items v
               LEFT JOIN videos vid ON vid.id = v.video_id
               WHERE v.status = 'new' AND v.next_review IS NULL
               ORDER BY v.created_at DESC, v.id DESC
               LIMIT ?`
            )
            .all(newLimit) as Array<Record<string, unknown>>)
        : [];

    const totalDueRow = db
      .prepare(
        `SELECT
           SUM(CASE WHEN next_review IS NOT NULL AND next_review <= ? AND status != 'mastered' THEN 1 ELSE 0 END) AS due_count,
           SUM(CASE WHEN status = 'new' AND next_review IS NULL THEN 1 ELSE 0 END) AS new_count
         FROM vocab_items`
      )
      .get(nowIso) as { due_count: number | null; new_count: number | null };

    const findSegBySentence = db.prepare(
      'SELECT start_sec, end_sec FROM segments WHERE video_id = ? AND LOWER(text) = LOWER(?) LIMIT 1'
    );
    const findSegByWord = db.prepare(
      'SELECT start_sec, end_sec FROM segments WHERE video_id = ? AND LOWER(text) LIKE ? LIMIT 1'
    );

    const items = [...dueItems, ...newItems].map((item) => {
      if (item.video_id) {
        const sentence = typeof item.example_sentence === 'string' ? item.example_sentence.trim() : '';
        const word = typeof item.word === 'string' ? item.word.trim() : '';
        const seg =
          (sentence ? (findSegBySentence.get(item.video_id as number, sentence) as { start_sec: number; end_sec: number } | undefined) : undefined) ??
          (item.timestamp_start === null || item.timestamp_start === undefined
            ? word
              ? (findSegByWord.get(item.video_id as number, `%${word}%`) as { start_sec: number; end_sec: number } | undefined)
              : undefined
            : undefined);

        if (seg) {
          return { ...item, timestamp_start: seg.start_sec, timestamp_end: seg.end_sec };
        }
      }
      return item;
    });

    const dueCount = totalDueRow?.due_count ?? 0;
    const newCount = totalDueRow?.new_count ?? 0;
    res.json({ dueCount, newCount, readyCount: dueCount + newCount, items });
  });

  router.get('/', (req, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status : '';
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';

    let sql = `
      SELECT v.*, vid.title AS video_title, vid.youtube_id AS youtube_id
      FROM vocab_items v
      LEFT JOIN videos vid ON vid.id = v.video_id
      WHERE 1=1
    `;
    const params: string[] = [];

    if (VALID_STATUSES.has(status)) {
      sql += ' AND v.status = ?';
      params.push(status);
    }
    if (q) {
      sql += ' AND (LOWER(v.word) LIKE ? OR LOWER(v.meaning) LIKE ? OR LOWER(v.vi_meaning) LIKE ?)';
      const like = `%${q}%`;
      params.push(like, like, like);
    }
    sql += ' ORDER BY v.created_at DESC, v.id DESC';

    const items = db.prepare(sql).all(...params);
    res.json({ items });
  });

  router.post('/', (req, res) => {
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

    db.prepare(
      `INSERT INTO vocab_items (word, phonetic, part_of_speech, meaning, vi_meaning, audio_url, example_sentence, video_id, timestamp_start, timestamp_end)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(word) DO UPDATE SET
         phonetic = CASE WHEN excluded.phonetic != '' THEN excluded.phonetic ELSE vocab_items.phonetic END,
         part_of_speech = CASE WHEN excluded.part_of_speech != '' THEN excluded.part_of_speech ELSE vocab_items.part_of_speech END,
         meaning = CASE WHEN excluded.meaning != '' THEN excluded.meaning ELSE vocab_items.meaning END,
         vi_meaning = CASE WHEN excluded.vi_meaning != '' THEN excluded.vi_meaning ELSE vocab_items.vi_meaning END,
         audio_url = CASE WHEN excluded.audio_url != '' THEN excluded.audio_url ELSE vocab_items.audio_url END,
         example_sentence = CASE WHEN excluded.example_sentence != '' THEN excluded.example_sentence ELSE vocab_items.example_sentence END,
         video_id = COALESCE(excluded.video_id, vocab_items.video_id),
         timestamp_start = COALESCE(excluded.timestamp_start, vocab_items.timestamp_start),
         timestamp_end = COALESCE(excluded.timestamp_end, vocab_items.timestamp_end)`
    ).run(
      word,
      body.phonetic ?? '',
      body.part_of_speech ?? '',
      body.meaning ?? '',
      body.vi_meaning ?? '',
      body.audio_url ?? '',
      body.example_sentence ?? '',
      body.video_id ?? null,
      typeof body.timestamp_start === 'number' ? body.timestamp_start : null,
      typeof body.timestamp_end === 'number' ? body.timestamp_end : null
    );

    const item = db.prepare('SELECT * FROM vocab_items WHERE word = ?').get(word);
    res.status(201).json({ item });
  });

  router.post('/:id/review', (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'ID không hợp lệ.' });
      return;
    }

    const { rating } = (req.body ?? {}) as { rating?: SrsRating };
    if (!rating || !VALID_RATINGS.has(rating)) {
      res.status(400).json({ error: 'Đánh giá phải là again, hard hoặc good.' });
      return;
    }

    const current = db
      .prepare('SELECT status, box, interval_days, ease_factor, repetition_count FROM vocab_items WHERE id = ?')
      .get(id) as SrsState | undefined;

    if (!current) {
      res.status(404).json({ error: 'Không tìm thấy từ vựng.' });
      return;
    }

    const updated = calculateNextSrs(current, rating);
    db.prepare(
      `UPDATE vocab_items
       SET status = ?, box = ?, interval_days = ?, ease_factor = ?, repetition_count = ?, last_reviewed = ?, next_review = ?
       WHERE id = ?`
    ).run(
      updated.status,
      updated.box,
      updated.interval_days,
      updated.ease_factor,
      updated.repetition_count,
      updated.last_reviewed,
      updated.next_review,
      id
    );

    const item = db.prepare('SELECT * FROM vocab_items WHERE id = ?').get(id);
    res.json({ item });
  });

  router.patch('/:id', (req, res) => {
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
      result = db
        .prepare('UPDATE vocab_items SET status = ?, box = 1, interval_days = 0, next_review = NULL WHERE id = ?')
        .run(status, id);
    } else if (status === 'learning') {
      result = db
        .prepare("UPDATE vocab_items SET status = ?, next_review = COALESCE(next_review, datetime('now')) WHERE id = ?")
        .run(status, id);
    } else {
      result = db.prepare('UPDATE vocab_items SET status = ? WHERE id = ?').run(status, id);
    }
    if (result.changes === 0) {
      res.status(404).json({ error: 'Không tìm thấy từ vựng.' });
      return;
    }

    const item = db.prepare('SELECT * FROM vocab_items WHERE id = ?').get(id);
    res.json({ item });
  });

  router.delete('/:id', (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'ID không hợp lệ.' });
      return;
    }
    const result = db.prepare('DELETE FROM vocab_items WHERE id = ?').run(id);
    if (result.changes === 0) {
      res.status(404).json({ error: 'Không tìm thấy từ vựng.' });
      return;
    }
    res.json({ deleted: true });
  });

  return router;
}
