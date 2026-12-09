import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';

type SqliteDb = import('node:sqlite').DatabaseSync;

const __dirname = import.meta.url ? path.dirname(fileURLToPath(import.meta.url)) : process.cwd();
const dataDir = path.resolve(__dirname, '../data');

export interface DbClient {
  kind: 'postgres' | 'sqlite';
  init(): Promise<void>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  queryOne<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined>;
  run(sql: string, params?: unknown[]): Promise<{ changes: number; lastInsertRowid?: number }>;
  transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T>;
}

const SAMPLE_VIDEOS = [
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

function translatePgPlaceholders(sql: string, params: unknown[]): { sql: string; params: unknown[] } {
  const orderedParams: unknown[] = [];
  const translated = sql.replace(/\$(\d+)/g, (_m, idxStr) => {
    orderedParams.push(params[Number(idxStr) - 1] ?? null);
    return '?';
  });
  return { sql: translated, params: orderedParams };
}

function createSqliteClient(dbPath?: string): DbClient {
  const target = dbPath ?? path.join(dataDir, 'videoquiz.db');
  if (target !== ':memory:') {
    fs.mkdirSync(path.dirname(target), { recursive: true });
  }
  let sqlite: SqliteDb;

  let initPromise: Promise<void> | null = null;
  let initialized = false;

  const client: DbClient = {
    kind: 'sqlite',
    init() {
      if (initialized) return Promise.resolve();
      if (initPromise) return initPromise;
      initPromise = (async () => {
        const { DatabaseSync } = await import('node:sqlite');
        sqlite = new DatabaseSync(target);
        sqlite.exec('PRAGMA foreign_keys = ON;');
        sqlite.exec(`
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
          CREATE TABLE IF NOT EXISTS user_videos (
            user_id TEXT NOT NULL DEFAULT 'local',
            video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (user_id, video_id)
          );
          CREATE TABLE IF NOT EXISTS vocab_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id TEXT NOT NULL DEFAULT 'local',
            word TEXT NOT NULL,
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
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(user_id, word)
          );
          CREATE TABLE IF NOT EXISTS practice_progress (
            user_id TEXT NOT NULL DEFAULT 'local',
            video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
            segment_idx INTEGER NOT NULL,
            mode TEXT NOT NULL CHECK(mode IN ('dictation', 'shadowing')),
            score INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (user_id, video_id, segment_idx, mode)
          );
          CREATE TABLE IF NOT EXISTS lookup_cache (
            word TEXT PRIMARY KEY,
            payload TEXT NOT NULL,
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
          );
        `);

        // Migrate legacy single-user SQLite tables if needed
        const vocabCols = sqlite.prepare('PRAGMA table_info(vocab_items)').all() as Array<{ name: string }>;
        if (!vocabCols.some((c) => c.name === 'user_id')) {
          sqlite.exec("ALTER TABLE vocab_items ADD COLUMN user_id TEXT NOT NULL DEFAULT 'local';");
        }
        const progCols = sqlite.prepare('PRAGMA table_info(practice_progress)').all() as Array<{ name: string }>;
        if (!progCols.some((c) => c.name === 'user_id')) {
          sqlite.exec("ALTER TABLE practice_progress ADD COLUMN user_id TEXT NOT NULL DEFAULT 'local';");
        }

        initialized = true;
        await seedSampleVideos(client);
      })();
      return initPromise;
    },
    async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
      if (!initialized) await client.init();
      const t = translatePgPlaceholders(sql, params);
      return sqlite.prepare(t.sql).all(...(t.params as never[])) as T[];
    },
    async queryOne<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | undefined> {
      const rows = await client.query<T>(sql, params);
      return rows[0];
    },
    async run(sql: string, params: unknown[] = []): Promise<{ changes: number; lastInsertRowid?: number }> {
      if (!initialized) await client.init();
      const t = translatePgPlaceholders(sql, params);
      const res = sqlite.prepare(t.sql).run(...(t.params as never[]));
      return { changes: Number(res.changes), lastInsertRowid: Number(res.lastInsertRowid) };
    },
    async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
      if (!initialized) await client.init();
      sqlite.exec('BEGIN');
      try {
        const result = await fn(client);
        sqlite.exec('COMMIT');
        return result;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },
  };

  return client;
}

