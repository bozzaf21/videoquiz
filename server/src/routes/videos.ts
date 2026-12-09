import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import {
  extractYouTubeId,
  fetchYouTubeMetadata,
  fetchYouTubeTranscript,
  parseSubtitles,
} from '../services/youtube.js';

export function createVideosRouter(db: DatabaseSync): Router {
  const router = Router();

  router.get('/', (_req, res) => {
    const rows = db
      .prepare(
        `SELECT v.*,
          (SELECT COUNT(*) FROM segments s WHERE s.video_id = v.id) AS segment_count,
          (SELECT COUNT(DISTINCT p.segment_idx) FROM practice_progress p WHERE p.video_id = v.id AND p.score >= 80) AS completed_count
         FROM videos v
         ORDER BY v.created_at DESC, v.id DESC`
      )
      .all();
    res.json({ videos: rows });
  });

  router.get('/:id', (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'ID video không hợp lệ.' });
      return;
    }

    const video = db.prepare('SELECT * FROM videos WHERE id = ?').get(id);
    if (!video) {
      res.status(404).json({ error: 'Không tìm thấy video.' });
      return;
    }

    const segments = db
      .prepare('SELECT id, idx, start_sec, end_sec, text FROM segments WHERE video_id = ? ORDER BY idx ASC')
      .all(id);
    const progress = db
      .prepare('SELECT segment_idx, mode, score, updated_at FROM practice_progress WHERE video_id = ?')
      .all(id);

    res.json({ video, segments, progress });
  });

  router.post('/import', async (req, res) => {
    const { url, title, subtitleText, lang = 'en' } = (req.body ?? {}) as {
      url?: string;
      title?: string;
      subtitleText?: string;
      lang?: string;
    };

    if (!url || typeof url !== 'string') {
      res.status(400).json({ error: 'Vui lòng nhập link hoặc ID YouTube.' });
      return;
    }

    const youtubeId = extractYouTubeId(url);
    if (!youtubeId) {
      res.status(400).json({ error: 'Link YouTube không hợp lệ.' });
      return;
    }

    const existing = db.prepare('SELECT * FROM videos WHERE youtube_id = ?').get(youtubeId) as
      | { id: number }
      | undefined;
    if (existing && !subtitleText?.trim()) {
      res.json({ video: existing, alreadyExists: true });
      return;
    }

    let segments;
    try {
      if (subtitleText && subtitleText.trim()) {
        segments = parseSubtitles(subtitleText);
        if (!segments.length) {
          res.status(400).json({ error: 'Không đọc được câu nào từ nội dung SRT/VTT.' });
          return;
        }
      } else {
        segments = await fetchYouTubeTranscript(youtubeId, lang);
      }
    } catch (err) {
      res.status(422).json({
        error: err instanceof Error ? err.message : 'Không lấy được phụ đề.',
        needsManualSubtitle: true,
      });
      return;
    }

    const meta = await fetchYouTubeMetadata(youtubeId);
    const finalTitle = title?.trim() || meta.title;

    let videoId: number;
    db.exec('BEGIN');
    try {
      if (existing) {
        videoId = existing.id;
        db.prepare('UPDATE videos SET title = ?, channel = ?, lang = ? WHERE id = ?').run(
          finalTitle,
          meta.channel,
          lang,
          videoId
        );
        db.prepare('DELETE FROM segments WHERE video_id = ?').run(videoId);
      } else {
        const result = db
          .prepare('INSERT INTO videos (youtube_id, title, channel, thumbnail_url, lang) VALUES (?, ?, ?, ?, ?)')
          .run(youtubeId, finalTitle, meta.channel, meta.thumbnail_url, lang);
        videoId = Number(result.lastInsertRowid);
      }

      const insertSeg = db.prepare(
        'INSERT INTO segments (video_id, idx, start_sec, end_sec, text) VALUES (?, ?, ?, ?, ?)'
      );
      segments.forEach((seg, idx) => {
        insertSeg.run(videoId, idx, seg.start_sec, seg.end_sec, seg.text);
      });
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const video = db.prepare('SELECT * FROM videos WHERE id = ?').get(videoId);
    res.status(201).json({ video, segmentCount: segments.length });
  });

  router.delete('/:id', (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'ID video không hợp lệ.' });
      return;
    }
    const result = db.prepare('DELETE FROM videos WHERE id = ?').run(id);
    if (result.changes === 0) {
      res.status(404).json({ error: 'Không tìm thấy video.' });
      return;
    }
    res.json({ deleted: true });
  });

  return router;
}
