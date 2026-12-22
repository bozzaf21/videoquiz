use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use crate::db::SharedState;
use crate::tts::{split_tts_chunks, synthesize_groq_wav};

use super::{CefrLevel, PlacementQuestion, QuestionPayload, QuestionType, Skill};

const GROQ_MODELS: &[&str] = &[
    "openai/gpt-oss-120b",
    "qwen/qwen3.8-27b",
    "openai/gpt-oss-20b",
];

const GEMINI_MODELS: &[&str] = &[
    "gemini-2.5-flash-lite",
    "gemini-2.5-flash",
    "gemini-2.0-flash",
];

pub fn placement_audio_path(id: i64, ext: &str) -> PathBuf {
    dirs::data_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("EchoLine")
        .join("placement_audio")
        .join(format!("{}.{}", id, ext))
}

pub fn content_hash(skill: Skill, cefr_level: u8, prompt_text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(skill.as_str().as_bytes());
    hasher.update(b":");
    hasher.update([cefr_level]);
    hasher.update(b":");
    hasher.update(prompt_text.trim().to_ascii_lowercase().as_bytes());
    let digest = hasher.finalize();
    let mut out = String::with_capacity(64);
    for b in digest {
        out.push_str(&format!("{:02x}", b));
    }
    out
}

pub fn insert_question(
    conn: &Connection,
    skill: Skill,
    question_type: QuestionType,
    cefr_level: u8,
    prompt_text: &str,
    payload: &QuestionPayload,
    audio_path: Option<&str>,
) -> rusqlite::Result<Option<i64>> {
    let hash = content_hash(skill, cefr_level, prompt_text);
    let payload_json = serde_json::to_string(payload).unwrap_or_else(|_| "{}".to_string());
    let now = Utc::now().timestamp();
    let changed = conn.execute(
        "INSERT OR IGNORE INTO placement_questions
            (skill, question_type, cefr_level, prompt_text, payload_json, audio_path, content_hash, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            skill.as_str(),
            question_type.as_str(),
            cefr_level as i64,
            prompt_text.trim(),
            payload_json,
            audio_path,
            hash,
            now
        ],
    )?;
    if changed == 0 {
        return Ok(None);
    }
    Ok(Some(conn.last_insert_rowid()))
}

fn row_to_question(r: &rusqlite::Row<'_>) -> rusqlite::Result<Option<PlacementQuestion>> {
    let id: i64 = r.get(0)?;
    let skill_s: String = r.get(1)?;
    let qtype_s: String = r.get(2)?;
    let level: i64 = r.get(3)?;
    let prompt_text: String = r.get(4)?;
    let payload_json: String = r.get(5)?;
    let audio_path: Option<String> = r.get(6)?;

    let (Some(skill), Some(question_type)) = (
        Skill::from_str_lossy(&skill_s),
        QuestionType::from_str_lossy(&qtype_s),
    ) else {
        return Ok(None);
    };
    let payload: QuestionPayload = serde_json::from_str(&payload_json).unwrap_or_default();
    Ok(Some(PlacementQuestion {
        id,
        skill,
        question_type,
        cefr_level: level.clamp(1, 6) as u8,
        prompt_text,
        payload,
        audio_path,
    }))
}

pub fn get_question_by_id(conn: &Connection, id: i64) -> rusqlite::Result<Option<PlacementQuestion>> {
    conn.query_row(
        "SELECT id, skill, question_type, cefr_level, prompt_text, payload_json, audio_path
         FROM placement_questions WHERE id = ?1",
        params![id],
        row_to_question,
    )
    .optional()
    .map(Option::flatten)
}

pub fn count_unused_questions(
    conn: &Connection,
    user_id: &str,
    skill: Skill,
    cefr_level: u8,
) -> rusqlite::Result<i64> {
    conn.query_row(
        "SELECT COUNT(*) FROM placement_questions q
         WHERE q.skill = ?1 AND q.cefr_level = ?2
           AND (q.skill != 'listening' OR (q.audio_path IS NOT NULL AND TRIM(q.audio_path) != ''))
           AND NOT EXISTS (
               SELECT 1 FROM placement_answers a
               WHERE a.user_id = ?3 AND a.question_id = q.id
           )",
        params![skill.as_str(), cefr_level as i64, user_id],
        |r| r.get(0),
    )
}

