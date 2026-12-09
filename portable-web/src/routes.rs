use axum::{
    extract::{Path, Query, State},
    http::{header, StatusCode, Uri},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use chrono::Utc;
use rusqlite::{params, OptionalExtension};
use rust_embed::Embed;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::time::Duration;

use crate::db::SharedState;
use crate::srs::{calculate_next_srs, SrsState};
use crate::youtube::{
    extract_youtube_id, fetch_youtube_metadata, fetch_youtube_transcript, parse_subtitles,
};

#[derive(Embed)]
#[folder = "../client/dist"]
struct Assets;

type ApiErr = (StatusCode, Json<Value>);

fn err(status: StatusCode, msg: impl Into<String>) -> ApiErr {
    (status, Json(json!({ "error": msg.into() })))
}

pub fn router(state: SharedState) -> Router {
    Router::new()
        .route("/api/health", get(health))
        .route("/api/ping", post(ping))
        .route("/api/bye", post(bye))
        .route("/api/update/check", get(check_update))
        .route("/api/update/apply", post(apply_update))
        .route("/api/settings", get(get_settings).post(save_settings))
        .route("/api/videos", get(list_videos))
        .route("/api/videos/import", post(import_video))
        .route("/api/videos/{id}", get(get_video).delete(delete_video))
        .route("/api/lookup", get(lookup_word))
        .route("/api/lookup/translate", get(translate_sentence))
        .route("/api/vocab/review", get(review_vocab))
        .route("/api/vocab", get(list_vocab).post(save_vocab))
        .route("/api/vocab/{id}/review", post(submit_vocab_review))
        .route("/api/vocab/{id}", axum::routing::patch(patch_vocab).delete(delete_vocab))
        .route("/api/progress", post(save_progress))
        .fallback(serve_spa)
        .with_state(state)
}

async fn serve_spa(uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    if !path.is_empty() {
        if let Some(file) = Assets::get(path) {
            let mime = mime_guess::from_path(path).first_or_octet_stream();
            return ([(header::CONTENT_TYPE, mime.as_ref())], file.data).into_response();
        }
    }
    match Assets::get("index.html") {
        Some(index) => ([(header::CONTENT_TYPE, "text/html; charset=utf-8")], index.data).into_response(),
        None => (StatusCode::NOT_FOUND, "index.html not found").into_response(),
    }
}

async fn ping(State(state): State<SharedState>) -> StatusCode {
    let now = Utc::now().timestamp_millis();
    state.last_ping_ms.store(now, Ordering::Relaxed);
    state.bye_at_ms.store(0, Ordering::Relaxed);
    StatusCode::NO_CONTENT
}

async fn bye(State(state): State<SharedState>) -> StatusCode {
    let now = Utc::now().timestamp_millis();
    state.bye_at_ms.store(now, Ordering::Relaxed);
    StatusCode::NO_CONTENT
}

async fn health(State(state): State<SharedState>) -> Result<Json<Value>, ApiErr> {
    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    let _: i64 = db.query_row("SELECT 1", [], |r| r.get(0))
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(json!({ "ok": true, "db": "sqlite", "auth": false, "version": env!("CARGO_PKG_VERSION") })))
}

const GITHUB_REPO: &str = "bozzaf21/videoquiz";

fn parse_semver(raw: &str) -> Option<(u64, u64, u64)> {
    let clean = raw.trim().trim_start_matches(['v', 'V']);
    let mut parts = clean.split('.').map(|p| p.split('-').next().unwrap_or("").parse::<u64>().ok());
    let major = parts.next()??;
    let minor = parts.next().unwrap_or(Some(0))?;
    let patch = parts.next().unwrap_or(Some(0))?;
    Some((major, minor, patch))
}

struct ReleaseInfo {
    latest_version: String,
    download_url: String,
    release_url: String,
}

async fn fetch_latest_release(http: &reqwest::Client) -> Option<ReleaseInfo> {
    let url = format!("https://api.github.com/repos/{}/releases/latest", GITHUB_REPO);
    let res = http
        .get(url)
        .header("User-Agent", "EchoLine-Updater")
        .header("Accept", "application/vnd.github+json")
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .ok()?;
    if !res.status().is_success() {
        return None;
    }
    let val = res.json::<Value>().await.ok()?;
    let tag = val.get("tag_name").and_then(|v| v.as_str())?.trim().to_string();
    let release_url = val.get("html_url").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let download_url = val
        .get("assets")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter().find_map(|a| {
                let name = a.get("name").and_then(|n| n.as_str()).unwrap_or("");
                if name.eq_ignore_ascii_case("echoline.exe") {
                    a.get("browser_download_url").and_then(|u| u.as_str()).map(str::to_string)
                } else {
                    None
                }
            })
        })
        .unwrap_or_default();

    Some(ReleaseInfo {
        latest_version: tag.trim_start_matches(['v', 'V']).to_string(),
        download_url,
        release_url,
    })
}

async fn check_update(State(state): State<SharedState>) -> Json<Value> {
    let current = env!("CARGO_PKG_VERSION");
    let Some(rel) = fetch_latest_release(&state.http).await else {
        return Json(json!({ "currentVersion": current, "hasUpdate": false }));
    };
    let is_newer = match (parse_semver(&rel.latest_version), parse_semver(current)) {
        (Some(lat), Some(cur)) => lat > cur,
        _ => false,
    };
    Json(json!({
        "currentVersion": current,
        "latestVersion": rel.latest_version,
        "hasUpdate": is_newer && !rel.download_url.is_empty(),
        "downloadUrl": rel.download_url,
        "releaseUrl": rel.release_url,
    }))
}

