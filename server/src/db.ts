import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(__dirname, '../data');

export interface VideoRow {
  id: number;
  youtube_id: string;
  title: string;
  channel: string;
  thumbnail_url: string;
  lang: string;
  created_at: string;
}

export interface SegmentRow {
  id: number;
  video_id: number;
  idx: number;
  start_sec: number;
  end_sec: number;
  text: string;
}

export function createDatabase(dbPath?: string): DatabaseSync {
  const target = dbPath ?? path.join(dataDir, 'videoquiz.db');
  if (target !== ':memory:') {
    fs.mkdirSync(path.dirname(target), { recursive: true });
  }

  const db = new DatabaseSync(target);
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS videos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      youtube_id TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      channel TEXT NOT NULL DEFAULT '',
      thumbnail_url TEXT NOT NULL DEFAULT '',
      lang TEXT NOT NULL DEFAULT 'en',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS segments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
      idx INTEGER NOT NULL,
      start_sec REAL NOT NULL,
      end_sec REAL NOT NULL,
      text TEXT NOT NULL,
      UNIQUE(video_id, idx)
    );

    CREATE TABLE IF NOT EXISTS vocab_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      word TEXT NOT NULL UNIQUE,
      phonetic TEXT NOT NULL DEFAULT '',
      part_of_speech TEXT NOT NULL DEFAULT '',
      meaning TEXT NOT NULL DEFAULT '',
      vi_meaning TEXT NOT NULL DEFAULT '',
      audio_url TEXT NOT NULL DEFAULT '',
      example_sentence TEXT NOT NULL DEFAULT '',
      video_id INTEGER REFERENCES videos(id) ON DELETE SET NULL,
      timestamp_start REAL,
      timestamp_end REAL,
      status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new', 'learning', 'mastered')),
      box INTEGER NOT NULL DEFAULT 1,
      interval_days REAL NOT NULL DEFAULT 0,
      ease_factor REAL NOT NULL DEFAULT 2.5,
      last_reviewed TEXT,
      next_review TEXT,
      repetition_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS practice_progress (
      video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
      segment_idx INTEGER NOT NULL,
      mode TEXT NOT NULL CHECK(mode IN ('dictation', 'shadowing')),
      score INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (video_id, segment_idx, mode)
    );

    CREATE TABLE IF NOT EXISTS lookup_cache (
      word TEXT PRIMARY KEY,
      payload TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  migrateVocabSrsColumns(db);
  seedSampleVideos(db);
  return db;
}

function migrateVocabSrsColumns(db: DatabaseSync): void {
  const cols = db.prepare('PRAGMA table_info(vocab_items)').all() as Array<{ name: string }>;
  const existing = new Set(cols.map((c) => c.name));
  const additions: Array<[string, string]> = [
    ['timestamp_start', 'REAL'],
    ['timestamp_end', 'REAL'],
    ['box', 'INTEGER NOT NULL DEFAULT 1'],
    ['interval_days', 'REAL NOT NULL DEFAULT 0'],
    ['ease_factor', 'REAL NOT NULL DEFAULT 2.5'],
    ['last_reviewed', 'TEXT'],
    ['next_review', 'TEXT'],
    ['repetition_count', 'INTEGER NOT NULL DEFAULT 0'],
  ];
  for (const [col, def] of additions) {
    if (!existing.has(col)) {
      db.exec(`ALTER TABLE vocab_items ADD COLUMN ${col} ${def};`);
    }
  }
}

function seedSampleVideos(db: DatabaseSync): void {
  const countRow = db.prepare('SELECT COUNT(*) as cnt FROM videos').get() as { cnt: number };
  if (countRow.cnt > 0) return;

  const samples = [
    {
      youtube_id: 'UF8uR6Z6KLc',
      title: 'Steve Jobs — Stanford Commencement Speech (Excerpt)',
      channel: 'Stanford',
      thumbnail_url: 'https://i.ytimg.com/vi/UF8uR6Z6KLc/hqdefault.jpg',
      lang: 'en',
      segments: [
        { start: 8, end: 13.5, text: 'I am honored to be with you today at your commencement from one of the finest universities in the world.' },
        { start: 18, end: 22.5, text: 'Truth be told, I never graduated from college.' },
        { start: 23, end: 28, text: 'This is the closest I have ever gotten to a college graduation.' },
        { start: 28.5, end: 33.5, text: 'Today I want to tell you three stories from my life.' },
        { start: 34, end: 38.5, text: 'That is it. No big deal. Just three stories.' },
        { start: 39, end: 43, text: 'The first story is about connecting the dots.' },
        { start: 300, end: 306.5, text: 'You cannot connect the dots looking forward; you can only connect them looking backwards.' },
        { start: 307, end: 313, text: 'So you have to trust that the dots will somehow connect in your future.' },
      ],
    },
    {
      youtube_id: 'arj7oStGLkU',
      title: 'Tim Urban — Inside the Mind of a Master Procrastinator',
      channel: 'TED',
      thumbnail_url: 'https://i.ytimg.com/vi/arj7oStGLkU/hqdefault.jpg',
      lang: 'en',
      segments: [
        { start: 16, end: 20.5, text: 'So in college, I was a government major, which means I had to write a lot of papers.' },
        { start: 21, end: 26, text: 'Now, when a normal student writes a paper, they might spread the work out a little like this.' },
        { start: 26.5, end: 32, text: 'So you know, you get started maybe a little slowly, but you get enough done in the first week.' },
        { start: 32.5, end: 37.5, text: 'With some heavier days later on, everything gets done, things stay civil.' },
        { start: 38, end: 42.5, text: 'And I would want to do that like that. That would be the plan.' },
        { start: 43, end: 48.5, text: 'I would have it all ready to go, but then actually the paper would come along.' },
      ],
    },
  ];

  const insertVideo = db.prepare(
    'INSERT INTO videos (youtube_id, title, channel, thumbnail_url, lang) VALUES (?, ?, ?, ?, ?)'
  );
  const insertSeg = db.prepare(
    'INSERT INTO segments (video_id, idx, start_sec, end_sec, text) VALUES (?, ?, ?, ?, ?)'
  );

  for (const sample of samples) {
    const res = insertVideo.run(
      sample.youtube_id,
      sample.title,
      sample.channel,
      sample.thumbnail_url,
      sample.lang
    );
    const videoId = Number(res.lastInsertRowid);
    sample.segments.forEach((seg, idx) => {
      insertSeg.run(videoId, idx, seg.start, seg.end, seg.text);
    });
  }
}

export const db = createDatabase();