/// Fetches an unused question near `target_level` (expanding outward 0, -1, +1, -2, +2, ...).
pub fn fetch_unused_question(
    conn: &Connection,
    user_id: &str,
    skill: Skill,
    target_level: u8,
    exclude_ids: &[i64],
) -> rusqlite::Result<Option<PlacementQuestion>> {
    let excluded: HashSet<i64> = exclude_ids.iter().copied().collect();
    let target = target_level.clamp(1, 6) as i64;
    let offsets = [0i64, -1, 1, -2, 2, -3, 3, -4, 4, -5, 5];

    let mut stmt = conn.prepare(
        "SELECT q.id, q.skill, q.question_type, q.cefr_level, q.prompt_text, q.payload_json, q.audio_path
         FROM placement_questions q
         WHERE q.skill = ?1 AND q.cefr_level = ?2
           AND (q.skill != 'listening' OR (q.audio_path IS NOT NULL AND TRIM(q.audio_path) != ''))
           AND NOT EXISTS (
               SELECT 1 FROM placement_answers a
               WHERE a.user_id = ?3 AND a.question_id = q.id
           )
         ORDER BY RANDOM()
         LIMIT 25",
    )?;

    for off in offsets {
        let lvl = target + off;
        if !(1..=6).contains(&lvl) {
            continue;
        }
        let rows = stmt.query_map(params![skill.as_str(), lvl, user_id], row_to_question)?;
        for row in rows.flatten().flatten() {
            if excluded.contains(&row.id) {
                continue;
            }
            if row.skill == Skill::Listening
                && !row
                    .audio_path
                    .as_deref()
                    .map(|p| std::path::Path::new(p).exists())
                    .unwrap_or(false)
            {
                continue;
            }
            return Ok(Some(row));
        }
    }
    Ok(None)
}

fn shuffle_with_getrandom<T>(items: &mut [T]) {
    if items.len() <= 1 {
        return;
    }
    let mut buf = [0u8; 32];
    let _ = getrandom::getrandom(&mut buf);
    for i in (1..items.len()).rev() {
        let r = buf[i % buf.len()] as usize;
        let j = r % (i + 1);
        items.swap(i, j);
    }
}