async fn apply_update(State(state): State<SharedState>) -> Result<Json<Value>, ApiErr> {
    let current = env!("CARGO_PKG_VERSION");
    let rel = fetch_latest_release(&state.http)
        .await
        .ok_or_else(|| err(StatusCode::BAD_GATEWAY, "Không kiểm tra được bản cập nhật trên GitHub."))?;
    let is_newer = matches!((parse_semver(&rel.latest_version), parse_semver(current)), (Some(lat), Some(cur)) if lat > cur);
    if !is_newer || rel.download_url.is_empty() {
        return Err(err(StatusCode::BAD_REQUEST, "Không có bản cập nhật mới hợp lệ."));
    }

    let res = state
        .http
        .get(&rel.download_url)
        .header("User-Agent", "EchoLine-Updater")
        .timeout(Duration::from_secs(90))
        .send()
        .await
        .map_err(|e| err(StatusCode::BAD_GATEWAY, format!("Lỗi tải bản mới: {}", e)))?;

    if !res.status().is_success() {
        return Err(err(StatusCode::BAD_GATEWAY, format!("Không tải được file cập nhật (HTTP {}).", res.status())));
    }
    let bytes = res
        .bytes()
        .await
        .map_err(|e| err(StatusCode::BAD_GATEWAY, format!("Lỗi đọc file tải về: {}", e)))?;
    if !bytes.starts_with(b"MZ") {
        return Err(err(StatusCode::BAD_GATEWAY, "File tải về không phải định dạng .exe hợp lệ."));
    }

    let exe_path = std::env::current_exe()
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, format!("Không tìm thấy đường dẫn exe: {}", e)))?;
    let new_path = exe_path.with_extension("new.exe");
    let old_path = exe_path.with_extension("old.exe");

    std::fs::write(&new_path, &bytes)
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, format!("Không ghi được file tạm: {}", e)))?;
    if old_path.exists() {
        let _ = std::fs::remove_file(&old_path);
    }
    std::fs::rename(&exe_path, &old_path)
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, format!("Không đổi tên được file cũ: {}", e)))?;
    if let Err(e) = std::fs::rename(&new_path, &exe_path) {
        let _ = std::fs::rename(&old_path, &exe_path);
        return Err(err(StatusCode::INTERNAL_SERVER_ERROR, format!("Không thay thế được file mới: {}", e)));
    }

    std::process::Command::new(&exe_path)
        .env("ECHOLINE_NO_BROWSER", "1")
        .spawn()
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, format!("Đã cập nhật nhưng lỗi tự khởi động lại: {}", e)))?;

    tokio::spawn(async {
        tokio::time::sleep(Duration::from_millis(300)).await;
        std::process::exit(0);
    });

    Ok(Json(json!({ "updated": true, "version": rel.latest_version })))
}

async fn get_settings(State(state): State<SharedState>) -> Json<Value> {
    let key = state.gemini_api_key.lock().map(|k| !k.is_empty()).unwrap_or(false);
    Json(json!({ "hasGeminiKey": key }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SettingsBody {
    gemini_api_key: Option<String>,
}

async fn save_settings(
    State(state): State<SharedState>,
    Json(body): Json<SettingsBody>,
) -> Result<Json<Value>, ApiErr> {
    let clean = body.gemini_api_key.unwrap_or_default().trim().to_string();
    if !clean.is_empty() {
        let check_url = format!(
            "https://generativelanguage.googleapis.com/v1beta/models?key={}",
            urlencoding::encode(&clean)
        );
        let res = state
            .http
            .get(check_url)
            .timeout(Duration::from_secs(8))
            .send()
            .await
            .map_err(|e| err(StatusCode::BAD_REQUEST, format!("Không kết nối được tới Gemini API: {}", e)))?;

        if !res.status().is_success() {
            let status = res.status();
            let detail = res
                .json::<Value>()
                .await
                .ok()
                .and_then(|v| v.pointer("/error/message").and_then(|m| m.as_str()).map(str::to_string))
                .unwrap_or_else(|| format!("HTTP {}", status));
            return Err(err(
                StatusCode::BAD_REQUEST,
                format!("Gemini API Key không hợp lệ ({}). Hãy lấy key từ Google AI Studio (aistudio.google.com).", detail),
            ));
        }
    }

    if let Ok(mut guard) = state.gemini_api_key.lock() {
        *guard = clean.clone();
    }
    if let Some(parent) = state.settings_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::write(&state.settings_path, json!({ "geminiApiKey": clean }).to_string())
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(json!({ "hasGeminiKey": !clean.is_empty() })))
}

async fn list_videos(State(state): State<SharedState>) -> Result<Json<Value>, ApiErr> {
    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    let mut stmt = db
        .prepare(
            "SELECT v.id, v.youtube_id, v.title, v.channel, v.thumbnail_url, v.lang, v.created_at,
                (SELECT COUNT(*) FROM segments s WHERE s.video_id = v.id) AS segment_count,
                (SELECT COUNT(DISTINCT p.segment_idx) FROM practice_progress p WHERE p.video_id = v.id AND p.user_id = 'local' AND p.score >= 80) AS completed_count
             FROM videos v ORDER BY v.created_at DESC, v.id DESC",
        )
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let rows = stmt
        .query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "youtube_id": r.get::<_, String>(1)?,
                "title": r.get::<_, String>(2)?,
                "channel": r.get::<_, String>(3)?,
                "thumbnail_url": r.get::<_, String>(4)?,
                "lang": r.get::<_, String>(5)?,
                "created_at": r.get::<_, String>(6)?,
                "segment_count": r.get::<_, i64>(7)?,
                "completed_count": r.get::<_, i64>(8)?,
            }))
        })
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let videos: Vec<Value> = rows.filter_map(Result::ok).collect();
    Ok(Json(json!({ "videos": videos })))
}

