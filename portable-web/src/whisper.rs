use crate::db::SharedState;
use crate::youtube::{clamp_overlaps, ParsedSegment};
use rusqlite::{params, OptionalExtension};
use serde_json::Value;
use std::path::PathBuf;
use std::process::Command;
use std::time::Duration;

const CHUNK_SECONDS: u64 = 90; // 90s (~20 subtitle lines, ~1.4 MB m4a, fast initial load)

pub enum TranscribeErr {
    RateLimit(u64),
    Other(String),
}

const MAX_SUB_WORDS: usize = 16;
const MAX_SUB_CHARS: usize = 95;
const MAX_SUB_SECS: f64 = 7.0;
const PAUSE_SPLIT_SECS: f64 = 0.8;

fn append_word_token(buf: &mut String, token: &str) {
    if buf.is_empty() {
        buf.push_str(token);
    } else if token.starts_with(|c: char| matches!(c, '.' | ',' | '?' | '!' | ';' | ':' | '\'' | '’' | ')' | ']')) {
        buf.push_str(token);
    } else {
        buf.push(' ');
        buf.push_str(token);
    }
}

fn is_sentence_end(token: &str) -> bool {
    let clean = token.trim_end_matches(|c: char| matches!(c, '"' | '\'' | '”' | '’' | ')'));
    if clean.ends_with('?') || clean.ends_with('!') {
        return true;
    }
    if clean.ends_with('.') && !clean.ends_with("..") {
        let lower = clean.to_ascii_lowercase();
        return !matches!(lower.as_str(), "mr." | "mrs." | "ms." | "dr." | "prof." | "vs." | "etc.");
    }
    false
}

fn group_whisper_words(words: &[Value], offset_sec: f64) -> Vec<ParsedSegment> {
    let mut out = Vec::new();
    let mut buf = String::new();
    let mut count = 0usize;
    let mut seg_start = 0.0f64;
    let mut seg_end = 0.0f64;

    for item in words {
        let token = item.get("word").and_then(|v| v.as_str()).unwrap_or("").trim();
        if token.is_empty() {
            continue;
        }
        let w_start = item.get("start").and_then(|v| v.as_f64()).unwrap_or(seg_end) + offset_sec;
        let w_end = item.get("end").and_then(|v| v.as_f64()).unwrap_or(w_start + 0.3) + offset_sec;

        if !buf.is_empty() && count >= 3 && (w_start - seg_end) >= PAUSE_SPLIT_SECS {
            out.push(ParsedSegment {
                start_sec: seg_start.max(0.0),
                end_sec: seg_end.max(seg_start + 0.3),
                text: std::mem::take(&mut buf),
            });
            count = 0;
        }

        if buf.is_empty() {
            seg_start = w_start.max(0.0);
        }
        append_word_token(&mut buf, token);
        count += 1;
        seg_end = w_end.max(seg_start + 0.2);

        let is_clause = token.ends_with(|c| matches!(c, ',' | ';' | ':'));
        let should_flush = (count >= 2 && is_sentence_end(token))
            || (is_clause && (count >= 8 || buf.len() >= 55))
            || count >= MAX_SUB_WORDS
            || buf.len() >= MAX_SUB_CHARS
            || (seg_end - seg_start) >= MAX_SUB_SECS;

        if should_flush {
            out.push(ParsedSegment {
                start_sec: seg_start.max(0.0),
                end_sec: seg_end.max(seg_start + 0.3),
                text: std::mem::take(&mut buf),
            });
            count = 0;
        }
    }

    if !buf.is_empty() {
        out.push(ParsedSegment {
            start_sec: seg_start.max(0.0),
            end_sec: seg_end.max(seg_start + 0.3),
            text: buf,
        });
    }
    out
}