/// 0ms vocabulary MCQ generator backed by `word_bank` (plus `lookup_cache` meanings when `short_vi` is NULL).
pub fn generate_vocab_mcq(
    conn: &Connection,
    cefr_level: u8,
    exclude_words: &[String],
) -> rusqlite::Result<Option<PlacementQuestion>> {
    let level = CefrLevel::from_u8(cefr_level);
    let excluded: HashSet<String> = exclude_words
        .iter()
        .map(|w| w.trim().to_ascii_lowercase())
        .collect();

    // Collect candidates with Vietnamese meanings from word_bank.short_vi first.
    let mut pool: Vec<(String, String, String)> = Vec::new();
    let mut stmt = conn.prepare(
        "SELECT word, pos, short_vi FROM word_bank
         WHERE level = ?1 AND short_vi IS NOT NULL AND TRIM(short_vi) != ''
         ORDER BY RANDOM()
         LIMIT 40",
    )?;
    for row in stmt
        .query_map(params![level.as_str()], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?
        .flatten()
    {
        if !excluded.contains(&row.0.to_ascii_lowercase()) {
            pool.push(row);
        }
    }

    // Supplement with cached lookup meanings if short_vi is sparse (e.g. fresh DB seed).
    if pool.len() < 4 {
        let mut lstmt = conn.prepare(
            "SELECT w.word, w.pos, l.payload
             FROM lookup_cache l
             JOIN word_bank w ON (
               l.word = 'deep:v1:' || lower(w.word)
               OR l.word = 'dict:v2:' || lower(w.word)
               OR (l.word >= 'gemini:v6:' || lower(w.word) || '::'
                   AND l.word < 'gemini:v6:' || lower(w.word) || ':;')
             )
             WHERE w.level = ?1
             ORDER BY RANDOM()
             LIMIT 40",
        )?;
        let seen_words: HashSet<String> = pool.iter().map(|p| p.0.to_ascii_lowercase()).collect();
        for row in lstmt
            .query_map(params![level.as_str()], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })?
            .flatten()
        {
            let lower = row.0.to_ascii_lowercase();
            if excluded.contains(&lower) || seen_words.contains(&lower) {
                continue;
            }
            if let Ok(val) = serde_json::from_str::<Value>(&row.2) {
                if let Some(vi) = val
                    .get("viMeaning")
                    .or_else(|| val.get("meaning"))
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                {
                    if !vi.is_empty() {
                        pool.push((row.0, row.1, vi.to_string()));
                    }
                }
            }
        }
    }

    // Deduplicate meanings so distractors are always distinct.
    let mut unique_pool: Vec<(String, String, String)> = Vec::new();
    let mut seen_meanings = HashSet::new();
    for item in pool {
        let key = item.2.to_ascii_lowercase();
        if seen_meanings.insert(key) {
            unique_pool.push(item);
        }
        if unique_pool.len() >= 4 {
            break;
        }
    }

    if unique_pool.len() < 4 {
        return Ok(None);
    }

    let (target_word, pos, target_meaning) = unique_pool[0].clone();
    let mut options: Vec<(String, bool)> = unique_pool
        .into_iter()
        .enumerate()
        .map(|(i, (_, _, m))| (m, i == 0))
        .collect();
    shuffle_with_getrandom(&mut options);

    let correct_index = options.iter().position(|(_, is_ok)| *is_ok).unwrap_or(0);
    let option_texts: Vec<String> = options.into_iter().map(|(m, _)| m).collect();
    let prompt_text = if pos.is_empty() {
        format!("Từ \"{}\" có nghĩa là gì?", target_word)
    } else {
        format!("Từ \"{}\" ({}) có nghĩa là gì?", target_word, pos)
    };
    let payload = QuestionPayload {
        options: option_texts,
        correct_index: Some(correct_index),
        answer_text: Some(target_meaning.clone()),
        explanation: format!("\"{}\" ({}) = {}", target_word, level.as_str(), target_meaning),
        target_word: Some(target_word),
        grammar_point: None,
    };

    let inserted_id = insert_question(
        conn,
        Skill::Vocab,
        QuestionType::Mcq,
        level.as_u8(),
        &prompt_text,
        &payload,
        None,
    )?;

    let id = match inserted_id {
        Some(new_id) => new_id,
        None => {
            let hash = content_hash(Skill::Vocab, level.as_u8(), &prompt_text);
            conn.query_row(
                "SELECT id FROM placement_questions WHERE content_hash = ?1",
                params![hash],
                |r| r.get(0),
            )?
        }
    };

    Ok(Some(PlacementQuestion {
        id,
        skill: Skill::Vocab,
        question_type: QuestionType::Mcq,
        cefr_level: level.as_u8(),
        prompt_text,
        payload,
        audio_path: None,
    }))
}

fn is_groq_key(key: &str) -> bool {
    key.trim().starts_with("gsk_")
}