async fn get_video(State(state): State<SharedState>, Path(id): Path<i64>) -> Result<Json<Value>, ApiErr> {
    if id <= 0 {
        return Err(err(StatusCode::BAD_REQUEST, "ID video không hợp lệ."));
    }
    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;

    let video = db
        .query_row(
            "SELECT id, youtube_id, title, channel, thumbnail_url, lang, created_at FROM videos WHERE id = ?1",
            params![id],
            |r| {
                Ok(json!({
                    "id": r.get::<_, i64>(0)?,
                    "youtube_id": r.get::<_, String>(1)?,
                    "title": r.get::<_, String>(2)?,
                    "channel": r.get::<_, String>(3)?,
                    "thumbnail_url": r.get::<_, String>(4)?,
                    "lang": r.get::<_, String>(5)?,
                    "created_at": r.get::<_, String>(6)?,
                }))
            },
        )
        .optional()
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or_else(|| err(StatusCode::NOT_FOUND, "Không tìm thấy video."))?;

    let mut seg_stmt = db
        .prepare("SELECT id, idx, start_sec, end_sec, text FROM segments WHERE video_id = ?1 ORDER BY idx ASC")
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let segments: Vec<Value> = seg_stmt
        .query_map(params![id], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "idx": r.get::<_, i64>(1)?,
                "start_sec": r.get::<_, f64>(2)?,
                "end_sec": r.get::<_, f64>(3)?,
                "text": r.get::<_, String>(4)?,
            }))
        })
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .filter_map(Result::ok)
        .collect();

    let mut prog_stmt = db
        .prepare("SELECT segment_idx, mode, score, updated_at FROM practice_progress WHERE video_id = ?1 AND user_id = 'local'")
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let progress: Vec<Value> = prog_stmt
        .query_map(params![id], |r| {
            Ok(json!({
                "segment_idx": r.get::<_, i64>(0)?,
                "mode": r.get::<_, String>(1)?,
                "score": r.get::<_, i64>(2)?,
                "updated_at": r.get::<_, String>(3)?,
            }))
        })
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .filter_map(Result::ok)
        .collect();

    Ok(Json(json!({ "video": video, "segments": segments, "progress": progress })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportBody {
    url: Option<String>,
    title: Option<String>,
    subtitle_text: Option<String>,
    lang: Option<String>,
}

async fn import_video(
    State(state): State<SharedState>,
    Json(body): Json<ImportBody>,
) -> Result<(StatusCode, Json<Value>), ApiErr> {
    let raw_url = body.url.unwrap_or_default();
    if raw_url.trim().is_empty() {
        return Err(err(StatusCode::BAD_REQUEST, "Vui lòng nhập link hoặc ID YouTube."));
    }
    let youtube_id = extract_youtube_id(&raw_url)
        .ok_or_else(|| err(StatusCode::BAD_REQUEST, "Link YouTube không hợp lệ."))?;
    let lang = body.lang.unwrap_or_else(|| "en".to_string());
    let sub_text = body.subtitle_text.unwrap_or_default();

    let existing_video: Option<(i64, Value)> = {
        let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        db.query_row(
            "SELECT id, youtube_id, title, channel, thumbnail_url, lang, created_at FROM videos WHERE youtube_id = ?1",
            params![youtube_id],
            |r| {
                let id: i64 = r.get(0)?;
                Ok((
                    id,
                    json!({
                        "id": id,
                        "youtube_id": r.get::<_, String>(1)?,
                        "title": r.get::<_, String>(2)?,
                        "channel": r.get::<_, String>(3)?,
                        "thumbnail_url": r.get::<_, String>(4)?,
                        "lang": r.get::<_, String>(5)?,
                        "created_at": r.get::<_, String>(6)?,
                    }),
                ))
            },
        )
        .optional()
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    };

    if let Some((_id, vid_json)) = &existing_video {
        if sub_text.trim().is_empty() {
            return Ok((StatusCode::OK, Json(json!({ "video": vid_json, "alreadyExists": true }))));
        }
    }

    let segments = if !sub_text.trim().is_empty() {
        let segs = parse_subtitles(&sub_text);
        if segs.is_empty() {
            return Err(err(StatusCode::BAD_REQUEST, "Không đọc được câu nào từ nội dung SRT/VTT."));
        }
        segs
    } else {
        match fetch_youtube_transcript(&state.http, &youtube_id, &lang).await {
            Ok(segs) => segs,
            Err(msg) => {
                return Err((
                    StatusCode::UNPROCESSABLE_ENTITY,
                    Json(json!({ "error": msg, "needsManualSubtitle": true })),
                ));
            }
        }
    };

    let meta = fetch_youtube_metadata(&state.http, &youtube_id).await;
    let final_title = body
        .title
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .unwrap_or(meta.title);

    let mut db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    let tx = db.transaction().map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let vid_id = if let Some((id, _)) = existing_video {
        tx.execute(
            "UPDATE videos SET title = ?1, channel = ?2, lang = ?3 WHERE id = ?4",
            params![final_title, meta.channel, lang, id],
        )
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        tx.execute("DELETE FROM segments WHERE video_id = ?1", params![id])
            .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        id
    } else {
        tx.execute(
            "INSERT INTO videos (youtube_id, title, channel, thumbnail_url, lang) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![youtube_id, final_title, meta.channel, meta.thumbnail_url, lang],
        )
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        tx.last_insert_rowid()
    };

    for (idx, seg) in segments.iter().enumerate() {
        tx.execute(
            "INSERT INTO segments (video_id, idx, start_sec, end_sec, text) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![vid_id, idx as i64, seg.start_sec, seg.end_sec, seg.text],
        )
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    }
    tx.commit().map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let video = db
        .query_row(
            "SELECT id, youtube_id, title, channel, thumbnail_url, lang, created_at FROM videos WHERE id = ?1",
            params![vid_id],
            |r| {
                Ok(json!({
                    "id": r.get::<_, i64>(0)?,
                    "youtube_id": r.get::<_, String>(1)?,
                    "title": r.get::<_, String>(2)?,
                    "channel": r.get::<_, String>(3)?,
                    "thumbnail_url": r.get::<_, String>(4)?,
                    "lang": r.get::<_, String>(5)?,
                    "created_at": r.get::<_, String>(6)?,
                }))
            },
        )
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok((
        StatusCode::CREATED,
        Json(json!({ "video": video, "segmentCount": segments.len() })),
    ))
}

async fn delete_video(State(state): State<SharedState>, Path(id): Path<i64>) -> Result<Json<Value>, ApiErr> {
    if id <= 0 {
        return Err(err(StatusCode::BAD_REQUEST, "ID video không hợp lệ."));
    }
    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    let changes = db
        .execute("DELETE FROM videos WHERE id = ?1", params![id])
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    if changes == 0 {
        return Err(err(StatusCode::NOT_FOUND, "Không tìm thấy video."));
    }
    Ok(Json(json!({ "deleted": true })))
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct DefinitionItem {
    part_of_speech: String,
    definition: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    example: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct LookupResult {
    word: String,
    phonetic: String,
    audio_url: String,
    part_of_speech: String,
    definitions: Vec<DefinitionItem>,
    vi_meaning: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    sentence_translation: Option<String>,
}

async fn fetch_dict(http: &reqwest::Client, word: &str) -> (String, String, String, Vec<DefinitionItem>) {
    let url = format!("https://api.dictionaryapi.dev/api/v2/entries/en/{}", urlencoding::encode(word));
    let Ok(res) = http.get(url).timeout(Duration::from_secs(5)).send().await else {
        return (String::new(), String::new(), String::new(), vec![]);
    };
    if !res.status().is_success() {
        return (String::new(), String::new(), String::new(), vec![]);
    }
    let Ok(entries) = res.json::<Vec<Value>>().await else {
        return (String::new(), String::new(), String::new(), vec![]);
    };
    let Some(first) = entries.first() else {
        return (String::new(), String::new(), String::new(), vec![]);
    };
    let phonetic = first
        .get("phonetic")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            first
                .get("phonetics")
                .and_then(|v| v.as_array())
                .and_then(|arr| arr.iter().find_map(|p| p.get("text").and_then(|t| t.as_str()).filter(|s| !s.is_empty())))
        })
        .unwrap_or("")
        .to_string();

    let audio_url = first
        .get("phonetics")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.iter().find_map(|p| p.get("audio").and_then(|a| a.as_str()).filter(|s| !s.is_empty())))
        .unwrap_or("")
        .to_string();

    let mut part_of_speech = String::new();
    let mut definitions = Vec::new();
    if let Some(meanings) = first.get("meanings").and_then(|v| v.as_array()) {
        for m in meanings {
            let pos = m.get("partOfSpeech").and_then(|v| v.as_str()).unwrap_or("");
            if part_of_speech.is_empty() && !pos.is_empty() {
                part_of_speech = pos.to_string();
            }
            if let Some(defs) = m.get("definitions").and_then(|v| v.as_array()) {
                for d in defs.iter().take(2) {
                    if let Some(def_str) = d.get("definition").and_then(|v| v.as_str()) {
                        definitions.push(DefinitionItem {
                            part_of_speech: pos.to_string(),
                            definition: def_str.to_string(),
                            example: d.get("example").and_then(|v| v.as_str()).map(|s| s.to_string()),
                        });
                    }
                }
            }
            if definitions.len() >= 3 {
                break;
            }
        }
    }
    (phonetic, audio_url, part_of_speech, definitions)
}

async fn translate_google(http: &reqwest::Client, text: &str) -> String {
    let ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    let url = format!(
        "https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=vi&dt=t&q={}",
        urlencoding::encode(text)
    );
    if let Ok(res) = http.get(url).header("User-Agent", ua).timeout(Duration::from_secs(3)).send().await {
        if res.status().is_success() {
            if let Ok(val) = res.json::<Value>().await {
                let translated = val
                    .get(0)
                    .and_then(|v| v.as_array())
                    .map(|chunks| {
                        chunks
                            .iter()
                            .filter_map(|c| c.get(0).and_then(|s| s.as_str()))
                            .collect::<Vec<_>>()
                            .join("")
                    })
                    .unwrap_or_default()
                    .trim()
                    .to_string();
                if !translated.is_empty() && translated.to_lowercase() != text.to_lowercase() {
                    return translated;
                }
            }
        }
    }

    // Fallback to MyMemory free translation API if Google Translate blocks or times out
    let mm_url = format!(
        "https://api.mymemory.translated.net/get?q={}&langpair=en|vi",
        urlencoding::encode(text)
    );
    if let Ok(res) = http.get(mm_url).header("User-Agent", ua).timeout(Duration::from_secs(4)).send().await {
        if res.status().is_success() {
            if let Ok(val) = res.json::<Value>().await {
                if let Some(t) = val.pointer("/responseData/translatedText").and_then(|v| v.as_str()) {
                    let clean = t.trim().to_string();
                    if !clean.is_empty() && clean.to_lowercase() != text.to_lowercase() {
                        return clean;
                    }
                }
            }
        }
    }

    String::new()
}

async fn lookup_gemini(http: &reqwest::Client, api_key: &str, word: &str, sentence: &str) -> Option<Value> {
    if api_key.is_empty() {
        return None;
    }
    let prompt = if !sentence.is_empty() {
        format!(
            "You are an English-Vietnamese dictionary for language learners.\nTarget word: \"{}\"\nContext sentence: \"{}\"\n\nReturn JSON only:\n- \"phonetic\": IPA transcription of \"{}\"\n- \"partOfSpeech\": part of speech in this context\n- \"viMeaning\": concise, natural Vietnamese meaning of \"{}\" in this exact context\n- \"definitionEn\": one clear, modern English definition matching this context\n- \"sentenceTranslation\": natural Vietnamese translation of the full context sentence",
            word, sentence, word, word
        )
    } else {
        format!(
            "You are an English-Vietnamese dictionary.\nTarget word: \"{}\"\nReturn JSON only with fields: \"phonetic\", \"partOfSpeech\", \"viMeaning\", \"definitionEn\".",
            word
        )
    };

    for model in [
        "gemini-2.5-flash",
        "gemini-2.0-flash",
        "gemini-3.1-flash-lite-preview",
        "gemini-flash-latest",
    ] {
        let url = format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent?key={}",
            model,
            urlencoding::encode(api_key)
        );
        let body = json!({
            "contents": [{ "parts": [{ "text": prompt }] }],
            "generationConfig": { "responseMimeType": "application/json", "temperature": 0.2 }
        });
        if let Ok(res) = http.post(url).json(&body).timeout(Duration::from_secs(15)).send().await {
            if !res.status().is_success() {
                continue;
            }
            if let Ok(data) = res.json::<Value>().await {
                if let Some(raw_text) = data.pointer("/candidates/0/content/parts/0/text").and_then(|v| v.as_str()) {
                    let trimmed = raw_text
                        .trim()
                        .trim_start_matches("```json")
                        .trim_start_matches("```")
                        .trim_end_matches("```")
                        .trim();
                    if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
                        return Some(parsed);
                    }
                }
            }
        }
    }
    None
}