fn split_long_segment(start_sec: f64, end_sec: f64, text: &str) -> Vec<ParsedSegment> {
    let words: Vec<&str> = text.split_whitespace().collect();
    if words.len() <= MAX_SUB_WORDS && text.len() <= MAX_SUB_CHARS {
        return vec![ParsedSegment {
            start_sec: start_sec.max(0.0),
            end_sec: end_sec.max(start_sec + 0.3),
            text: text.to_string(),
        }];
    }

    let mut chunks: Vec<String> = Vec::new();
    let mut cur: Vec<&str> = Vec::new();
    let mut cur_len = 0usize;
    for w in words {
        cur_len += w.len() + if cur.is_empty() { 0 } else { 1 };
        cur.push(w);
        let is_clause = w.ends_with(|c| matches!(c, ',' | ';' | ':'));
        let flush = (cur.len() >= 3 && is_sentence_end(w))
            || (is_clause && (cur.len() >= 8 || cur_len >= 55))
            || cur.len() >= MAX_SUB_WORDS
            || cur_len >= MAX_SUB_CHARS;
        if flush {
            chunks.push(cur.join(" "));
            cur.clear();
            cur_len = 0;
        }
    }
    if !cur.is_empty() {
        chunks.push(cur.join(" "));
    }

    let total_chars: usize = chunks.iter().map(|c| c.len().max(1)).sum();
    let total_dur = (end_sec - start_sec).max(0.3 * chunks.len() as f64);
    let mut t = start_sec.max(0.0);
    chunks
        .into_iter()
        .map(|chunk| {
            let dur = total_dur * (chunk.len().max(1) as f64 / total_chars.max(1) as f64);
            let s = t;
            t += dur;
            ParsedSegment {
                start_sec: s,
                end_sec: t.max(s + 0.3),
                text: chunk,
            }
        })
        .collect()
}

pub fn parse_whisper_segments(val: &Value, offset_sec: f64) -> Vec<ParsedSegment> {
    if let Some(words) = val.get("words").and_then(|v| v.as_array()).filter(|a| !a.is_empty()) {
        let grouped = group_whisper_words(words, offset_sec);
        if !grouped.is_empty() {
            return clamp_overlaps(grouped);
        }
    }

    let mut out = Vec::new();
    if let Some(arr) = val.get("segments").and_then(|v| v.as_array()) {
        for item in arr {
            let text = item
                .get("text")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if text.is_empty() {
                continue;
            }
            let start = item.get("start").and_then(|v| v.as_f64()).unwrap_or(0.0) + offset_sec;
            let end = item.get("end").and_then(|v| v.as_f64()).unwrap_or(start + 2.0) + offset_sec;
            out.extend(split_long_segment(start, end, text));
        }
    } else if let Some(text) = val.get("text").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
        out.extend(split_long_segment(offset_sec, offset_sec + 5.0, text));
    }
    clamp_overlaps(out)
}

pub fn build_multipart_body(boundary: &str, audio_bytes: &[u8], filename: &str, lang: &str) -> Vec<u8> {
    let mut body = Vec::with_capacity(audio_bytes.len() + 1024);
    let mut push_field = |name: &str, value: &str| {
        body.extend_from_slice(format!("--{}\r\nContent-Disposition: form-data; name=\"{}\"\r\n\r\n{}\r\n", boundary, name, value).as_bytes());
    };
    push_field("model", "whisper-large-v3");
    push_field("temperature", "0");
    push_field("response_format", "verbose_json");
    push_field("timestamp_granularities[]", "segment");
    push_field("timestamp_granularities[]", "word");
    push_field(
        "prompt",
        "Hello, welcome. Let's transcribe clearly with proper capitalization and punctuation.",
    );
    if !lang.trim().is_empty() {
        push_field("language", lang.trim());
    }
    body.extend_from_slice(
        format!(
            "--{}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{}\"\r\nContent-Type: audio/mp4\r\n\r\n",
            boundary, filename
        )
        .as_bytes(),
    );
    body.extend_from_slice(audio_bytes);
    body.extend_from_slice(format!("\r\n--{}--\r\n", boundary).as_bytes());
    body
}

pub async fn transcribe_chunk(
    http: &reqwest::Client,
    api_key: &str,
    chunk_path: &str,
    lang: &str,
    offset_sec: f64,
) -> Result<Vec<ParsedSegment>, TranscribeErr> {
    let bytes = std::fs::read(chunk_path)
        .map_err(|e| TranscribeErr::Other(format!("Không đọc được file audio tạm: {}", e)))?;
    let filename = std::path::Path::new(chunk_path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("chunk.m4a");
    let boundary = "----EchoLineWhisperBoundary7d9f2a";
    let body = build_multipart_body(boundary, &bytes, filename, lang);

    let res = http
        .post("https://api.groq.com/openai/v1/audio/transcriptions")
        .header("Authorization", format!("Bearer {}", api_key))
        .header("Content-Type", format!("multipart/form-data; boundary={}", boundary))
        .body(body)
        .timeout(Duration::from_secs(120))
        .send()
        .await
        .map_err(|e| TranscribeErr::Other(format!("Lỗi mạng Groq Whisper: {}", e)))?;

    let status = res.status();
    if status.as_u16() == 429 {
        let retry_secs = res
            .headers()
            .get("retry-after")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.trim().parse::<u64>().ok())
            .unwrap_or(300)
            .max(60);
        return Err(TranscribeErr::RateLimit(retry_secs));
    }
    if !status.is_success() {
        let msg = res
            .json::<Value>()
            .await
            .ok()
            .and_then(|v| v.pointer("/error/message").and_then(|m| m.as_str()).map(str::to_string))
            .unwrap_or_else(|| format!("HTTP {}", status));
        return Err(TranscribeErr::Other(format!("Groq Whisper: {}", msg)));
    }

    let val = res
        .json::<Value>()
        .await
        .map_err(|e| TranscribeErr::Other(format!("Lỗi đọc JSON Whisper: {}", e)))?;
    Ok(parse_whisper_segments(&val, offset_sec))
}

