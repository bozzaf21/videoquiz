use rusqlite::{params, Connection};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::atomic::AtomicI64;
use std::sync::{Arc, Mutex};
use tokio::sync::Notify;

pub struct AppState {
    pub db: Mutex<Connection>,
    pub http: reqwest::Client,
    pub last_ping_ms: AtomicI64,
    pub bye_at_ms: AtomicI64,
    pub lookup_inflight: Mutex<HashMap<String, Arc<Notify>>>,
}

pub fn init_db(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        r#"
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA temp_store = MEMORY;
        PRAGMA cache_size = -4000;
        PRAGMA busy_timeout = 5000;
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
            source TEXT NOT NULL DEFAULT 'video',
            UNIQUE(user_id, word)
        );
        CREATE TABLE IF NOT EXISTS word_bank (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            word TEXT NOT NULL UNIQUE,
            pos TEXT NOT NULL DEFAULT '',
            level TEXT NOT NULL,
            tier TEXT NOT NULL,
            short_vi TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_word_bank_tier_level ON word_bank(tier, level);
        CREATE INDEX IF NOT EXISTS idx_word_bank_word ON word_bank(word);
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
            daily_word_limit INTEGER NOT NULL DEFAULT 15,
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
        CREATE TABLE IF NOT EXISTS reading_articles (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id TEXT NOT NULL,
            title TEXT NOT NULL,
            level TEXT NOT NULL DEFAULT 'B1',
            content TEXT NOT NULL,
            target_words TEXT NOT NULL DEFAULT '[]',
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS placement_questions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            skill TEXT NOT NULL,
            question_type TEXT NOT NULL,
            cefr_level INTEGER NOT NULL,
            prompt_text TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            audio_path TEXT,
            content_hash TEXT UNIQUE,
            created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pq_skill_level ON placement_questions(skill, cefr_level);
        CREATE TABLE IF NOT EXISTS placement_sessions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id TEXT NOT NULL,
            mode TEXT NOT NULL,
            status TEXT NOT NULL,
            prior_mu REAL NOT NULL,
            prior_sigma REAL NOT NULL,
            posterior_grid_json TEXT NOT NULL,
            current_theta REAL NOT NULL,
            current_sigma REAL NOT NULL,
            estimated_cefr TEXT,
            skill_scores_json TEXT,
            question_count INTEGER NOT NULL DEFAULT 0,
            started_at INTEGER NOT NULL,
            completed_at INTEGER
        );
        CREATE TABLE IF NOT EXISTS placement_answers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id INTEGER,
            user_id TEXT NOT NULL,
            question_id INTEGER NOT NULL,
            skill TEXT NOT NULL,
            cefr_level INTEGER NOT NULL,
            user_answer TEXT NOT NULL,
            is_correct INTEGER NOT NULL,
            accuracy REAL NOT NULL,
            theta_after REAL NOT NULL,
            time_ms INTEGER NOT NULL,
            answered_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pa_user_q ON placement_answers(user_id, question_id);
        CREATE TABLE IF NOT EXISTS user_cefr_profile (
            user_id TEXT PRIMARY KEY,
            anchor_theta REAL,
            anchor_sigma REAL NOT NULL DEFAULT 0.35,
            anchor_cefr TEXT,
            anchor_at INTEGER,
            passive_theta REAL NOT NULL DEFAULT 2.0,
            passive_confidence REAL NOT NULL DEFAULT 0.0,
            grammar_probe_theta REAL,
            last_probe_at INTEGER NOT NULL DEFAULT 0,
            anchor_vocab_snapshot INTEGER NOT NULL DEFAULT 0,
            anchor_segment_snapshot INTEGER NOT NULL DEFAULT 0,
            anchor_reading_snapshot INTEGER NOT NULL DEFAULT 0,
            snoozed_until INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL
        );
        "#,
    )?;

    let _ = conn.execute("ALTER TABLE vocab_items ADD COLUMN source TEXT NOT NULL DEFAULT 'video'", []);
    let _ = conn.execute("ALTER TABLE users ADD COLUMN daily_word_limit INTEGER NOT NULL DEFAULT 15", []);
    let existing_cefr_cols: Vec<String> = {
        let mut stmt = conn.prepare("PRAGMA table_info(user_cefr_profile)")?;
        let cols = stmt
            .query_map([], |r| r.get::<_, String>(1))?
            .filter_map(Result::ok)
            .collect();
        cols
    };
    for (col, def) in [
        ("anchor_sigma", "REAL NOT NULL DEFAULT 0.35"),
        ("grammar_probe_theta", "REAL"),
        ("last_probe_at", "INTEGER NOT NULL DEFAULT 0"),
    ] {
        if !existing_cefr_cols.iter().any(|c| c == col) {
            conn.execute(
                &format!("ALTER TABLE user_cefr_profile ADD COLUMN {} {}", col, def),
                [],
            )?;
        }
    }
    let session_id_notnull: i64 = {
        let mut stmt = conn.prepare("PRAGMA table_info(placement_answers)")?;
        let flags: Vec<(String, i64)> = stmt
            .query_map([], |r| Ok((r.get::<_, String>(1)?, r.get::<_, i64>(3)?)))?
            .filter_map(Result::ok)
            .collect();
        flags
            .into_iter()
            .find(|(name, _)| name == "session_id")
            .map(|(_, nn)| nn)
            .unwrap_or(0)
    };
    if session_id_notnull != 0 {
        conn.execute_batch(
            r#"
            BEGIN;
            CREATE TABLE placement_answers_new (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id INTEGER,
                user_id TEXT NOT NULL,
                question_id INTEGER NOT NULL,
                skill TEXT NOT NULL,
                cefr_level INTEGER NOT NULL,
                user_answer TEXT NOT NULL,
                is_correct INTEGER NOT NULL,
                accuracy REAL NOT NULL,
                theta_after REAL NOT NULL,
                time_ms INTEGER NOT NULL,
                answered_at INTEGER NOT NULL
            );
            INSERT INTO placement_answers_new
                SELECT id, session_id, user_id, question_id, skill, cefr_level,
                       user_answer, is_correct, accuracy, theta_after, time_ms, answered_at
                FROM placement_answers;
            DROP TABLE placement_answers;
            ALTER TABLE placement_answers_new RENAME TO placement_answers;
            CREATE INDEX IF NOT EXISTS idx_pa_user_q ON placement_answers(user_id, question_id);
            COMMIT;
            "#,
        )?;
    }
    let _ = conn.execute("UPDATE whisper_jobs SET status = 'pending' WHERE status = 'processing'", []);
    conn.execute_batch(
        r#"
        CREATE INDEX IF NOT EXISTS idx_word_bank_lower ON word_bank(lower(word));
        CREATE INDEX IF NOT EXISTS idx_vocab_user_lower ON vocab_items(user_id, lower(word));
        CREATE INDEX IF NOT EXISTS idx_vocab_user_status_review ON vocab_items(user_id, status, next_review);
        CREATE INDEX IF NOT EXISTS idx_reading_articles_user ON reading_articles(user_id, id);
        CREATE INDEX IF NOT EXISTS idx_lookup_cache_updated ON lookup_cache(updated_at);
        CREATE INDEX IF NOT EXISTS idx_placement_sessions_user ON placement_sessions(user_id, status, completed_at, id);
        CREATE INDEX IF NOT EXISTS idx_placement_answers_session ON placement_answers(session_id);
        "#,
    )?;
    seed_sample_videos(conn)?;
    seed_word_bank(conn)?;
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