async fn translate_sentence(
    State(state): State<SharedState>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiErr> {
    let text = q.get("text").map(|s| s.trim()).unwrap_or("");
    if text.is_empty() {
        return Err(err(StatusCode::BAD_REQUEST, "Thiếu câu cần dịch."));
    }
    let cache_key = format!("tr:vi:{}", text);
    if let Ok(db) = state.db.lock() {
        if let Ok(Some(cached)) = db
            .query_row("SELECT payload FROM lookup_cache WHERE word = ?1", params![cache_key], |r| r.get::<_, String>(0))
            .optional()
        {
            return Ok(Json(json!({ "translation": cached })));
        }
    }
    let translation = translate_google(&state.http, text).await;
    if !translation.is_empty() {
        if let Ok(db) = state.db.lock() {
            let _ = db.execute(
                "INSERT INTO lookup_cache (word, payload) VALUES (?1, ?2) ON CONFLICT(word) DO UPDATE SET payload = excluded.payload",
                params![cache_key, translation],
            );
        }
    }
    Ok(Json(json!({ "translation": translation })))
}

async fn lookup_word(
    State(state): State<SharedState>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiErr> {
    let raw_word = q.get("word").map(String::as_str).unwrap_or("");
    let sentence = q.get("sentence").map(|s| s.trim()).unwrap_or("");
    let word = raw_word
        .trim()
        .to_lowercase()
        .trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '\'' && c != '-')
        .to_string();

    if word.is_empty() {
        return Err(err(StatusCode::BAD_REQUEST, "Thiếu từ cần tra."));
    }

    let api_key = state.gemini_api_key.lock().map(|k| k.clone()).unwrap_or_default();
    let has_gemini = !api_key.is_empty();
    let cache_key = if has_gemini {
        format!("gemini:v1:{}::{}", word, sentence)
    } else {
        word.clone()
    };

    let cached: Option<String> = {
        let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        db.query_row("SELECT payload FROM lookup_cache WHERE word = ?1", params![cache_key], |r| r.get(0))
            .optional()
            .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    };

    if let Some(payload) = cached {
        if let Ok(mut parsed) = serde_json::from_str::<LookupResult>(&payload) {
            if !sentence.is_empty() && parsed.sentence_translation.as_deref().unwrap_or("").is_empty() {
                let tr = translate_google(&state.http, sentence).await;
                if !tr.is_empty() {
                    parsed.sentence_translation = Some(tr);
                }
            }
            return Ok(Json(serde_json::to_value(parsed).unwrap()));
        }
    }

    let (dict, gem) = tokio::join!(
        fetch_dict(&state.http, &word),
        lookup_gemini(&state.http, &api_key, &word, sentence)
    );

    if let Some(g) = gem {
        let mut definitions = Vec::new();
        let g_pos = g.get("partOfSpeech").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if let Some(def_en) = g.get("definitionEn").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
            definitions.push(DefinitionItem {
                part_of_speech: if !g_pos.is_empty() { g_pos.clone() } else { dict.2.clone() },
                definition: def_en.to_string(),
                example: None,
            });
        }
        for d in dict.3 {
            if definitions.len() >= 3 {
                break;
            }
            definitions.push(d);
        }
        let result = LookupResult {
            word: word.clone(),
            phonetic: g.get("phonetic").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(str::to_string).unwrap_or(dict.0),
            audio_url: dict.1,
            part_of_speech: if !g_pos.is_empty() { g_pos } else { dict.2 },
            definitions,
            vi_meaning: g.get("viMeaning").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            sentence_translation: g.get("sentenceTranslation").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(str::to_string),
        };
        if let Ok(db) = state.db.lock() {
            let _ = db.execute(
                "INSERT INTO lookup_cache (word, payload) VALUES (?1, ?2) ON CONFLICT(word) DO UPDATE SET payload = excluded.payload",
                params![cache_key, serde_json::to_string(&result).unwrap()],
            );
        }
        return Ok(Json(serde_json::to_value(result).unwrap()));
    }

    let vi_meaning = translate_google(&state.http, &word).await;
    let mut result = LookupResult {
        word: word.clone(),
        phonetic: dict.0,
        audio_url: dict.1,
        part_of_speech: dict.2,
        definitions: dict.3,
        vi_meaning: vi_meaning.clone(),
        sentence_translation: None,
    };

    if !result.definitions.is_empty() || !vi_meaning.is_empty() {
        if let Ok(db) = state.db.lock() {
            let _ = db.execute(
                "INSERT INTO lookup_cache (word, payload) VALUES (?1, ?2) ON CONFLICT(word) DO UPDATE SET payload = excluded.payload",
                params![word, serde_json::to_string(&result).unwrap()],
            );
        }
    }

    if !sentence.is_empty() {
        let tr = translate_google(&state.http, sentence).await;
        if !tr.is_empty() {
            result.sentence_translation = Some(tr);
        }
    }
    Ok(Json(serde_json::to_value(result).unwrap()))
}