async fn call_llm_json(http: &reqwest::Client, api_key: &str, prompt: &str) -> Option<Value> {
    if api_key.trim().is_empty() {
        return None;
    }
    if is_groq_key(api_key) {
        for model in GROQ_MODELS {
            let body = json!({
                "model": model,
                "messages": [{ "role": "user", "content": prompt }],
                "response_format": { "type": "json_object" },
                "temperature": 0.4
            });
            let Ok(res) = http
                .post("https://api.groq.com/openai/v1/chat/completions")
                .header("Authorization", format!("Bearer {}", api_key))
                .json(&body)
                .timeout(Duration::from_secs(8))
                .send()
                .await
            else {
                continue;
            };
            if !res.status().is_success() {
                continue;
            }
            if let Ok(data) = res.json::<Value>().await {
                if let Some(raw) = data.pointer("/choices/0/message/content").and_then(|v| v.as_str()) {
                    let clean = raw
                        .trim()
                        .trim_start_matches("```json")
                        .trim_start_matches("```")
                        .trim_end_matches("```")
                        .trim();
                    if let Ok(val) = serde_json::from_str::<Value>(clean) {
                        return Some(val);
                    }
                }
            }
        }
        return None;
    }

    for model in GEMINI_MODELS {
        let mut cfg = json!({
            "responseMimeType": "application/json",
            "temperature": 0.4
        });
        if model.starts_with("gemini-2.5") {
            if let Some(obj) = cfg.as_object_mut() {
                obj.insert("thinkingConfig".into(), json!({ "thinkingBudget": 0 }));
            }
        }
        let body = json!({
            "contents": [{ "role": "user", "parts": [{ "text": prompt }] }],
            "generationConfig": cfg
        });
        let url = format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
            model
        );
        let Ok(res) = http
            .post(url)
            .header("x-goog-api-key", api_key)
            .json(&body)
            .timeout(Duration::from_secs(8))
            .send()
            .await
        else {
            continue;
        };
        if !res.status().is_success() {
            continue;
        }
        if let Ok(data) = res.json::<Value>().await {
            if let Some(raw) = data
                .pointer("/candidates/0/content/parts/0/text")
                .and_then(|v| v.as_str())
            {
                let clean = raw
                    .trim()
                    .trim_start_matches("```json")
                    .trim_start_matches("```")
                    .trim_end_matches("```")
                    .trim();
                if let Ok(val) = serde_json::from_str::<Value>(clean) {
                    return Some(val);
                }
            }
        }
    }
    None
}

fn build_batch_prompt(skill: Skill, level: CefrLevel, count: usize) -> String {
    match skill {
        Skill::Grammar => format!(
            "Generate {} English grammar placement MCQ questions at CEFR level {}.\n\
             Return JSON only: {{\"questions\":[{{\"prompt_text\":\"...\",\"options\":[\"a\",\"b\",\"c\",\"d\"],\"correct_index\":0,\"explanation\":\"short Vietnamese explanation\",\"grammar_point\":\"...\",\"target_word\":\"optional\"}}]}}",
            count,
            level.as_str()
        ),
        Skill::Reading => format!(
            "Generate {} short English reading comprehension MCQ questions (2-4 sentences each) at CEFR level {}.\n\
             Return JSON only: {{\"questions\":[{{\"prompt_text\":\"passage + question\",\"options\":[\"a\",\"b\",\"c\",\"d\"],\"correct_index\":0,\"explanation\":\"short Vietnamese explanation\",\"target_word\":\"optional\"}}]}}",
            count,
            level.as_str()
        ),
        Skill::Listening => format!(
            "Generate {} natural spoken English sentences for dictation listening practice at CEFR level {} (8-18 words each).\n\
             Return JSON only: {{\"questions\":[{{\"prompt_text\":\"spoken sentence\",\"answer_text\":\"same spoken sentence\",\"explanation\":\"short Vietnamese translation\",\"target_word\":\"optional\"}}]}}",
            count,
            level.as_str()
        ),
        Skill::Vocab => format!(
            "Generate {} English vocabulary MCQ questions with Vietnamese meanings at CEFR level {}.\n\
             Return JSON only: {{\"questions\":[{{\"prompt_text\":\"...\",\"options\":[\"a\",\"b\",\"c\",\"d\"],\"correct_index\":0,\"explanation\":\"short Vietnamese explanation\",\"target_word\":\"word\"}}]}}",
            count,
            level.as_str()
        ),
    }
}

