use rusqlite::{params, Connection};
use std::sync::atomic::AtomicI64;
use std::sync::{Arc, Mutex};

pub struct AppState {
    pub db: Mutex<Connection>,
    pub http: reqwest::Client,
    pub last_ping_ms: AtomicI64,
    pub bye_at_ms: AtomicI64,
}

pub fn init_db(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        r#"
        PRAGMA foreign_keys = ON;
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
        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            username TEXT NOT NULL UNIQUE,
            password_hash TEXT NOT NULL,
            api_key TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS sessions (
            token TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            expires_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS whisper_jobs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
            user_id TEXT NOT NULL,
            youtube_id TEXT NOT NULL,
            lang TEXT NOT NULL DEFAULT 'en',
            chunk_idx INTEGER NOT NULL,
            offset_sec REAL NOT NULL,
            chunk_path TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending',
            error TEXT NOT NULL DEFAULT '',
            next_retry_at TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(video_id, chunk_idx)
        );
        "#,
    )?;

    let _ = conn.execute("UPDATE whisper_jobs SET status = 'pending' WHERE status = 'processing'", []);
    seed_sample_videos(conn)?;
    Ok(())
}

pub fn seed_user_sample_videos(conn: &Connection, user_id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT OR IGNORE INTO user_videos (user_id, video_id)
         SELECT ?1, id FROM videos WHERE youtube_id IN ('UF8uR6Z6KLc', 'arj7oStGLkU')",
        params![user_id],
    )?;
    Ok(())
}

fn seed_sample_videos(conn: &Connection) -> rusqlite::Result<()> {
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM videos", [], |r| r.get(0))?;
    if count > 0 {
        return Ok(());
    }

    let samples: Vec<(&str, &str, &str, &str, Vec<(f64, f64, &str)>)> = vec![
        (
            "UF8uR6Z6KLc",
            "Steve Jobs — Stanford Commencement Speech (Excerpt)",
            "Stanford",
            "https://i.ytimg.com/vi/UF8uR6Z6KLc/hqdefault.jpg",
            vec![
                (8.0, 13.5, "I am honored to be with you today at your commencement from one of the finest universities in the world."),
                (18.0, 22.5, "Truth be told, I never graduated from college."),
                (23.0, 28.0, "This is the closest I have ever gotten to a college graduation."),
                (28.5, 33.5, "Today I want to tell you three stories from my life."),
                (34.0, 38.5, "That is it. No big deal. Just three stories."),
                (39.0, 43.0, "The first story is about connecting the dots."),
                (300.0, 306.5, "You cannot connect the dots looking forward; you can only connect them looking backwards."),
                (307.0, 313.0, "So you have to trust that the dots will somehow connect in your future."),
            ],
        ),
        (
            "arj7oStGLkU",
            "Tim Urban — Inside the Mind of a Master Procrastinator",
            "TED",
            "https://i.ytimg.com/vi/arj7oStGLkU/hqdefault.jpg",
            vec![
                (16.0, 20.5, "So in college, I was a government major, which means I had to write a lot of papers."),
                (21.0, 26.0, "Now, when a normal student writes a paper, they might spread the work out a little like this."),
                (26.5, 32.0, "So you know, you get started maybe a little slowly, but you get enough done in the first week."),
                (32.5, 37.5, "With some heavier days later on, everything gets done, things stay civil."),
                (38.0, 42.5, "And I would want to do that like that. That would be the plan."),
                (43.0, 48.5, "I would have it all ready to go, but then actually the paper would come along."),
            ],
        ),
    ];

    for (yt_id, title, channel, thumb, segs) in samples {
        conn.execute(
            "INSERT INTO videos (youtube_id, title, channel, thumbnail_url, lang) VALUES (?1, ?2, ?3, ?4, 'en')",
            params![yt_id, title, channel, thumb],
        )?;
        let vid_id = conn.last_insert_rowid();
        for (idx, (start, end, text)) in segs.into_iter().enumerate() {
            conn.execute(
                "INSERT INTO segments (video_id, idx, start_sec, end_sec, text) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![vid_id, idx as i64, start, end, text],
            )?;
        }
    }
    Ok(())
}

pub type SharedState = Arc<AppState>;