fn whisper_work_dir() -> PathBuf {
    std::env::temp_dir().join("echoline_whisper")
}

pub async fn prepare_whisper_chunks(youtube_id: &str) -> Result<Vec<(i64, f64, String)>, String> {
    let yt_id = youtube_id.to_string();
    tokio::task::spawn_blocking(move || {
        let dir = whisper_work_dir();
        std::fs::create_dir_all(&dir).map_err(|e| format!("Không tạo được thư mục tạm: {}", e))?;

        // Clean any stale chunks for this youtube_id
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for e in entries.flatten() {
                if let Some(name) = e.file_name().to_str() {
                    if name.starts_with(&yt_id) {
                        let _ = std::fs::remove_file(e.path());
                    }
                }
            }
        }

        let out_tpl = dir.join(format!("{}.%(ext)s", yt_id));
        let yt_url = format!("https://www.youtube.com/watch?v={}", yt_id);
        let dl = Command::new("yt-dlp")
            .args([
                "-f",
                "140/ba[ext=m4a]/ba",
                "--no-playlist",
                "-o",
                out_tpl.to_str().unwrap_or(""),
                &yt_url,
            ])
            .output()
            .map_err(|e| format!("Không chạy được yt-dlp (cần cài yt-dlp trên máy chủ): {}", e))?;
        if !dl.status.success() {
            let err_txt = String::from_utf8_lossy(&dl.stderr);
            return Err(format!("yt-dlp tải audio thất bại: {}", err_txt.lines().last().unwrap_or("")));
        }

        let downloaded = std::fs::read_dir(&dir)
            .ok()
            .and_then(|rd| {
                rd.flatten()
                    .find(|e| {
                        e.file_name()
                            .to_str()
                            .map(|n| n.starts_with(&format!("{}.", yt_id)))
                            .unwrap_or(false)
                    })
                    .map(|e| e.path())
            })
            .ok_or_else(|| "Không tìm thấy file audio sau khi tải.".to_string())?;

        let is_m4a = downloaded
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("m4a"))
            .unwrap_or(false);
        let chunk_tpl = dir.join(format!("{}_chunk_%03d.m4a", yt_id));
        let mut ff_cmd = Command::new("ffmpeg");
        ff_cmd.args([
            "-y",
            "-i",
            downloaded.to_str().unwrap_or(""),
            "-vn",
            "-f",
            "segment",
            "-segment_time",
            &CHUNK_SECONDS.to_string(),
            "-reset_timestamps",
            "1",
        ]);
        if is_m4a {
            ff_cmd.args(["-c:a", "copy"]);
        } else {
            ff_cmd.args(["-c:a", "aac", "-b:a", "48k", "-ac", "1"]);
        }
        ff_cmd.arg(chunk_tpl.to_str().unwrap_or(""));
        let ff = ff_cmd
            .output()
            .map_err(|e| format!("Không chạy được ffmpeg (cần cài ffmpeg trên máy chủ): {}", e))?;
        let _ = std::fs::remove_file(&downloaded);
        if !ff.status.success() {
            return Err("ffmpeg tách audio thất bại.".into());
        }

        let mut files: Vec<PathBuf> = std::fs::read_dir(&dir)
            .map_err(|e| e.to_string())?
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                p.file_name()
                    .and_then(|n| n.to_str())
                    .map(|n| n.starts_with(&format!("{}_chunk_", yt_id)) && n.ends_with(".m4a"))
                    .unwrap_or(false)
            })
            .collect();
        files.sort();
        if files.is_empty() {
            return Err("Không tạo được đoạn audio nào để bóc phụ đề.".into());
        }

        Ok(files
            .into_iter()
            .enumerate()
            .map(|(i, p)| {
                (
                    i as i64,
                    (i as u64 * CHUNK_SECONDS) as f64,
                    p.to_string_lossy().to_string(),
                )
            })
            .collect())
    })
    .await
    .map_err(|e| format!("Lỗi tác vụ nền: {}", e))?
}