fn passes_word_bank_check(conn: &Connection, target_word: Option<&str>, target_level: u8) -> bool {
    let Some(word) = target_word.map(str::trim).filter(|s| !s.is_empty()) else {
        return true;
    };
    let found: Option<String> = conn
        .query_row(
            "SELECT level FROM word_bank WHERE LOWER(word) = LOWER(?1)",
            params![word],
            |r| r.get(0),
        )
        .optional()
        .ok()
        .flatten();
    if let Some(level_str) = found {
        if let Some(wb_lvl) = CefrLevel::from_str_lossy(&level_str) {
            return (wb_lvl.as_u8() as i32 - target_level as i32).abs() <= 1;
        }
    }
    true
}

fn pick_unused_vocab_seeds(conn: &Connection, level: CefrLevel, limit: usize) -> Vec<String> {
    let mut existing: HashSet<String> = HashSet::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT LOWER(json_extract(payload_json, '$.target_word'))
         FROM placement_questions
         WHERE skill = 'vocab' AND json_extract(payload_json, '$.target_word') IS NOT NULL",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
            for w in rows.flatten() {
                existing.insert(w);
            }
        }
    }

    let mut seeds = Vec::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT word FROM word_bank WHERE level = ?1 ORDER BY RANDOM() LIMIT 60",
    ) {
        if let Ok(rows) = stmt.query_map(params![level.as_str()], |r| r.get::<_, String>(0)) {
            for w in rows.flatten() {
                if !existing.contains(&w.to_ascii_lowercase()) {
                    seeds.push(w);
                    if seeds.len() >= limit {
                        break;
                    }
                }
            }
        }
    }
    seeds
}

/// Calls Groq/Gemini to generate a batch of questions and persists them to `placement_questions`.
pub async fn refill_skill_batch(
    state: &SharedState,
    api_key: &str,
    skill: Skill,
    cefr_level: u8,
    count: usize,
) -> usize {
    let level = CefrLevel::from_u8(cefr_level);
    let prompt = if skill == Skill::Vocab {
        let seeds = state
            .db
            .lock()
            .ok()
            .map(|conn| pick_unused_vocab_seeds(&conn, level, 10))
            .unwrap_or_default();
        if seeds.is_empty() {
            build_batch_prompt(skill, level, count)
        } else {
            format!(
                "Generate {} English vocabulary placement MCQ questions at CEFR level {}.\n\
                 Pick {} distinct words from this Oxford 5000 seed list: [{}].\n\
                 Prefer contextual fill-in-the-blank sentences or meaning-in-context questions (avoid bare translation-only prompts).\n\
                 Ensure strictly ONE option fits both grammar and meaning; do NOT use antonyms (like raise/lower) as distractors unless the sentence has a clear context clue that locks the answer.\n\
                 Return JSON only: {{\"questions\":[{{\"prompt_text\":\"...\",\"options\":[\"a\",\"b\",\"c\",\"d\"],\"correct_index\":0,\"explanation\":\"short Vietnamese explanation\",\"target_word\":\"exact word from list\"}}]}}",
                count,
                level.as_str(),
                count,
                seeds.join(", ")
            )
        }
    } else {
        build_batch_prompt(skill, level, count)
    };
    let Some(val) = call_llm_json(&state.http, api_key, &prompt).await else {
        return 0;
    };
    let Some(items) = val.get("questions").and_then(|v| v.as_array()) else {
        return 0;
    };

    let mut inserted_ids: Vec<(i64, String)> = Vec::new();
    {
        let Ok(conn) = state.db.lock() else {
            return 0;
        };
        for item in items {
            let Some(prompt_text) = item
                .get("prompt_text")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            else {
                continue;
            };
            let target_word = item
                .get("target_word")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            if !passes_word_bank_check(&conn, target_word.as_deref(), level.as_u8()) {
                continue;
            }
            let explanation = item
                .get("explanation")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();

            let (qtype, payload) = if skill == Skill::Listening {
                let answer_text = item
                    .get("answer_text")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(prompt_text)
                    .to_string();
                (
                    QuestionType::Dictation,
                    QuestionPayload {
                        options: Vec::new(),
                        correct_index: None,
                        answer_text: Some(answer_text),
                        explanation,
                        target_word,
                        grammar_point: None,
                    },
                )
            } else {
                let options: Vec<String> = item
                    .get("options")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
                            .filter(|s| !s.is_empty())
                            .collect()
                    })
                    .unwrap_or_default();
                let correct_index = item
                    .get("correct_index")
                    .and_then(|v| v.as_u64())
                    .map(|i| i as usize);
                if options.len() != 4 || correct_index.map(|i| i >= 4).unwrap_or(true) {
                    continue;
                }
                let grammar_point = item
                    .get("grammar_point")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
                (
                    QuestionType::Mcq,
                    QuestionPayload {
                        options,
                        correct_index,
                        answer_text: None,
                        explanation,
                        target_word,
                        grammar_point,
                    },
                )
            };

            if let Ok(Some(id)) = insert_question(&conn, skill, qtype, level.as_u8(), prompt_text, &payload, None) {
                inserted_ids.push((id, prompt_text.to_string()));
            }
        }
    }

    if skill == Skill::Listening && is_groq_key(api_key) {
        for (idx, (id, text)) in inserted_ids.iter().enumerate() {
            if idx > 0 {
                // Keep Groq Orpheus TTS safely under the 10 RPM limit.
                tokio::time::sleep(Duration::from_secs(7)).await;
            }
            let chunks = split_tts_chunks(text, 180);
            if let Some(wav) = synthesize_groq_wav(&state.http, api_key, &chunks).await {
                let path = placement_audio_path(*id, "wav");
                if let Some(parent) = path.parent() {
                    let _ = std::fs::create_dir_all(parent);
                }
                if std::fs::write(&path, wav).is_ok() {
                    if let Ok(conn) = state.db.lock() {
                        let _ = conn.execute(
                            "UPDATE placement_questions SET audio_path = ?1 WHERE id = ?2",
                            params![path.to_string_lossy().to_string(), id],
                        );
                    }
                }
            }
        }
    }

    inserted_ids.len()
}