function createPostgresClient(connectionString: string): DbClient {
  const pool = new Pool({
    connectionString,
    ssl: connectionString.includes('localhost') || connectionString.includes('127.0.0.1')
      ? false
      : { rejectUnauthorized: false },
    max: 5,
  });

  let initPromise: Promise<void> | null = null;
  let initialized = false;

  const client: DbClient = {
    kind: 'postgres',
    init() {
      if (initialized) return Promise.resolve();
      if (initPromise) return initPromise;
      initPromise = (async () => {
        await pool.query(`
          CREATE TABLE IF NOT EXISTS videos (
            id SERIAL PRIMARY KEY,
            youtube_id TEXT NOT NULL UNIQUE,
            title TEXT NOT NULL,
            channel TEXT NOT NULL DEFAULT '',
            thumbnail_url TEXT NOT NULL DEFAULT '',
            lang TEXT NOT NULL DEFAULT 'en',
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
          CREATE TABLE IF NOT EXISTS segments (
            id SERIAL PRIMARY KEY,
            video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
            idx INTEGER NOT NULL,
            start_sec DOUBLE PRECISION NOT NULL,
            end_sec DOUBLE PRECISION NOT NULL,
            text TEXT NOT NULL,
            UNIQUE(video_id, idx)
          );
          CREATE TABLE IF NOT EXISTS user_videos (
            user_id TEXT NOT NULL DEFAULT 'local',
            video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (user_id, video_id)
          );
          CREATE TABLE IF NOT EXISTS vocab_items (
            id SERIAL PRIMARY KEY,
            user_id TEXT NOT NULL DEFAULT 'local',
            word TEXT NOT NULL,
            phonetic TEXT NOT NULL DEFAULT '',
            part_of_speech TEXT NOT NULL DEFAULT '',
            meaning TEXT NOT NULL DEFAULT '',
            vi_meaning TEXT NOT NULL DEFAULT '',
            audio_url TEXT NOT NULL DEFAULT '',
            example_sentence TEXT NOT NULL DEFAULT '',
            video_id INTEGER REFERENCES videos(id) ON DELETE SET NULL,
            timestamp_start DOUBLE PRECISION,
            timestamp_end DOUBLE PRECISION,
            status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new', 'learning', 'mastered')),
            box INTEGER NOT NULL DEFAULT 1,
            interval_days DOUBLE PRECISION NOT NULL DEFAULT 0,
            ease_factor DOUBLE PRECISION NOT NULL DEFAULT 2.5,
            last_reviewed TIMESTAMPTZ,
            next_review TIMESTAMPTZ,
            repetition_count INTEGER NOT NULL DEFAULT 0,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE(user_id, word)
          );
          CREATE TABLE IF NOT EXISTS practice_progress (
            user_id TEXT NOT NULL DEFAULT 'local',
            video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
            segment_idx INTEGER NOT NULL,
            mode TEXT NOT NULL CHECK(mode IN ('dictation', 'shadowing')),
            score INTEGER NOT NULL DEFAULT 0,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (user_id, video_id, segment_idx, mode)
          );
          CREATE TABLE IF NOT EXISTS lookup_cache (
            word TEXT PRIMARY KEY,
            payload TEXT NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
        `);

        initialized = true;
        await seedSampleVideos(client);
      })();
      return initPromise;
    },
    async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
      if (!initialized) await client.init();
      const res = await pool.query(sql, params);
      return res.rows as T[];
    },
    async queryOne<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | undefined> {
      const rows = await client.query<T>(sql, params);
      return rows[0];
    },
    async run(sql: string, params: unknown[] = []): Promise<{ changes: number; lastInsertRowid?: number }> {
      if (!initialized) await client.init();
      const res = await pool.query(sql, params);
      const first = res.rows?.[0] as { id?: number } | undefined;
      return { changes: res.rowCount ?? 0, lastInsertRowid: first?.id };
    },
    async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
      if (!initialized) await client.init();
      const conn = await pool.connect();
      const txClient: DbClient = {
        kind: 'postgres',
        init: async () => {},
        async query<R = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<R[]> {
          const res = await conn.query(sql, params);
          return res.rows as R[];
        },
        async queryOne<R = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<R | undefined> {
          const res = await conn.query(sql, params);
          return res.rows[0] as R | undefined;
        },
        async run(sql: string, params: unknown[] = []) {
          const res = await conn.query(sql, params);
          const first = res.rows?.[0] as { id?: number } | undefined;
          return { changes: res.rowCount ?? 0, lastInsertRowid: first?.id };
        },
        transaction: async (inner) => inner(txClient),
      };

      await conn.query('BEGIN');
      try {
        const result = await fn(txClient);
        await conn.query('COMMIT');
        return result;
      } catch (err) {
        await conn.query('ROLLBACK');
        throw err;
      } finally {
        conn.release();
      }
    },
  };

  return client;
}

async function seedSampleVideos(db: DbClient): Promise<void> {
  const row = await db.queryOne<{ cnt: number | string }>('SELECT COUNT(*) AS cnt FROM videos');
  if (Number(row?.cnt ?? 0) > 0) return;

  for (const sample of SAMPLE_VIDEOS) {
    const inserted = await db.queryOne<{ id: number }>(
      'INSERT INTO videos (youtube_id, title, channel, thumbnail_url, lang) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [sample.youtube_id, sample.title, sample.channel, sample.thumbnail_url, sample.lang]
    );
    const videoId = inserted?.id;
    if (!videoId) continue;

    for (let idx = 0; idx < sample.segments.length; idx++) {
      const seg = sample.segments[idx];
      await db.run(
        'INSERT INTO segments (video_id, idx, start_sec, end_sec, text) VALUES ($1, $2, $3, $4, $5)',
        [videoId, idx, seg.start, seg.end, seg.text]
      );
    }
  }
}

export function createDatabase(sqlitePath?: string): DbClient {
  const pgUrl = sqlitePath ? '' : (process.env.DATABASE_URL || '').trim();
  if (pgUrl) {
    return createPostgresClient(pgUrl);
  }
  return createSqliteClient(sqlitePath);
}

export const db = createDatabase();