pub async fn process_job(state: &SharedState, job_id: i64) -> Result<(), String> {
    let job: Option<(i64, String, String, f64, String, String)> = {
        let db = state.db.lock().map_err(|_| "DB lock".to_string())?;
        db.query_row(
            "SELECT j.video_id, j.lang, j.chunk_path, j.offset_sec, u.api_key, j.user_id
             FROM whisper_jobs j JOIN users u ON u.id = j.user_id
             WHERE j.id = ?1",
            params![job_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?
    };

    let Some((video_id, lang, chunk_path, offset_sec, api_key, _user_id)) = job else {
        return Ok(());
    };
    if api_key.trim().is_empty() {
        if let Ok(db) = state.db.lock() {
            let _ = db.execute(
                "UPDATE whisper_jobs SET status = 'failed', error = 'Thiếu Groq API Key' WHERE id = ?1",
                params![job_id],
            );
        }
        let _ = std::fs::remove_file(&chunk_path);
        return Err("Thiếu Groq API Key.".into());
    }

    match transcribe_chunk(&state.http, &api_key, &chunk_path, &lang, offset_sec).await {
        Ok(segs) => {
            if let Ok(mut db) = state.db.lock() {
                if let Ok(tx) = db.transaction() {
                    let next_idx: i64 = tx
                        .query_row(
                            "SELECT COALESCE(MAX(idx), -1) + 1 FROM segments WHERE video_id = ?1",
                            params![video_id],
                            |r| r.get(0),
                        )
                        .unwrap_or(0);
                    for (i, s) in segs.iter().enumerate() {
                        let _ = tx.execute(
                            "INSERT INTO segments (video_id, idx, start_sec, end_sec, text) VALUES (?1, ?2, ?3, ?4, ?5)",
                            params![video_id, next_idx + i as i64, s.start_sec, s.end_sec, s.text],
                        );
                    }
                    let _ = tx.execute(
                        "UPDATE whisper_jobs SET status = 'done', error = '' WHERE id = ?1",
                        params![job_id],
                    );
                    let _ = tx.commit();
                }
            }
            let _ = std::fs::remove_file(&chunk_path);
            Ok(())
        }
        Err(TranscribeErr::RateLimit(wait_secs)) => {
            if let Ok(db) = state.db.lock() {
                let _ = db.execute(
                    &format!(
                        "UPDATE whisper_jobs SET status = 'pending', error = 'Đợi quota Groq', next_retry_at = datetime('now', '+{} seconds') WHERE id = ?1",
                        wait_secs
                    ),
                    params![job_id],
                );
            }
            Err(format!("Đạt giới hạn Groq Whisper, sẽ tự bóc tiếp sau {}s.", wait_secs))
        }
        Err(TranscribeErr::Other(msg)) => {
            if let Ok(db) = state.db.lock() {
                let _ = db.execute(
                    "UPDATE whisper_jobs SET status = 'failed', error = ?1 WHERE id = ?2",
                    params![msg, job_id],
                );
            }
            let _ = std::fs::remove_file(&chunk_path);
            Err(msg)
        }
    }
}

pub fn spawn_whisper_pipeline(
    state: SharedState,
    video_id: i64,
    user_id: String,
    youtube_id: String,
    lang: String,
) {
    tokio::spawn(async move {
        match prepare_whisper_chunks(&youtube_id).await {
            Ok(chunks) => {
                let first_id: i64 = {
                    let Ok(mut db) = state.db.lock() else { return };
                    let Ok(tx) = db.transaction() else { return };
                    let _ = tx.execute(
                        "DELETE FROM whisper_jobs WHERE video_id = ?1 AND chunk_idx = -1",
                        params![video_id],
                    );
                    let mut fid = 0_i64;
                    for (c_idx, offset_sec, path) in &chunks {
                        let st = if *c_idx == 0 { "processing" } else { "pending" };
                        let _ = tx.execute(
                            "INSERT INTO whisper_jobs (video_id, user_id, youtube_id, lang, chunk_idx, offset_sec, chunk_path, status)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                            params![video_id, user_id, youtube_id, lang, c_idx, offset_sec, path, st],
                        );
                        if *c_idx == 0 {
                            fid = tx.last_insert_rowid();
                        }
                    }
                    let _ = tx.commit();
                    fid
                };
                if first_id > 0 {
                    let _ = process_job(&state, first_id).await;
                }
            }
            Err(msg) => {
                if let Ok(db) = state.db.lock() {
                    let _ = db.execute(
                        "UPDATE whisper_jobs SET status = 'failed', error = ?1 WHERE video_id = ?2 AND chunk_idx = -1",
                        params![msg, video_id],
                    );
                }
            }
        }
    });
}

pub fn spawn_whisper_worker(state: SharedState) {
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(10)).await;
            let next_id: Option<i64> = {
                let Ok(db) = state.db.lock() else { continue };
                let id = db
                    .query_row(
                        "SELECT id FROM whisper_jobs j
                         WHERE j.status = 'pending'
                           AND (j.next_retry_at IS NULL OR j.next_retry_at <= datetime('now'))
                           AND NOT EXISTS (
                               SELECT 1 FROM whisper_jobs p
                               WHERE p.video_id = j.video_id AND p.status = 'processing'
                           )
                         ORDER BY j.video_id ASC, j.chunk_idx ASC LIMIT 1",
                        [],
                        |r| r.get(0),
                    )
                    .optional()
                    .ok()
                    .flatten();
                if let Some(jid) = id {
                    let _ = db.execute(
                        "UPDATE whisper_jobs SET status = 'processing' WHERE id = ?1",
                        params![jid],
                    );
                }
                id
            };
            if let Some(jid) = next_id {
                let _ = process_job(&state, jid).await;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{build_multipart_body, parse_whisper_segments};
    use serde_json::json;

    #[test]
    fn test_parse_whisper_segments_with_offset() {
        let v = json!({
            "segments": [
                { "start": 0.5, "end": 4.0, "text": " Hello world. " },
                { "start": 3.8, "end": 7.0, "text": "Second line." }
            ]
        });
        let segs = parse_whisper_segments(&v, 300.0);
        assert_eq!(segs.len(), 2);
        assert_eq!(segs[0].start_sec, 300.5);
        assert_eq!(segs[0].end_sec, 303.8);
        assert_eq!(segs[0].text, "Hello world.");
        assert_eq!(segs[1].start_sec, 303.8);
    }

    #[test]
    fn test_build_multipart_body_contains_model_and_bytes() {
        let body = build_multipart_body("B123", b"AUDIO", "c.m4a", "en");
        let s = String::from_utf8_lossy(&body);
        assert!(s.contains("whisper-large-v3"));
        assert!(s.contains("verbose_json"));
        assert!(s.contains("word"));
        assert!(s.contains("AUDIO"));
    }

    #[test]
    fn test_parse_whisper_words_splits_sentences_and_pauses() {
        let v = json!({
            "words": [
                { "word": "So", "start": 0.0, "end": 0.2 },
                { "word": "you", "start": 0.2, "end": 0.4 },
                { "word": "can", "start": 0.4, "end": 0.6 },
                { "word": "go", "start": 0.6, "end": 0.8 },
                { "word": "brain", "start": 0.8, "end": 1.0 },
                { "word": "dead,", "start": 1.0, "end": 1.2 },
                { "word": "right?", "start": 1.2, "end": 1.5 },
                { "word": "And", "start": 2.5, "end": 2.7 },
                { "word": "they", "start": 2.7, "end": 2.9 },
                { "word": "are", "start": 2.9, "end": 3.1 },
                { "word": "fine.", "start": 3.1, "end": 3.4 }
            ]
        });
        let segs = parse_whisper_segments(&v, 0.0);
        assert_eq!(segs.len(), 2);
        assert_eq!(segs[0].text, "So you can go brain dead, right?");
        assert_eq!(segs[1].text, "And they are fine.");
        assert_eq!(segs[1].start_sec, 2.5);
    }

    #[test]
    fn test_split_long_segment_fallback() {
        let v = json!({
            "segments": [
                {
                    "start": 0.0,
                    "end": 10.0,
                    "text": "So you can go brain dead, right? And you know this happens when people fall in some ice. They are revived in some fortunate cases."
                }
            ]
        });
        let segs = parse_whisper_segments(&v, 0.0);
        assert_eq!(segs.len(), 3);
        assert_eq!(segs[0].text, "So you can go brain dead, right?");
        assert_eq!(segs[1].text, "And you know this happens when people fall in some ice.");
        assert_eq!(segs[2].text, "They are revived in some fortunate cases.");
    }
}