fn seed_word_bank(conn: &Connection) -> rusqlite::Result<()> {
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM word_bank", [], |r| r.get(0))?;
    if count > 0 {
        return Ok(());
    }

    let sources = [
        ("core_3000", include_str!("../data/oxford_3000.json")),
        ("advanced_2000", include_str!("../data/oxford_5000_exclusive.json")),
    ];

    conn.execute_batch("BEGIN IMMEDIATE;")?;
    let res = (|| -> rusqlite::Result<()> {
        let mut stmt = conn.prepare(
            "INSERT INTO word_bank (word, pos, level, tier, short_vi)
             VALUES (?1, ?2, ?3, ?4, NULL)
             ON CONFLICT(word) DO NOTHING",
        )?;
        for (tier, raw) in sources {
            let Ok(Value::Object(map)) = serde_json::from_str::<Value>(raw) else {
                continue;
            };
            for (_k, item) in map {
                let Some(word) = item.get("word").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) else {
                    continue;
                };
                let pos = item.get("type").and_then(|v| v.as_str()).unwrap_or("").trim();
                let level = item
                    .get("cefr")
                    .and_then(|v| v.as_str())
                    .unwrap_or("B1")
                    .trim()
                    .to_ascii_uppercase();
                stmt.execute(params![word, pos, level, tier])?;
            }
        }
        Ok(())
    })();
    if res.is_ok() {
        conn.execute_batch("COMMIT;")?;
    } else {
        let _ = conn.execute_batch("ROLLBACK;");
    }
    res
}

#[cfg(test)]
mod tests {
    use super::init_db;
    use rusqlite::Connection;

    #[test]
    fn test_word_bank_seeds_oxford_5000_without_duplicates() {
        let conn = Connection::open_in_memory().unwrap();
        init_db(&conn).unwrap();
        let core: i64 = conn
            .query_row("SELECT COUNT(*) FROM word_bank WHERE tier = 'core_3000'", [], |r| r.get(0))
            .unwrap();
        let adv: i64 = conn
            .query_row("SELECT COUNT(*) FROM word_bank WHERE tier = 'advanced_2000'", [], |r| r.get(0))
            .unwrap();
        assert!(core >= 2800, "expected ~3000 core words, got {}", core);
        assert!(adv >= 1800, "expected ~2000 advanced words, got {}", adv);
    }
}