fn row_to_vocab(r: &rusqlite::Row) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": r.get::<_, i64>(0)?,
        "user_id": r.get::<_, String>(1)?,
        "word": r.get::<_, String>(2)?,
        "phonetic": r.get::<_, String>(3)?,
        "part_of_speech": r.get::<_, String>(4)?,
        "meaning": r.get::<_, String>(5)?,
        "vi_meaning": r.get::<_, String>(6)?,
        "audio_url": r.get::<_, String>(7)?,
        "example_sentence": r.get::<_, String>(8)?,
        "video_id": r.get::<_, Option<i64>>(9)?,
        "timestamp_start": r.get::<_, Option<f64>>(10)?,
        "timestamp_end": r.get::<_, Option<f64>>(11)?,
        "status": r.get::<_, String>(12)?,
        "box": r.get::<_, i64>(13)?,
        "interval_days": r.get::<_, f64>(14)?,
        "ease_factor": r.get::<_, f64>(15)?,
        "last_reviewed": r.get::<_, Option<String>>(16)?,
        "next_review": r.get::<_, Option<String>>(17)?,
        "repetition_count": r.get::<_, i64>(18)?,
        "created_at": r.get::<_, String>(19)?,
        "video_title": r.get::<_, Option<String>>(20)?,
        "youtube_id": r.get::<_, Option<String>>(21)?,
    }))
}

