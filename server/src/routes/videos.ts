import { Router } from 'express';
import type { DbClient } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import {
  extractYouTubeId,
  fetchYouTubeMetadata,
  fetchYouTubeTranscript,
  parseSubtitles,
} from '../services/youtube.js';

export function createVideosRouter(db: DbClient): Router {
  const router = Router();

  router.get('/', async (req, res, next) => {
    try {
      const userId = req.userId;
      const rows =
        userId === 'local'
          ? await db.query(
              `SELECT v.*,
                (SELECT COUNT(*) FROM segments s WHERE s.video_id = v.id) AS segment_count,
                (SELECT COUNT(DISTINCT p.segment_idx) FROM practice_progress p WHERE p.video_id = v.id AND p.user_id = $1 AND p.score >= 80) AS completed_count
               FROM videos v
               ORDER BY v.created_at DESC, v.id DESC`,
              [userId]
            )
          : await db.query(
              `SELECT v.*,
                (SELECT COUNT(*) FROM segments s WHERE s.video_id = v.id) AS segment_count,
                (SELECT COUNT(DISTINCT p.segment_idx) FROM practice_progress p WHERE p.video_id = v.id AND p.user_id = $1 AND p.score >= 80) AS completed_count
               FROM videos v
               WHERE v.youtube_id IN ('UF8uR6Z6KLc', 'arj7oStGLkU')
                  OR EXISTS (SELECT 1 FROM user_videos uv WHERE uv.video_id = v.id AND uv.user_id = $1)
               ORDER BY v.created_at DESC, v.id DESC`,
              [userId]
            );
      res.json({
        videos: rows.map((r: Record<string, unknown>) => ({
          ...r,
          segment_count: Number(r.segment_count ?? 0),
          completed_count: Number(r.completed_count ?? 0),
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID video không hợp lệ.' });
        return;
      }

      const video = await db.queryOne('SELECT * FROM videos WHERE id = $1', [id]);
      if (!video) {
        res.status(404).json({ error: 'Không tìm thấy video.' });
        return;
      }

      const segments = await db.query(
        'SELECT id, idx, start_sec, end_sec, text FROM segments WHERE video_id = $1 ORDER BY idx ASC',
        [id]
      );
      const progress = await db.query(
        'SELECT segment_idx, mode, score, updated_at FROM practice_progress WHERE video_id = $1 AND user_id = $2',
        [id, req.userId]
      );

      res.json({ video, segments, progress });
    } catch (err) {
      next(err);
    }
  });

  router.post('/import', requireAuth, async (req, res, next) => {
    try {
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

      const existing = await db.queryOne<{ id: number }>('SELECT * FROM videos WHERE youtube_id = $1', [
        youtubeId,
      ]);
      if (existing && !subtitleText?.trim()) {
        await db.run(
          'INSERT INTO user_videos (user_id, video_id) VALUES ($1, $2) ON CONFLICT (user_id, video_id) DO NOTHING',
          [req.userId, existing.id]
        );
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

      const videoId = await db.transaction(async (tx) => {
        let vidId: number;
        if (existing) {
          vidId = existing.id;
          await tx.run('UPDATE videos SET title = $1, channel = $2, lang = $3 WHERE id = $4', [
            finalTitle,
            meta.channel,
            lang,
            vidId,
          ]);
          await tx.run('DELETE FROM segments WHERE video_id = $1', [vidId]);
        } else {
          const inserted = await tx.queryOne<{ id: number }>(
            'INSERT INTO videos (youtube_id, title, channel, thumbnail_url, lang) VALUES ($1, $2, $3, $4, $5) RETURNING id',
            [youtubeId, finalTitle, meta.channel, meta.thumbnail_url, lang]
          );
          vidId = inserted!.id;
        }

        for (let idx = 0; idx < segments.length; idx++) {
          const seg = segments[idx];
          await tx.run(
            'INSERT INTO segments (video_id, idx, start_sec, end_sec, text) VALUES ($1, $2, $3, $4, $5)',
            [vidId, idx, seg.start_sec, seg.end_sec, seg.text]
          );
        }

        await tx.run(
          'INSERT INTO user_videos (user_id, video_id) VALUES ($1, $2) ON CONFLICT (user_id, video_id) DO NOTHING',
          [req.userId, vidId]
        );
        return vidId;
      });

      const video = await db.queryOne('SELECT * FROM videos WHERE id = $1', [videoId]);
      res.status(201).json({ video, segmentCount: segments.length });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id', requireAuth, async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID video không hợp lệ.' });
        return;
      }

      if (req.userId === 'local') {
        const result = await db.run('DELETE FROM videos WHERE id = $1', [id]);
        if (result.changes === 0) {
          res.status(404).json({ error: 'Không tìm thấy video.' });
          return;
        }
      } else {
        await db.run('DELETE FROM user_videos WHERE user_id = $1 AND video_id = $2', [
          req.userId,
          id,
        ]);
      }

      res.json({ deleted: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