static REFILL_RUNNING: AtomicBool = AtomicBool::new(false);

struct RefillGuard;
impl Drop for RefillGuard {
    fn drop(&mut self) {
        REFILL_RUNNING.store(false, Ordering::Release);
    }
}

/// Spawns a non-blocking, rate-limit-friendly background refill for `vocab`, `grammar`,
/// `reading`, and `listening` across `center_level - 1 ..= center_level + 1` (prioritizing `center_level`).
pub fn spawn_pool_refill(state: SharedState, user_id: String, api_key: String, center_level: u8) {
    if api_key.trim().is_empty() {
        return;
    }
    if REFILL_RUNNING
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }
    tokio::spawn(async move {
        let _guard = RefillGuard;
        let min_lvl = center_level.saturating_sub(1).max(1);
        let max_lvl = (center_level + 1).min(6);
        let skills = [Skill::Vocab, Skill::Grammar, Skill::Reading, Skill::Listening];

        let mut needed: Vec<(Skill, u8)> = Vec::new();
        if let Ok(conn) = state.db.lock() {
            for skill in skills {
                for lvl in min_lvl..=max_lvl {
                    if count_unused_questions(&conn, &user_id, skill, lvl).unwrap_or(0) < 5 {
                        needed.push((skill, lvl));
                    }
                }
            }
        }

        // Prioritize the user's current estimated level and cap burst size per trigger.
        needed.sort_by_key(|&(_, lvl)| lvl.abs_diff(center_level));
        needed.truncate(4);

        for (idx, (skill, lvl)) in needed.into_iter().enumerate() {
            if idx > 0 {
                // Keep Groq LLM calls safely under the 10 RPM limit.
                tokio::time::sleep(Duration::from_secs(7)).await;
            }
            let _ = refill_skill_batch(&state, &api_key, skill, lvl, 5).await;
        }
    });
}