const VOCAB_SELECT: &str = "SELECT v.id, v.user_id, v.word, v.phonetic, v.part_of_speech, v.meaning, v.vi_meaning, v.audio_url, v.example_sentence, v.video_id, v.timestamp_start, v.timestamp_end, v.status, v.box, v.interval_days, v.ease_factor, v.last_reviewed, v.next_review, v.repetition_count, v.created_at, vid.title AS video_title, vid.youtube_id AS youtube_id FROM vocab_items v LEFT JOIN videos vid ON vid.id = v.video_id";

async fn review_vocab(State(state): State<SharedState>) -> Result<Json<Value>, ApiErr> {
    let now_iso = Utc::now().to_rfc3339();
    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;

    let mut due_stmt = db
        .prepare(&format!(
            "{} WHERE v.user_id = 'local' AND v.next_review IS NOT NULL AND v.next_review <= ?1 AND v.status != 'mastered' ORDER BY v.next_review ASC LIMIT 20",
            VOCAB_SELECT
        ))
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let due_items: Vec<Value> = due_stmt
        .query_map(params![now_iso], row_to_vocab)
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .filter_map(Result::ok)
        .collect();

    let remaining = 15_usize.saturating_sub(due_items.len());
    let new_limit = if due_items.len() < 15 { remaining.max(5).min(10) } else { 0 };

    let mut new_items = Vec::new();
    if new_limit > 0 {
        let mut new_stmt = db
            .prepare(&format!(
                "{} WHERE v.user_id = 'local' AND v.status = 'new' AND v.next_review IS NULL ORDER BY v.created_at DESC, v.id DESC LIMIT ?1",
                VOCAB_SELECT
            ))
            .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        new_items = new_stmt
            .query_map(params![new_limit as i64], row_to_vocab)
            .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
            .filter_map(Result::ok)
            .collect();
    }

    let (due_count, new_count): (i64, i64) = db
        .query_row(
            "SELECT
               COALESCE(SUM(CASE WHEN next_review IS NOT NULL AND next_review <= ?1 AND status != 'mastered' THEN 1 ELSE 0 END), 0),
               COALESCE(SUM(CASE WHEN status = 'new' AND next_review IS NULL THEN 1 ELSE 0 END), 0)
             FROM vocab_items WHERE user_id = 'local'",
            params![now_iso],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap_or((0, 0));

    let mut combined = Vec::new();
    for mut item in due_items.into_iter().chain(new_items.into_iter()) {
        if let Some(vid) = item.get("video_id").and_then(|v| v.as_i64()) {
            let sentence = item.get("example_sentence").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
            let word = item.get("word").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
            let mut seg: Option<(f64, f64)> = if !sentence.is_empty() {
                db.query_row(
                    "SELECT start_sec, end_sec FROM segments WHERE video_id = ?1 AND LOWER(text) = LOWER(?2) LIMIT 1",
                    params![vid, sentence],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .ok()
                .flatten()
            } else {
                None
            };
            if seg.is_none() && item.get("timestamp_start").map(|v| v.is_null()).unwrap_or(true) && !word.is_empty() {
                seg = db
                    .query_row(
                        "SELECT start_sec, end_sec FROM segments WHERE video_id = ?1 AND LOWER(text) LIKE ?2 LIMIT 1",
                        params![vid, format!("%{}%", word)],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()
                    .ok()
                    .flatten();
            }
            if let Some((s, e)) = seg {
                if let Some(obj) = item.as_object_mut() {
                    obj.insert("timestamp_start".into(), json!(s));
                    obj.insert("timestamp_end".into(), json!(e));
                }
            }
        }
        combined.push(item);
    }

    Ok(Json(json!({
        "dueCount": due_count,
        "newCount": new_count,
        "readyCount": due_count + new_count,
        "items": combined
    })))
}

async fn list_vocab(
    State(state): State<SharedState>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiErr> {
    let status = q.get("status").map(String::as_str).unwrap_or("");
    let search = q.get("q").map(|s| s.trim().to_lowercase()).unwrap_or_default();
    let valid_status = matches!(status, "new" | "learning" | "mastered");

    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    let mut sql = format!("{} WHERE v.user_id = 'local'", VOCAB_SELECT);
    let mut args: Vec<String> = Vec::new();
    if valid_status {
        args.push(status.to_string());
        sql.push_str(&format!(" AND v.status = ?{}", args.len()));
    }
    if !search.is_empty() {
        args.push(format!("%{}%", search));
        let idx = args.len();
        sql.push_str(&format!(
            " AND (LOWER(v.word) LIKE ?{idx} OR LOWER(v.meaning) LIKE ?{idx} OR LOWER(v.vi_meaning) LIKE ?{idx})"
        ));
    }
    sql.push_str(" ORDER BY v.created_at DESC, v.id DESC");

    let mut stmt = db.prepare(&sql).map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let params_ref: Vec<&dyn rusqlite::ToSql> = args.iter().map(|s| s as &dyn rusqlite::ToSql).collect();
    let items: Vec<Value> = stmt
        .query_map(params_ref.as_slice(), row_to_vocab)
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .filter_map(Result::ok)
        .collect();
    Ok(Json(json!({ "items": items })))
}

#[derive(Deserialize)]
struct SaveVocabBody {
    word: Option<String>,
    phonetic: Option<String>,
    part_of_speech: Option<String>,
    meaning: Option<String>,
    vi_meaning: Option<String>,
    audio_url: Option<String>,
    example_sentence: Option<String>,
    video_id: Option<i64>,
    timestamp_start: Option<f64>,
    timestamp_end: Option<f64>,
}

async fn save_vocab(
    State(state): State<SharedState>,
    Json(body): Json<SaveVocabBody>,
) -> Result<(StatusCode, Json<Value>), ApiErr> {
    let word = body.word.unwrap_or_default().trim().to_lowercase();
    if word.is_empty() {
        return Err(err(StatusCode::BAD_REQUEST, "Thiếu từ vựng."));
    }
    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    db.execute(
        "INSERT INTO vocab_items (user_id, word, phonetic, part_of_speech, meaning, vi_meaning, audio_url, example_sentence, video_id, timestamp_start, timestamp_end)
         VALUES ('local', ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
         ON CONFLICT(user_id, word) DO UPDATE SET
           phonetic = CASE WHEN excluded.phonetic != '' THEN excluded.phonetic ELSE vocab_items.phonetic END,
           part_of_speech = CASE WHEN excluded.part_of_speech != '' THEN excluded.part_of_speech ELSE vocab_items.part_of_speech END,
           meaning = CASE WHEN excluded.meaning != '' THEN excluded.meaning ELSE vocab_items.meaning END,
           vi_meaning = CASE WHEN excluded.vi_meaning != '' THEN excluded.vi_meaning ELSE vocab_items.vi_meaning END,
           audio_url = CASE WHEN excluded.audio_url != '' THEN excluded.audio_url ELSE vocab_items.audio_url END,
           example_sentence = CASE WHEN excluded.example_sentence != '' THEN excluded.example_sentence ELSE vocab_items.example_sentence END,
           video_id = COALESCE(excluded.video_id, vocab_items.video_id),
           timestamp_start = COALESCE(excluded.timestamp_start, vocab_items.timestamp_start),
           timestamp_end = COALESCE(excluded.timestamp_end, vocab_items.timestamp_end)",
        params![
            word,
            body.phonetic.unwrap_or_default(),
            body.part_of_speech.unwrap_or_default(),
            body.meaning.unwrap_or_default(),
            body.vi_meaning.unwrap_or_default(),
            body.audio_url.unwrap_or_default(),
            body.example_sentence.unwrap_or_default(),
            body.video_id,
            body.timestamp_start,
            body.timestamp_end
        ],
    )
    .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let item = db
        .query_row(
            &format!("{} WHERE v.user_id = 'local' AND v.word = ?1", VOCAB_SELECT),
            params![word],
            row_to_vocab,
        )
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok((StatusCode::CREATED, Json(json!({ "item": item }))))
}

#[derive(Deserialize)]
struct ReviewBody {
    rating: Option<String>,
}

async fn submit_vocab_review(
    State(state): State<SharedState>,
    Path(id): Path<i64>,
    Json(body): Json<ReviewBody>,
) -> Result<Json<Value>, ApiErr> {
    if id <= 0 {
        return Err(err(StatusCode::BAD_REQUEST, "ID không hợp lệ."));
    }
    let rating = body.rating.unwrap_or_default();
    if !matches!(rating.as_str(), "again" | "hard" | "good") {
        return Err(err(StatusCode::BAD_REQUEST, "Đánh giá phải là again, hard hoặc good."));
    }

    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    let current = db
        .query_row(
            "SELECT status, box, interval_days, ease_factor, repetition_count FROM vocab_items WHERE id = ?1 AND user_id = 'local'",
            params![id],
            |r| {
                Ok(SrsState {
                    status: r.get(0)?,
                    box_num: r.get(1)?,
                    interval_days: r.get(2)?,
                    ease_factor: r.get(3)?,
                    repetition_count: r.get(4)?,
                })
            },
        )
        .optional()
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or_else(|| err(StatusCode::NOT_FOUND, "Không tìm thấy từ vựng."))?;

    let updated = calculate_next_srs(&current, &rating);
    db.execute(
        "UPDATE vocab_items SET status = ?1, box = ?2, interval_days = ?3, ease_factor = ?4, repetition_count = ?5, last_reviewed = ?6, next_review = ?7 WHERE id = ?8 AND user_id = 'local'",
        params![
            updated.status,
            updated.box_num,
            updated.interval_days,
            updated.ease_factor,
            updated.repetition_count,
            updated.last_reviewed,
            updated.next_review,
            id
        ],
    )
    .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let item = db
        .query_row(&format!("{} WHERE v.id = ?1 AND v.user_id = 'local'", VOCAB_SELECT), params![id], row_to_vocab)
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(json!({ "item": item })))
}

#[derive(Deserialize)]
struct PatchVocabBody {
    status: Option<String>,
}

async fn patch_vocab(
    State(state): State<SharedState>,
    Path(id): Path<i64>,
    Json(body): Json<PatchVocabBody>,
) -> Result<Json<Value>, ApiErr> {
    if id <= 0 {
        return Err(err(StatusCode::BAD_REQUEST, "ID không hợp lệ."));
    }
    let status = body.status.unwrap_or_default();
    if !matches!(status.as_str(), "new" | "learning" | "mastered") {
        return Err(err(StatusCode::BAD_REQUEST, "Trạng thái phải là new, learning hoặc mastered."));
    }

    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    let changes = match status.as_str() {
        "new" => db.execute(
            "UPDATE vocab_items SET status = 'new', box = 1, interval_days = 0, next_review = NULL WHERE id = ?1 AND user_id = 'local'",
            params![id],
        ),
        "learning" => db.execute(
            "UPDATE vocab_items SET status = 'learning', next_review = COALESCE(next_review, ?1) WHERE id = ?2 AND user_id = 'local'",
            params![Utc::now().to_rfc3339(), id],
        ),
        _ => db.execute(
            "UPDATE vocab_items SET status = 'mastered' WHERE id = ?1 AND user_id = 'local'",
            params![id],
        ),
    }
    .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    if changes == 0 {
        return Err(err(StatusCode::NOT_FOUND, "Không tìm thấy từ vựng."));
    }
    let item = db
        .query_row(&format!("{} WHERE v.id = ?1 AND v.user_id = 'local'", VOCAB_SELECT), params![id], row_to_vocab)
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(json!({ "item": item })))
}

async fn delete_vocab(State(state): State<SharedState>, Path(id): Path<i64>) -> Result<Json<Value>, ApiErr> {
    if id <= 0 {
        return Err(err(StatusCode::BAD_REQUEST, "ID không hợp lệ."));
    }
    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    let changes = db
        .execute("DELETE FROM vocab_items WHERE id = ?1 AND user_id = 'local'", params![id])
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    if changes == 0 {
        return Err(err(StatusCode::NOT_FOUND, "Không tìm thấy từ vựng."));
    }
    Ok(Json(json!({ "deleted": true })))
}

#[derive(Deserialize)]
struct ProgressBody {
    video_id: Option<i64>,
    segment_idx: Option<i64>,
    mode: Option<String>,
    score: Option<f64>,
}

async fn save_progress(
    State(state): State<SharedState>,
    Json(body): Json<ProgressBody>,
) -> Result<Json<Value>, ApiErr> {
    let (Some(video_id), Some(segment_idx), Some(mode), Some(score)) =
        (body.video_id, body.segment_idx, body.mode, body.score)
    else {
        return Err(err(StatusCode::BAD_REQUEST, "Dữ liệu tiến độ không hợp lệ."));
    };
    if (mode != "dictation" && mode != "shadowing") || !(0.0..=100.0).contains(&score) {
        return Err(err(StatusCode::BAD_REQUEST, "Dữ liệu tiến độ không hợp lệ."));
    }
    let clamped = score.round() as i64;
    let now_iso = Utc::now().to_rfc3339();
    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    db.execute(
        "INSERT INTO practice_progress (user_id, video_id, segment_idx, mode, score, updated_at)
         VALUES ('local', ?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(user_id, video_id, segment_idx, mode) DO UPDATE SET
           score = CASE WHEN practice_progress.score > excluded.score THEN practice_progress.score ELSE excluded.score END,
           updated_at = excluded.updated_at",
        params![video_id, segment_idx, mode, clamped, now_iso],
    )
    .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(json!({ "saved": true, "score": clamped })))
}


#[cfg(test)]
mod tests {
    use super::parse_semver;

    #[test]
    fn test_parse_semver() {
        assert_eq!(parse_semver("v1.2.3"), Some((1, 2, 3)));
        assert_eq!(parse_semver("1.0.1"), Some((1, 0, 1)));
        assert!(parse_semver("v1.0.1") > parse_semver("1.0.0"));
        assert!(parse_semver("1.0.0") == parse_semver("v1.0.0"));
    }
}
