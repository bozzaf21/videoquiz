use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode, Uri},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use chrono::Utc;
use rusqlite::{params, OptionalExtension};
use rust_embed::Embed;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

mod placement;

use crate::db::{seed_user_sample_videos, SharedState};
use crate::srs::{calculate_next_srs, SrsState};
use crate::youtube::{
    extract_youtube_id, fetch_youtube_metadata, fetch_youtube_transcript_with_mode, parse_subtitles,
};

#[derive(Embed)]
#[folder = "../client/dist"]
struct Assets;

type ApiErr = (StatusCode, Json<Value>);

fn err(status: StatusCode, msg: impl Into<String>) -> ApiErr {
    let message = msg.into();
    if status == StatusCode::INTERNAL_SERVER_ERROR {
        eprintln!("[500] {}", message);
        return (
            status,
            Json(json!({ "error": "Lỗi máy chủ nội bộ. Vui lòng thử lại sau." })),
        );
    }
    (status, Json(json!({ "error": message })))
}

fn is_server_mode() -> bool {
    std::env::var("ECHOLINE_NO_SHUTDOWN").as_deref() == Ok("1")
}

fn is_https(headers: &HeaderMap) -> bool {
    headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .map(|v| v.split(',').next().unwrap_or("").trim().eq_ignore_ascii_case("https"))
        .unwrap_or(false)
        || is_server_mode()
}

fn client_ip(headers: &HeaderMap) -> String {
    if let Some(xff) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
        if let Some(first) = xff.split(',').next().map(str::trim).filter(|s| !s.is_empty()) {
            return first.to_string();
        }
    }
    "direct".to_string()
}

static RATE_BUCKETS: LazyLock<Mutex<HashMap<String, Vec<i64>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn check_rate_limit(bucket: &str, key: &str, max_hits: usize, window_secs: i64) -> Result<(), ApiErr> {
    let now = Utc::now().timestamp();
    let full_key = format!("{}:{}", bucket, key);
    let mut map = RATE_BUCKETS
        .lock()
        .map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "Rate limiter lock"))?;
    let hits = map.entry(full_key).or_default();
    hits.retain(|&ts| now - ts < window_secs);
    if hits.len() >= max_hits {
        return Err(err(
            StatusCode::TOO_MANY_REQUESTS,
            "Bạn thao tác quá nhanh. Vui lòng thử lại sau ít phút.",
        ));
    }
    hits.push(now);
    Ok(())
}

async fn security_headers(req: axum::extract::Request, next: Next) -> Response {
    let https = is_https(req.headers());
    let mut res = next.run(req).await;
    let headers = res.headers_mut();
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("strict-origin-when-cross-origin"),
    );
    headers.insert(
        header::HeaderName::from_static("permissions-policy"),
        HeaderValue::from_static("camera=(), microphone=(self), geolocation=()"),
    );
    if https {
        headers.insert(
            header::STRICT_TRANSPORT_SECURITY,
            HeaderValue::from_static("max-age=31536000; includeSubDomains"),
        );
    }
    res
}

pub fn router(state: SharedState) -> Router {
    Router::new()
        .route("/api/health", get(health))
        .route("/api/ping", post(ping))
        .route("/api/bye", post(bye))
        .route("/api/update/check", get(check_update))
        .route("/api/update/apply", post(apply_update))
        .route("/api/auth/me", get(auth_me))
        .route("/api/auth/register", post(auth_register))
        .route("/api/auth/login", post(auth_login))
        .route("/api/auth/logout", post(auth_logout))
        .route("/api/settings", get(get_settings).post(save_settings))
        .route("/api/videos", get(list_videos))
        .route("/api/videos/transcript", get(get_video_transcript))
        .route("/api/videos/import", post(import_video))
        .route("/api/videos/{id}", get(get_video).delete(delete_video))
        .route("/api/lookup", get(lookup_word))
        .route("/api/lookup/translate", get(translate_sentence))
        .route("/api/lookup/deep", post(deep_lookup))
        .route("/api/lookup/deep/recent", get(deep_lookup_recent))
        .route("/api/lookup/context-explain", post(context_explain))
        .route("/api/vocab/review", get(review_vocab))
        .route("/api/vocab/from-bank", post(add_vocab_from_bank))
        .route("/api/vocab", get(list_vocab).post(save_vocab))
        .route("/api/vocab/{id}/review", post(submit_vocab_review))
        .route("/api/vocab/{id}", axum::routing::patch(patch_vocab).delete(delete_vocab))
        .route("/api/word-bank", get(list_word_bank))
        .route("/api/word-bank/stats", get(word_bank_stats))
        .route("/api/word-bank/daily-limit", post(set_word_bank_daily_limit))
        .route("/api/word-bank/{word}", get(get_word_bank_detail))
        .route("/api/daily-quests", get(get_daily_quests))
        .route("/api/reading", get(list_readings).post(create_reading))
        .route("/api/reading/generate", post(generate_reading))
        .route("/api/reading/{id}/audio", get(get_reading_audio))
        .route("/api/reading/{id}", axum::routing::delete(delete_reading))
        .route("/api/progress", post(save_progress))
        .merge(placement::router())
        .fallback(serve_spa)
        .layer(middleware::from_fn(security_headers))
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
    if is_server_mode() {
        return StatusCode::FORBIDDEN;
    }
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
                let expected = if cfg!(target_os = "windows") {
                    "echoline.exe"
                } else {
                    "echoline-linux-armv7"
                };
                if name.eq_ignore_ascii_case(expected) {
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
        "hasUpdate": cfg!(target_os = "windows") && is_newer && !rel.download_url.is_empty(),
        "downloadUrl": rel.download_url,
        "releaseUrl": rel.release_url,
    }))
}

async fn apply_update(State(state): State<SharedState>) -> Result<Json<Value>, ApiErr> {
    if is_server_mode() {
        return Err(err(StatusCode::FORBIDDEN, "Tính năng tự cập nhật bị tắt ở chế độ server."));
    }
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

struct AuthUser {
    id: String,
    username: String,
    api_key: String,
}

fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{:02x}", b)).collect()
}

fn random_hex(bytes_len: usize) -> Result<String, ApiErr> {
    let mut buf = vec![0u8; bytes_len];
    getrandom::getrandom(&mut buf).map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(to_hex(&buf))
}

fn hash_password(password: &str, salt_hex: &str) -> String {
    let mut digest = Sha256::new();
    digest.update(salt_hex.as_bytes());
    digest.update(b":");
    digest.update(password.as_bytes());
    let mut cur = digest.finalize();
    for _ in 0..10_000 {
        let mut d = Sha256::new();
        d.update(salt_hex.as_bytes());
        d.update(cur);
        cur = d.finalize();
    }
    format!("{}${}", salt_hex, to_hex(&cur))
}

fn verify_password(password: &str, stored: &str) -> bool {
    let Some((salt, _)) = stored.split_once('$') else {
        return false;
    };
    let expected = hash_password(password, salt);
    if expected.len() != stored.len() {
        return false;
    }
    expected
        .bytes()
        .zip(stored.bytes())
        .fold(0u8, |acc, (a, b)| acc | (a ^ b))
        == 0
}

fn extract_session_token(headers: &HeaderMap) -> Option<String> {
    if let Some(auth) = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) {
        if let Some(tok) = auth.strip_prefix("Bearer ").map(str::trim).filter(|s| !s.is_empty()) {
            return Some(tok.to_string());
        }
    }
    let cookie_hdr = headers.get(header::COOKIE).and_then(|v| v.to_str().ok())?;
    for part in cookie_hdr.split(';') {
        if let Some((k, v)) = part.trim().split_once('=') {
            if k.trim() == "echoline_session" {
                let tok = v.trim();
                if !tok.is_empty() {
                    return Some(tok.to_string());
                }
            }
        }
    }
    None
}

fn get_session_user(state: &SharedState, headers: &HeaderMap) -> Result<Option<AuthUser>, ApiErr> {
    let Some(token) = extract_session_token(headers) else {
        return Ok(None);
    };
    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    db.query_row(
        "SELECT u.id, u.username, u.api_key
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token = ?1 AND s.expires_at > datetime('now')",
        params![token],
        |r| {
            Ok(AuthUser {
                id: r.get(0)?,
                username: r.get(1)?,
                api_key: r.get(2)?,
            })
        },
    )
    .optional()
    .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

fn require_user(state: &SharedState, headers: &HeaderMap) -> Result<AuthUser, ApiErr> {
    get_session_user(state, headers)?.ok_or_else(|| err(StatusCode::UNAUTHORIZED, "Vui lòng đăng nhập để tiếp tục."))
}

fn session_cookie(token: &str, max_age_secs: i64, secure: bool) -> String {
    let secure_attr = if secure { "; Secure" } else { "" };
    format!(
        "echoline_session={}; Path=/; HttpOnly; SameSite=Lax{}; Max-Age={}",
        token, secure_attr, max_age_secs
    )
}

#[derive(Deserialize)]
struct AuthBody {
    username: Option<String>,
    password: Option<String>,
}

fn normalize_username(raw: &str) -> Option<String> {
    let u = raw.trim().to_lowercase();
    if u.len() < 3 || u.len() > 32 || !u.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-') {
        return None;
    }
    Some(u)
}

async fn auth_me(State(state): State<SharedState>, headers: HeaderMap) -> Result<Json<Value>, ApiErr> {
    match get_session_user(&state, &headers)? {
        Some(u) => Ok(Json(json!({
            "user": { "id": u.id, "username": u.username, "hasGeminiKey": !u.api_key.is_empty() }
        }))),
        None => Ok(Json(json!({ "user": null }))),
    }
}

async fn auth_register(
    State(state): State<SharedState>,
    headers: HeaderMap,
    Json(body): Json<AuthBody>,
) -> Result<Response, ApiErr> {
    check_rate_limit("register", &client_ip(&headers), 5, 900)?;
    let Some(username) = normalize_username(&body.username.unwrap_or_default()) else {
        return Err(err(StatusCode::BAD_REQUEST, "Tên đăng nhập 3–32 ký tự (chữ, số, _, ., -)."));
    };
    let password = body.password.unwrap_or_default();
    if password.len() < 8 {
        return Err(err(StatusCode::BAD_REQUEST, "Mật khẩu cần ít nhất 8 ký tự."));
    }
    let user_id = random_hex(16)?;
    let salt = random_hex(16)?;
    let pw_hash = hash_password(&password, &salt);
    let token = random_hex(32)?;

    {
        let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        let exists: bool = db
            .query_row("SELECT EXISTS(SELECT 1 FROM users WHERE username = ?1)", params![username], |r| r.get(0))
            .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        if exists {
            return Err(err(StatusCode::CONFLICT, "Tên đăng nhập này đã tồn tại."));
        }
        db.execute(
            "INSERT INTO users (id, username, password_hash) VALUES (?1, ?2, ?3)",
            params![user_id, username, pw_hash],
        )
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        let _ = seed_user_sample_videos(&db, &user_id);
        let _ = db.execute("DELETE FROM sessions WHERE expires_at <= datetime('now')", []);
        db.execute(
            "INSERT INTO sessions (token, user_id, expires_at) VALUES (?1, ?2, datetime('now', '+30 days'))",
            params![token, user_id],
        )
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    }

    let cookie = session_cookie(&token, 30 * 24 * 3600, is_https(&headers));
    Ok((
        StatusCode::CREATED,
        [(header::SET_COOKIE, cookie)],
        Json(json!({ "token": token, "user": { "id": user_id, "username": username, "hasGeminiKey": false } })),
    )
        .into_response())
}

async fn auth_login(
    State(state): State<SharedState>,
    headers: HeaderMap,
    Json(body): Json<AuthBody>,
) -> Result<Response, ApiErr> {
    check_rate_limit("login", &client_ip(&headers), 10, 300)?;
    let Some(username) = normalize_username(&body.username.unwrap_or_default()) else {
        return Err(err(StatusCode::BAD_REQUEST, "Tên đăng nhập hoặc mật khẩu không đúng."));
    };
    let password = body.password.unwrap_or_default();
    let token = random_hex(32)?;

    let (user_id, has_key) = {
        let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        let row: Option<(String, String, String)> = db
            .query_row(
                "SELECT id, password_hash, api_key FROM users WHERE username = ?1",
                params![username],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        let Some((uid, pw_hash, api_key)) = row else {
            return Err(err(StatusCode::UNAUTHORIZED, "Tên đăng nhập hoặc mật khẩu không đúng."));
        };
        if !verify_password(&password, &pw_hash) {
            return Err(err(StatusCode::UNAUTHORIZED, "Tên đăng nhập hoặc mật khẩu không đúng."));
        }
        let _ = db.execute("DELETE FROM sessions WHERE expires_at <= datetime('now')", []);
        db.execute(
            "INSERT INTO sessions (token, user_id, expires_at) VALUES (?1, ?2, datetime('now', '+30 days'))",
            params![token, uid],
        )
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        (uid, !api_key.is_empty())
    };

    let cookie = session_cookie(&token, 30 * 24 * 3600, is_https(&headers));
    Ok((
        StatusCode::OK,
        [(header::SET_COOKIE, cookie)],
        Json(json!({ "token": token, "user": { "id": user_id, "username": username, "hasGeminiKey": has_key } })),
    )
        .into_response())
}

async fn auth_logout(State(state): State<SharedState>, headers: HeaderMap) -> Result<Response, ApiErr> {
    if let Some(token) = extract_session_token(&headers) {
        if let Ok(db) = state.db.lock() {
            let _ = db.execute("DELETE FROM sessions WHERE token = ?1", params![token]);
        }
    }
    Ok((
        StatusCode::OK,
        [(header::SET_COOKIE, session_cookie("", 0, is_https(&headers)))],
        Json(json!({ "ok": true })),
    )
        .into_response())
}

async fn get_settings(State(state): State<SharedState>, headers: HeaderMap) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
    Ok(Json(json!({ "hasGeminiKey": !user.api_key.is_empty() })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SettingsBody {
    gemini_api_key: Option<String>,
}

fn is_groq_key(key: &str) -> bool {
    key.trim().starts_with("gsk_")
}

async fn call_groq_json(
    http: &reqwest::Client,
    api_key: &str,
    prompt: &str,
    models: &[&str],
    timeout_secs: u64,
) -> Result<Value, String> {
    let mut last_err = String::new();
    for model in models {
        let body = json!({
            "model": model,
            "messages": [{ "role": "user", "content": prompt }],
            "response_format": { "type": "json_object" },
            "temperature": 0.2
        });
        match http
            .post("https://api.groq.com/openai/v1/chat/completions")
            .header("Authorization", format!("Bearer {}", api_key))
            .json(&body)
            .timeout(Duration::from_secs(timeout_secs))
            .send()
            .await
        {
            Ok(res) => {
                let status = res.status();
                if !status.is_success() {
                    let msg = res
                        .json::<Value>()
                        .await
                        .ok()
                        .and_then(|v| v.pointer("/error/message").and_then(|m| m.as_str()).map(str::to_string))
                        .unwrap_or_else(|| format!("HTTP {}", status));
                    last_err = format!("{}: {}", model, msg);
                    continue;
                }
                if let Ok(data) = res.json::<Value>().await {
                    if let Some(raw_text) = data.pointer("/choices/0/message/content").and_then(|v| v.as_str()) {
                        let trimmed = raw_text
                            .trim()
                            .trim_start_matches("```json")
                            .trim_start_matches("```")
                            .trim_end_matches("```")
                            .trim();
                        if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
                            return Ok(val);
                        }
                    }
                    last_err = format!("{}: phản hồi JSON không hợp lệ", model);
                }
            }
            Err(e) => {
                last_err = format!("{}: lỗi mạng ({})", model, e);
            }
        }
    }
    Err(if last_err.is_empty() { "lỗi không xác định".into() } else { last_err })
}

async fn save_settings(
    State(state): State<SharedState>,
    headers: HeaderMap,
    Json(body): Json<SettingsBody>,
) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
    let clean = body.gemini_api_key.unwrap_or_default().trim().to_string();
    if !clean.is_empty() {
        if is_groq_key(&clean) {
            let groq_res = state
                .http
                .get("https://api.groq.com/openai/v1/models")
                .header("Authorization", format!("Bearer {}", clean))
                .timeout(Duration::from_secs(8))
                .send()
                .await
                .map_err(|e| err(StatusCode::BAD_REQUEST, format!("Không kết nối được tới Groq API: {}", e)))?;
            if !groq_res.status().is_success() {
                let status = groq_res.status();
                let detail = groq_res
                    .json::<Value>()
                    .await
                    .ok()
                    .and_then(|v| v.pointer("/error/message").and_then(|m| m.as_str()).map(str::to_string))
                    .unwrap_or_else(|| format!("HTTP {}", status));
                return Err(err(StatusCode::BAD_REQUEST, format!("Groq API Key không hợp lệ ({}).", detail)));
            }
        } else {
            let models_res = state
                .http
                .get("https://generativelanguage.googleapis.com/v1beta/models")
                .header("x-goog-api-key", &clean)
                .timeout(Duration::from_secs(8))
                .send()
                .await
                .map_err(|e| err(StatusCode::BAD_REQUEST, format!("Không kết nối được tới Gemini API: {}", e)))?;

            if !models_res.status().is_success() {
                let status = models_res.status();
                let detail = models_res
                    .json::<Value>()
                    .await
                    .ok()
                    .and_then(|v| v.pointer("/error/message").and_then(|m| m.as_str()).map(str::to_string))
                    .unwrap_or_else(|| format!("HTTP {}", status));

                let mut ok = false;
                if clean.starts_with("AQ.") {
                    if let Ok(vx) = state
                        .http
                        .post("https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash-lite:generateContent")
                        .header("x-goog-api-key", &clean)
                        .json(&json!({ "contents": [{ "role": "user", "parts": [{ "text": "hi" }] }] }))
                        .timeout(Duration::from_secs(10))
                        .send()
                        .await
                    {
                        ok = vx.status().is_success();
                    }
                }

                if !ok {
                    return Err(err(
                        StatusCode::BAD_REQUEST,
                        format!("Gemini API Key không hợp lệ ({}). Hãy lấy key từ Google AI Studio (aistudio.google.com).", detail),
                    ));
                }
            }
        }
    }

    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    db.execute("UPDATE users SET api_key = ?1 WHERE id = ?2", params![clean, user.id])
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(json!({ "hasGeminiKey": !clean.is_empty() })))
}

async fn get_video_transcript(
    State(state): State<SharedState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiErr> {
    let _user = require_user(&state, &headers)?;
    let raw_id = q.get("videoId").map(String::as_str).unwrap_or("");
    let Some(yt_id) = extract_youtube_id(raw_id) else {
        return Err(err(StatusCode::BAD_REQUEST, "videoId không hợp lệ."));
    };

    let cache_key = format!("yt:tr:v1:{}", yt_id);
    if let Ok(db) = state.db.lock() {
        if let Ok(Some(payload)) = db
            .query_row("SELECT payload FROM lookup_cache WHERE word = ?1", params![cache_key], |r| r.get::<_, String>(0))
            .optional()
        {
            if let Ok(val) = serde_json::from_str::<Value>(&payload) {
                return Ok(Json(val));
            }
        }
    }

    let segments = fetch_youtube_transcript_with_mode(&state.http, &yt_id, "en", true)
        .await
        .map_err(|e| err(StatusCode::BAD_GATEWAY, e))?;

    let cues: Vec<Value> = segments
        .into_iter()
        .map(|s| json!({ "start": s.start_sec, "end": s.end_sec, "text": s.text }))
        .collect();
    let payload = json!({ "cues": cues });

    if !cues.is_empty() {
        if let Ok(db) = state.db.lock() {
            let _ = db.execute(
                "INSERT INTO lookup_cache (word, payload) VALUES (?1, ?2) ON CONFLICT(word) DO UPDATE SET payload = excluded.payload",
                params![cache_key, payload.to_string()],
            );
        }
    }

    Ok(Json(payload))
}

async fn list_videos(State(state): State<SharedState>, headers: HeaderMap) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    let mut stmt = db
        .prepare(
            "SELECT v.id, v.youtube_id, v.title, v.channel, v.thumbnail_url, v.lang, v.created_at,
                (SELECT COUNT(*) FROM segments s WHERE s.video_id = v.id) AS segment_count,
                (SELECT COUNT(DISTINCT p.segment_idx) FROM practice_progress p WHERE p.video_id = v.id AND p.user_id = ?1 AND p.score >= 80) AS completed_count,
                (SELECT COUNT(*) FROM whisper_jobs w WHERE w.video_id = v.id) AS whisper_total,
                (SELECT COUNT(*) FROM whisper_jobs w WHERE w.video_id = v.id AND w.status = 'done') AS whisper_done
             FROM videos v
             INNER JOIN user_videos uv ON uv.video_id = v.id AND uv.user_id = ?1
             ORDER BY uv.created_at DESC, v.id DESC",
        )
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let rows = stmt
        .query_map(params![user.id], |r| {
            let w_total: i64 = r.get(9)?;
            let w_done: i64 = r.get(10)?;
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
                "whisperStatus": if w_total > 0 { json!({ "total": w_total, "done": w_done }) } else { Value::Null },
            }))
        })
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let videos: Vec<Value> = rows.filter_map(Result::ok).collect();
    Ok(Json(json!({ "videos": videos })))
}

async fn get_video(State(state): State<SharedState>, headers: HeaderMap, Path(id): Path<i64>) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
    if id <= 0 {
        return Err(err(StatusCode::BAD_REQUEST, "ID video không hợp lệ."));
    }
    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;

    let video = db
        .query_row(
            "SELECT v.id, v.youtube_id, v.title, v.channel, v.thumbnail_url, v.lang, v.created_at
             FROM videos v
             INNER JOIN user_videos uv ON uv.video_id = v.id AND uv.user_id = ?2
             WHERE v.id = ?1",
            params![id, user.id],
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
        .prepare("SELECT id, idx, start_sec, end_sec, text FROM segments WHERE video_id = ?1 ORDER BY start_sec ASC, idx ASC")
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
        .prepare("SELECT segment_idx, mode, score, updated_at FROM practice_progress WHERE video_id = ?1 AND user_id = ?2")
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let progress: Vec<Value> = prog_stmt
        .query_map(params![id, user.id], |r| {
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

    let whisper_status: Value = db
        .query_row(
            "SELECT
                COALESCE(SUM(CASE WHEN chunk_idx >= 0 THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN status='done' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN status='preparing' THEN 1 ELSE 0 END), 0),
                COALESCE(MAX(CASE WHEN status='failed' THEN error ELSE NULL END), '')
             FROM whisper_jobs WHERE video_id = ?1",
            params![id],
            |r| {
                let total: i64 = r.get(0)?;
                let done: i64 = r.get(1)?;
                let failed: i64 = r.get(2)?;
                let preparing: i64 = r.get(3)?;
                let error: String = r.get(4)?;
                Ok(if total > 0 || preparing > 0 || failed > 0 {
                    json!({ "total": total, "done": done, "failed": failed, "preparing": preparing > 0, "error": error })
                } else {
                    Value::Null
                })
            },
        )
        .unwrap_or(Value::Null);

    Ok(Json(json!({ "video": video, "segments": segments, "progress": progress, "whisperStatus": whisper_status })))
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
    headers: HeaderMap,
    Json(body): Json<ImportBody>,
) -> Result<(StatusCode, Json<Value>), ApiErr> {
    let user = require_user(&state, &headers)?;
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

    if let Some((id, vid_json)) = &existing_video {
        if sub_text.trim().is_empty() {
            let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
            let _ = db.execute(
                "INSERT OR IGNORE INTO user_videos (user_id, video_id) VALUES (?1, ?2)",
                params![user.id, id],
            );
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
        match fetch_youtube_transcript_with_mode(&state.http, &youtube_id, &lang, true).await {
            Ok(segs) if !segs.is_empty() => segs,
            Err(msg) => {
                return Err((
                    StatusCode::UNPROCESSABLE_ENTITY,
                    Json(json!({ "error": msg, "needsManualSubtitle": true })),
                ));
            }
            Ok(_) => {
                return Err((
                    StatusCode::UNPROCESSABLE_ENTITY,
                    Json(json!({ "error": "Video không có phụ đề.", "needsManualSubtitle": true })),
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
    tx.execute(
        "INSERT OR IGNORE INTO user_videos (user_id, video_id) VALUES (?1, ?2)",
        params![user.id, vid_id],
    )
    .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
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

async fn delete_video(State(state): State<SharedState>, headers: HeaderMap, Path(id): Path<i64>) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
    if id <= 0 {
        return Err(err(StatusCode::BAD_REQUEST, "ID video không hợp lệ."));
    }
    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    let changes = db
        .execute("DELETE FROM user_videos WHERE user_id = ?1 AND video_id = ?2", params![user.id, id])
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    if changes > 0 {
        let refs: i64 = db
            .query_row("SELECT COUNT(*) FROM user_videos WHERE video_id = ?1", params![id], |r| r.get(0))
            .unwrap_or(1);
        if refs == 0 {
            let _ = db.execute("DELETE FROM videos WHERE id = ?1", params![id]);
        }
    }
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
    #[serde(skip_serializing_if = "Option::is_none")]
    phrase_in_sentence: Option<String>,
    #[serde(default)]
    synonyms: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    level: Option<String>,
}

fn cefr_candidates(word: &str) -> Vec<String> {
    let w = word.trim().to_ascii_lowercase();
    let mut out = Vec::new();
    let mut push_unique = |s: String| {
        if s.len() >= 2 && !out.contains(&s) {
            out.push(s);
        }
    };
    push_unique(w.clone());
    if let Some(stem) = w.strip_suffix("ies") {
        push_unique(format!("{}y", stem));
    }
    if let Some(stem) = w.strip_suffix("es") {
        push_unique(stem.to_string());
    }
    if let Some(stem) = w.strip_suffix('s') {
        push_unique(stem.to_string());
    }
    if let Some(stem) = w.strip_suffix("ing") {
        push_unique(stem.to_string());
        push_unique(format!("{}e", stem));
    }
    if let Some(stem) = w.strip_suffix("ed") {
        push_unique(stem.to_string());
        push_unique(format!("{}e", stem));
    }
    if let Some(stem) = w.strip_suffix('d') {
        push_unique(stem.to_string());
    }
    if let Some(stem) = w.strip_suffix("ly") {
        push_unique(stem.to_string());
    }
    if let Some(stem) = w.strip_suffix("est") {
        push_unique(stem.to_string());
        push_unique(format!("{}e", stem));
    }
    if let Some(stem) = w.strip_suffix("er") {
        push_unique(stem.to_string());
        push_unique(format!("{}e", stem));
    }
    out
}

fn normalize_cefr(raw: &str) -> Option<String> {
    let up = raw.trim().to_ascii_uppercase();
    match up.as_str() {
        "A1" | "A2" | "B1" | "B2" | "C1" | "C2" => Some(up),
        _ => None,
    }
}

fn lookup_cefr_level(db: &rusqlite::Connection, word: &str) -> Option<String> {
    let cands = cefr_candidates(word);
    for c in &cands {
        if let Ok(Some(lvl)) = db
            .query_row(
                "SELECT level FROM word_bank WHERE lower(word) = ?1 LIMIT 1",
                params![c],
                |r| r.get::<_, String>(0),
            )
            .optional()
        {
            if let Some(norm) = normalize_cefr(&lvl) {
                return Some(norm);
            }
        }
    }
    for c in &cands {
        if let Ok(Some(payload)) = db
            .query_row(
                "SELECT payload FROM lookup_cache WHERE word = ?1",
                params![format!("deep:v1:{}", c)],
                |r| r.get::<_, String>(0),
            )
            .optional()
        {
            if let Ok(val) = serde_json::from_str::<Value>(&payload) {
                if let Some(lvl) = val.get("level").and_then(|v| v.as_str()).and_then(normalize_cefr) {
                    return Some(lvl);
                }
            }
        }
    }
    None
}

async fn fetch_dict(http: &reqwest::Client, word: &str) -> (String, String, String, Vec<DefinitionItem>, Vec<String>) {
    let url = format!("https://api.dictionaryapi.dev/api/v2/entries/en/{}", urlencoding::encode(word));
    let Ok(res) = http.get(url).timeout(Duration::from_secs(2)).send().await else {
        return (String::new(), String::new(), String::new(), vec![], vec![]);
    };
    if !res.status().is_success() {
        return (String::new(), String::new(), String::new(), vec![], vec![]);
    }
    let Ok(entries) = res.json::<Vec<Value>>().await else {
        return (String::new(), String::new(), String::new(), vec![], vec![]);
    };
    let Some(first) = entries.first() else {
        return (String::new(), String::new(), String::new(), vec![], vec![]);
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
    let mut synonyms: Vec<String> = Vec::new();
    if let Some(meanings) = first.get("meanings").and_then(|v| v.as_array()) {
        for m in meanings {
            let pos = m.get("partOfSpeech").and_then(|v| v.as_str()).unwrap_or("");
            if part_of_speech.is_empty() && !pos.is_empty() {
                part_of_speech = pos.to_string();
            }
            if let Some(syns) = m.get("synonyms").and_then(|v| v.as_array()) {
                for s in syns {
                    if synonyms.len() >= 5 {
                        break;
                    }
                    if let Some(st) = s.as_str().map(str::trim).filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case(word)) {
                        if !synonyms.iter().any(|x| x.eq_ignore_ascii_case(st)) {
                            synonyms.push(st.to_string());
                        }
                    }
                }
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
            if definitions.len() >= 3 && synonyms.len() >= 5 {
                break;
            }
        }
    }
    (phonetic, audio_url, part_of_speech, definitions, synonyms)
}

async fn translate_google_lang(http: &reqwest::Client, text: &str, sl: &str, tl: &str) -> String {
    let ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    let url = format!(
        "https://translate.googleapis.com/translate_a/single?client=gtx&sl={}&tl={}&dt=t&q={}",
        urlencoding::encode(sl),
        urlencoding::encode(tl),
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

    let mm_url = format!(
        "https://api.mymemory.translated.net/get?q={}&langpair={}|{}",
        urlencoding::encode(text),
        urlencoding::encode(sl),
        urlencoding::encode(tl)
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

async fn translate_google(http: &reqwest::Client, text: &str) -> String {
    translate_google_lang(http, text, "en", "vi").await
}

fn gemini_generate_urls(api_key: &str, model: &str) -> Vec<String> {
    let ai_studio = format!(
        "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
        model
    );
    if api_key.starts_with("AQ.") {
        vec![
            ai_studio,
            format!(
                "https://aiplatform.googleapis.com/v1/publishers/google/models/{}:generateContent",
                model
            ),
        ]
    } else {
        vec![ai_studio]
    }
}

fn gemini_request_body(prompt: &str, model: &str, temperature: f64) -> Value {
    let mut cfg = json!({
        "responseMimeType": "application/json",
        "temperature": temperature
    });
    if model.starts_with("gemini-2.5") {
        if let Some(obj) = cfg.as_object_mut() {
            obj.insert("thinkingConfig".into(), json!({ "thinkingBudget": 0 }));
        }
    }
    json!({
        "contents": [{ "role": "user", "parts": [{ "text": prompt }] }],
        "generationConfig": cfg
    })
}

const GROQ_TRANSLATE_MODELS: &[&str] = &[
    "openai/gpt-oss-120b",
    "qwen/qwen3.8-27b",
    "openai/gpt-oss-20b",
];

async fn lookup_gemini(http: &reqwest::Client, api_key: &str, word: &str, sentence: &str) -> Option<Value> {
    if api_key.is_empty() {
        return None;
    }
    let prompt = if !sentence.is_empty() {
        format!(
            "You are an English-Vietnamese dictionary for Vietnamese learners of English.\nTarget word: \"{}\"\nContext sentence: \"{}\"\nRules:\n- Use simple, clear, everyday Vietnamese that is easy to understand and easy to learn.\n- Stay faithful and close to the original meaning and structure so learners can map English to Vietnamese easily.\n- Translate idioms/slang by their real meaning in context (e.g. \"slop\" = \"đồ bỏ đi\" / \"nội dung rác\", \"show of hands\" = \"giơ tay\"), never nonsensical word-for-word literal translations and never overly loose paraphrasing.\n\nReturn JSON only:\n- \"phonetic\": IPA transcription of \"{}\"\n- \"partOfSpeech\": part of speech in this context\n- \"viMeaning\": short, clear, direct Vietnamese meaning (1-4 words) of \"{}\" in this exact context\n- \"definitionEn\": one short, simple English definition matching this context\n- \"sentenceTranslation\": clear, faithful, easy-to-understand Vietnamese translation of the full context sentence\n- \"synonyms\": array of up to 5 natural English synonyms or short paraphrase expressions matching this context\n- \"level\": CEFR level of \"{}\" (one of \"A1\", \"A2\", \"B1\", \"B2\", \"C1\", \"C2\")\n- \"phraseInSentence\": if \"{}\" is part of a natural 2-4 word collocation, compound noun, phrasal verb, or idiom in this sentence (e.g. \"software engineer\", \"show of hands\", \"turn into\"), return that exact phrase; otherwise \"\"",
            word, sentence, word, word, word, word
        )
    } else {
        format!(
            "You are an English-Vietnamese dictionary for Vietnamese learners.\nTarget word: \"{}\"\nReturn JSON only with fields: \"phonetic\", \"partOfSpeech\", \"viMeaning\" (short, clear, everyday Vietnamese meaning), \"definitionEn\" (short, simple English definition), \"level\" (CEFR level: A1, A2, B1, B2, C1, or C2), \"synonyms\" (array of up to 5 natural English synonyms or short phrases).",
            word
        )
    };

    if is_groq_key(api_key) {
        return call_groq_json(
            http,
            api_key,
            &prompt,
            GROQ_TRANSLATE_MODELS,
            10,
        )
        .await
        .ok();
    }

    for model in [
        "gemini-3.1-flash-lite-preview",
        "gemini-2.5-flash-lite",
        "gemini-2.5-flash",
        "gemini-2.0-flash",
        "gemini-flash-latest",
    ] {
        let body = gemini_request_body(&prompt, model, 0.2);
        for url in gemini_generate_urls(api_key, model) {
            if let Ok(res) = http
                .post(url)
                .header("x-goog-api-key", api_key)
                .json(&body)
                .timeout(Duration::from_secs(6))
                .send()
                .await
            {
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
    }
    None
}

async fn translate_with_gemini(http: &reqwest::Client, api_key: &str, text: &str, context: &str) -> String {
    if api_key.is_empty() {
        return String::new();
    }
    let ctx_line = if context.trim().is_empty() {
        String::new()
    } else {
        format!("\nSurrounding context (use only to understand cut-off phrases, translate ONLY Target): \"{}\"", context.trim())
    };
    let prompt = format!(
        "Translate the Target English text into smooth, natural, everyday Vietnamese for language learners.\nRules:\n- Stay faithful to the real meaning in context while sounding like natural Vietnamese.\n- Translate conversational phrases, idioms, and slang naturally (e.g. \"with that being said\" = \"tuy nhiên\" / \"nhưng dù sao\", \"slop\" = \"đồ bỏ đi\" / \"nội dung rác\", \"show of hands\" = \"giơ tay\"), never stiff word-for-word phrasing like \"nói như vậy\" or \"rất, rất\".\n- If Target is a cut-off fragment continuing from the preceding context (e.g. Target is \"production.\" after \"...to\"), translate ONLY that fragment so it flows naturally right after the preceding text—do NOT invent extra prepositions like \"trong\" or \"ở\" that belong to the previous segment.\nReturn JSON only: {{\"translation\": \"...\"}}.{}\nTarget: \"{}\"",
        ctx_line, text
    );
    if is_groq_key(api_key) {
        if let Ok(val) = call_groq_json(
            http,
            api_key,
            &prompt,
            GROQ_TRANSLATE_MODELS,
            10,
        )
        .await
        {
            if let Some(t) = val.get("translation").and_then(|v| v.as_str()) {
                let clean = t.trim().to_string();
                if !clean.is_empty() {
                    return clean;
                }
            }
        }
        return String::new();
    }
    for model in [
        "gemini-3.1-flash-lite-preview",
        "gemini-2.5-flash-lite",
        "gemini-2.5-flash",
        "gemini-2.0-flash",
    ] {
        let body = gemini_request_body(&prompt, model, 0.2);
        for url in gemini_generate_urls(api_key, model) {
            if let Ok(res) = http
                .post(url)
                .header("x-goog-api-key", api_key)
                .json(&body)
                .timeout(Duration::from_secs(6))
                .send()
                .await
            {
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
                        if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
                            if let Some(t) = val.get("translation").and_then(|v| v.as_str()) {
                                let clean = t.trim().to_string();
                                if !clean.is_empty() {
                                    return clean;
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    String::new()
}

async fn translate_sentence(
    State(state): State<SharedState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
    let text = q.get("text").map(|s| s.trim()).unwrap_or("");
    let context = q.get("context").map(|s| s.trim()).unwrap_or("");
    if text.is_empty() {
        return Err(err(StatusCode::BAD_REQUEST, "Thiếu câu cần dịch."));
    }
    let use_gemini = q.get("mode").map(|m| m == "gemini").unwrap_or(false);
    let api_key = if use_gemini {
        user.api_key
    } else {
        String::new()
    };
    let cache_key = if !api_key.is_empty() {
        if context.is_empty() {
            format!("tr:ai6:vi:{}", text)
        } else {
            format!("tr:ai6:vi:{}::{}", text, context)
        }
    } else {
        format!("tr:vi:{}", text)
    };

    if let Ok(db) = state.db.lock() {
        if let Ok(Some(cached)) = db
            .query_row("SELECT payload FROM lookup_cache WHERE word = ?1", params![cache_key], |r| r.get::<_, String>(0))
            .optional()
        {
            return Ok(Json(json!({ "translation": cached })));
        }
    }

    let (translation, should_cache) = if !api_key.is_empty() {
        let g = translate_with_gemini(&state.http, &api_key, text, context).await;
        if !g.is_empty() {
            (g, true)
        } else {
            (translate_google(&state.http, text).await, false)
        }
    } else {
        let gt = translate_google(&state.http, text).await;
        (gt, true)
    };

    if should_cache && !translation.is_empty() {
        if let Ok(db) = state.db.lock() {
            let _ = db.execute(
                "INSERT INTO lookup_cache (word, payload) VALUES (?1, ?2) ON CONFLICT(word) DO UPDATE SET payload = excluded.payload",
                params![cache_key, translation],
            );
        }
    }
    Ok(Json(json!({ "translation": translation })))
}

fn normalize_deep_term(raw: &str) -> Option<String> {
    let cleaned = raw
        .replace(['\u{2019}', '\u{2018}'], "'")
        .to_lowercase();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() || collapsed.len() > 40 {
        return None;
    }
    if collapsed.split(' ').count() > 4 {
        return None;
    }
    let bytes = collapsed.as_bytes();
    if !bytes.first()?.is_ascii_lowercase() || !bytes.last()?.is_ascii_lowercase() {
        return None;
    }
    if !collapsed
        .chars()
        .all(|c| c.is_ascii_lowercase() || c == '\'' || c == '-' || c == ' ')
    {
        return None;
    }
    Some(collapsed)
}

#[derive(Deserialize)]
struct DeepLookupBody {
    term: Option<String>,
}

async fn deep_lookup_recent(State(state): State<SharedState>, headers: HeaderMap) -> Result<Json<Value>, ApiErr> {
    let _user = require_user(&state, &headers)?;
    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    let mut stmt = db
        .prepare("SELECT word, payload FROM lookup_cache WHERE word LIKE 'deep:v1:%' ORDER BY updated_at DESC LIMIT 20")
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let items: Vec<Value> = stmt
        .query_map([], |r| {
            let key: String = r.get(0)?;
            let payload: String = r.get(1)?;
            Ok((key, payload))
        })
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .filter_map(Result::ok)
        .filter_map(|(k, p)| {
            let term = k.strip_prefix("deep:v1:")?.to_string();
            let result = serde_json::from_str::<Value>(&p).ok()?;
            Some(json!({ "term": term, "result": result }))
        })
        .collect();
    Ok(Json(json!({ "items": items })))
}

struct InflightGuard {
    state: SharedState,
    key: String,
    notify: std::sync::Arc<tokio::sync::Notify>,
}

impl Drop for InflightGuard {
    fn drop(&mut self) {
        if let Ok(mut map) = self.state.lookup_inflight.lock() {
            map.remove(&self.key);
        }
        self.notify.notify_waiters();
    }
}

async fn lookup_deep_term(state: &SharedState, api_key: &str, term: &str) -> Result<(bool, Value), ApiErr> {
    let cache_key = format!("deep:v1:{}", term);
    let read_cache = || -> Option<Value> {
        let db = state.db.lock().ok()?;
        let cached: String = db
            .query_row("SELECT payload FROM lookup_cache WHERE word = ?1", params![cache_key], |r| r.get(0))
            .optional()
            .ok()??;
        serde_json::from_str::<Value>(&cached).ok()
    };

    if let Some(parsed) = read_cache() {
        return Ok((true, parsed));
    }

    let waiter: Option<std::sync::Arc<tokio::sync::Notify>> = {
        let mut map = state.lookup_inflight.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "Lock"))?;
        if let Some(n) = map.get(&cache_key) {
            Some(n.clone())
        } else {
            let n = std::sync::Arc::new(tokio::sync::Notify::new());
            map.insert(cache_key.clone(), n);
            None
        }
    };

    if let Some(n) = waiter {
        n.notified().await;
        if let Some(parsed) = read_cache() {
            return Ok((true, parsed));
        }
        return Err((
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "ok": false, "code": "retry", "error": "Đang xử lý từ này, vui lòng thử lại." })),
        ));
    }

    let notify = {
        state
            .lookup_inflight
            .lock()
            .ok()
            .and_then(|m| m.get(&cache_key).cloned())
            .unwrap_or_else(|| std::sync::Arc::new(tokio::sync::Notify::new()))
    };
    let _guard = InflightGuard {
        state: state.clone(),
        key: cache_key.clone(),
        notify,
    };
    fetch_and_cache_deep(state, api_key, term, &cache_key).await
}

pub fn spawn_vocab_backfill(state: SharedState) {
    tokio::spawn(async move {
        let mut skipped = std::collections::HashSet::<(String, String)>::new();
        let mut current_utc_day = chrono::Utc::now().date_naive();

        tokio::time::sleep(std::time::Duration::from_secs(30)).await;
        loop {
            let now_utc = chrono::Utc::now();
            if now_utc.date_naive() != current_utc_day {
                current_utc_day = now_utc.date_naive();
                skipped.clear();
            }

            // Run only in the pre-reset window (21:00–23:59 UTC = 04:00–06:59 Vietnam time)
            // so leftover daily Groq quota is used without competing with daytime learning.
            let hour = chrono::Timelike::hour(&now_utc);
            if hour < 21 {
                tokio::time::sleep(std::time::Duration::from_secs(300)).await;
                continue;
            }

            let next_job: Option<(String, String, String)> = {
                let Ok(db) = state.db.lock() else {
                    tokio::time::sleep(std::time::Duration::from_secs(60)).await;
                    continue;
                };
                let mut stmt = match db.prepare(
                    "SELECT v.user_id, v.word, u.api_key
                     FROM vocab_items v
                     JOIN users u ON u.id = v.user_id
                     WHERE v.vi_meaning = '' AND v.meaning = '' AND TRIM(u.api_key) != ''
                     ORDER BY v.id DESC
                     LIMIT 25",
                ) {
                    Ok(s) => s,
                    Err(_) => {
                        tokio::time::sleep(std::time::Duration::from_secs(120)).await;
                        continue;
                    }
                };
                stmt.query_map([], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))
                })
                .ok()
                .and_then(|rows| {
                    rows.filter_map(Result::ok)
                        .find(|(uid, w, _)| !skipped.contains(&(uid.clone(), w.clone())))
                })
            };

            let Some((user_id, word, api_key)) = next_job else {
                tokio::time::sleep(std::time::Duration::from_secs(120)).await;
                continue;
            };

            match lookup_deep_term(&state, &api_key, &word.to_lowercase()).await {
                Ok((_, parsed)) => {
                    let phonetic = parsed.get("ipa").and_then(|v| v.as_str()).unwrap_or("");
                    let pos = parsed.get("pos").and_then(|v| v.as_str()).unwrap_or("");
                    let meaning = parsed.get("definition").and_then(|v| v.as_str()).unwrap_or("");
                    let vi_meaning = parsed.get("meaning").and_then(|v| v.as_str()).unwrap_or("");
                    let example = parsed
                        .get("samples")
                        .and_then(|v| v.as_array())
                        .and_then(|arr| arr.first())
                        .and_then(|s| s.get("sentence"))
                        .and_then(|v| v.as_str())
                        .or_else(|| {
                            parsed.get("usage").and_then(|v| v.as_array()).and_then(|arr| {
                                arr.iter().find_map(|u| {
                                    u.get("sentence")
                                        .and_then(|s| s.as_str())
                                        .filter(|s| !s.is_empty())
                                })
                            })
                        })
                        .unwrap_or("");

                    if meaning.is_empty() && vi_meaning.is_empty() {
                        skipped.insert((user_id, word));
                    } else if let Ok(db) = state.db.lock() {
                        let _ = db.execute(
                            "UPDATE vocab_items
                             SET phonetic = CASE WHEN ?1 != '' THEN ?1 ELSE phonetic END,
                                 part_of_speech = CASE WHEN ?2 != '' THEN ?2 ELSE part_of_speech END,
                                 meaning = CASE WHEN ?3 != '' THEN ?3 ELSE meaning END,
                                 vi_meaning = CASE WHEN ?4 != '' THEN ?4 ELSE vi_meaning END,
                                 example_sentence = CASE WHEN ?5 != '' THEN ?5 ELSE example_sentence END
                             WHERE user_id = ?6 AND word = ?7",
                            params![phonetic, pos, meaning, vi_meaning, example, user_id, word],
                        );
                    }
                    tokio::time::sleep(std::time::Duration::from_secs(60)).await;
                }
                Err(_) => {
                    skipped.insert((user_id, word));
                    tokio::time::sleep(std::time::Duration::from_secs(180)).await;
                }
            }
        }
    });
}

async fn deep_lookup(
    State(state): State<SharedState>,
    headers: HeaderMap,
    Json(body): Json<DeepLookupBody>,
) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
    let raw = body.term.unwrap_or_default();
    let Some(term) = normalize_deep_term(&raw) else {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({
                "ok": false,
                "code": "invalid",
                "error": "Chỉ nhập một từ hoặc cụm từ tiếng Anh, tối đa 4 chữ."
            })),
        ));
    };

    let (cached, parsed) = lookup_deep_term(&state, &user.api_key, &term).await?;
    if parsed.get("valid").and_then(|v| v.as_bool()) == Some(false) {
        let suggestions = parsed.get("suggestions").cloned().unwrap_or_else(|| json!([]));
        return Ok(Json(json!({
            "ok": false,
            "code": "not_word",
            "suggestions": suggestions,
            "error": "Chưa tìm thấy từ này. Hãy kiểm tra lại chính tả."
        })));
    }
    Ok(Json(json!({ "ok": true, "cached": cached, "result": parsed })))
}

async fn fetch_and_cache_deep(
    state: &SharedState,
    api_key: &str,
    term: &str,
    cache_key: &str,
) -> Result<(bool, Value), ApiErr> {
    if api_key.is_empty() {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({
                "ok": false,
                "code": "no_key",
                "error": "Cần nhập Groq hoặc Gemini API Key trong Cài đặt (biểu tượng bánh răng) để tra cứu."
            })),
        ));
    }

    let prompt = format!(
        r#"You are an expert IELTS English-Vietnamese vocabulary tutor for Vietnamese learners.
Analyze the English word or phrase: "{term}"

First check if "{term}" is a real English word or common English phrase/collocation/idiom.
- If it is misspelled or not a real English word/phrase, return JSON with "valid": false, "suggestions": [up to 5 closest valid English spellings], and empty strings/arrays for all other fields.
- If it is valid, return JSON with "valid": true, "suggestions": [], and fill ALL fields in natural, concise Vietnamese (except English examples, IPA, pos, level, definition, family, collocations, phrase/word, wrong/right, pattern):
{{
  "valid": true,
  "suggestions": [],
  "term": "{term}",
  "ipa": "/.../",
  "pos": "verb | noun | adjective | adverb | phrase | ...",
  "level": "A1 | A2 | B1 | B2 | C1 | C2",
  "meaning": "nghĩa tiếng Việt ngắn gọn, rõ ràng",
  "definition": "Clear, concise English definition.",
  "family": ["word (n)", "word (adj)"],
  "collocations": ["collocation 1", "collocation 2", "collocation 3", "collocation 4"],
  "usage": [
    {{ "part": "task1", "sentence": "IELTS Writing Task 1 example or empty string if unsuitable", "note": "Ghi chú tiếng Việt cách dùng hoặc lý do ít hợp Task 1" }},
    {{ "part": "task2", "sentence": "Band 7.5+ IELTS Writing Task 2 sentence", "note": "Ghi chú tiếng Việt cách ghi điểm trong Task 2" }},
    {{ "part": "speaking", "sentence": "Natural IELTS Speaking sentence", "note": "Ghi chú tiếng Việt cách dùng khi nói" }}
  ],
  "paraphrases": [{{ "phrase": "synonym", "note": "Sắc thái nghĩa bằng tiếng Việt" }}],
  "antonyms": [{{ "word": "antonym", "note": "Giải thích ngắn bằng tiếng Việt" }}],
  "contexts": [{{ "label": "Tên ngữ cảnh", "note": "Ghi chú tiếng Việt", "example": "English example or empty string" }}],
  "topics": ["Chủ đề IELTS 1", "Chủ đề IELTS 2", "Chủ đề IELTS 3"],
  "mistakes": [{{ "wrong": "Common Vietnamese learner mistake", "right": "Corrected sentence", "why": "Giải thích lỗi bằng tiếng Việt" }}],
  "samples": [{{ "sentence": "Band 8.0+ sentence", "why": "Giải thích vì sao câu này hay bằng tiếng Việt" }}],
  "pronunciation": {{
    "stress": "Giải thích trọng âm bằng tiếng Việt",
    "tips": ["Mẹo phát âm 1 cho người Việt", "Mẹo phát âm 2"],
    "practice": "One English practice sentence containing the term."
  }},
  "grammar": [{{ "pattern": "grammatical pattern", "example": "English example", "note": "Ghi chú tiếng Việt" }}]
}}
Keep every Vietnamese note concise (1 short sentence). Return strictly valid JSON only."#
    );

    let mut parsed_opt: Option<Value> = None;
    let mut last_err = String::new();
    if is_groq_key(&api_key) {
        match call_groq_json(
            &state.http,
            &api_key,
            &prompt,
            GROQ_TRANSLATE_MODELS,
            25,
        )
        .await
        {
            Ok(val) if val.is_object() => {
                parsed_opt = Some(val);
            }
            Ok(_) => {
                last_err = "Groq: JSON không phải object".into();
            }
            Err(e) => {
                last_err = format!("Groq ({})", e);
            }
        }
    } else {
        'models: for model in [
        "gemini-3.1-flash-lite-preview",
        "gemini-2.5-flash-lite",
        "gemini-2.5-flash",
        "gemini-2.0-flash",
        "gemini-flash-latest",
    ] {
        let req_body = gemini_request_body(&prompt, model, 0.25);
        for url in gemini_generate_urls(&api_key, model) {
            match state
                .http
                .post(url)
                .header("x-goog-api-key", api_key)
                .json(&req_body)
                .timeout(Duration::from_secs(45))
                .send()
                .await
            {
                Ok(res) => {
                    let status = res.status();
                    if !status.is_success() {
                        let msg = res
                            .json::<Value>()
                            .await
                            .ok()
                            .and_then(|v| v.pointer("/error/message").and_then(|m| m.as_str()).map(str::to_string))
                            .unwrap_or_else(|| format!("HTTP {}", status));
                        last_err = format!("{}: {}", model, msg);
                        continue;
                    }
                    match res.json::<Value>().await {
                        Ok(data) => {
                            if let Some(raw_text) = data.pointer("/candidates/0/content/parts/0/text").and_then(|v| v.as_str()) {
                                let trimmed = raw_text
                                    .trim()
                                    .trim_start_matches("```json")
                                    .trim_start_matches("```")
                                    .trim_end_matches("```")
                                    .trim();
                                match serde_json::from_str::<Value>(trimmed) {
                                    Ok(Value::Array(mut arr)) if !arr.is_empty() => {
                                        parsed_opt = Some(arr.remove(0));
                                        break 'models;
                                    }
                                    Ok(val) if val.is_object() => {
                                        parsed_opt = Some(val);
                                        break 'models;
                                    }
                                    Ok(_) => {
                                        last_err = format!("{}: JSON không phải object", model);
                                    }
                                    Err(e) => {
                                        last_err = format!("{}: lỗi parse JSON ({})", model, e);
                                    }
                                }
                            } else {
                                last_err = format!("{}: phản hồi không có text", model);
                            }
                        }
                        Err(e) => {
                            last_err = format!("{}: lỗi đọc phản hồi ({})", model, e);
                        }
                    }
                }
                Err(e) => {
                    last_err = format!("{}: lỗi mạng ({})", model, e);
                }
            }
        }
    }
    }

    let Some(parsed) = parsed_opt else {
        let lower = last_err.to_ascii_lowercase();
        if lower.contains("429") || lower.contains("rate limit") || lower.contains("quota") {
            return Err((
                StatusCode::TOO_MANY_REQUESTS,
                Json(json!({
                    "ok": false,
                    "code": "rate_limit",
                    "retry_after": 15,
                    "error": "Groq/Gemini API đang giới hạn tốc độ (429). Vui lòng thử lại sau ít giây."
                })),
            ));
        }
        return Err((
            StatusCode::BAD_GATEWAY,
            Json(json!({
                "ok": false,
                "code": "failed",
                "error": format!("Không gọi được AI API ({}).", if last_err.is_empty() { "lỗi không xác định" } else { &last_err })
            })),
        ));
    };

    if parsed.get("valid").and_then(|v| v.as_bool()) == Some(false) {
        return Ok((false, parsed));
    }

    if let Ok(db) = state.db.lock() {
        let _ = db.execute(
            "INSERT INTO lookup_cache (word, payload, updated_at) VALUES (?1, ?2, datetime('now')) ON CONFLICT(word) DO UPDATE SET payload = excluded.payload, updated_at = datetime('now')",
            params![cache_key, parsed.to_string()],
        );
    }

    Ok((false, parsed))
}

async fn lookup_word(
    State(state): State<SharedState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
    let raw_word = q.get("word").map(String::as_str).unwrap_or("");
    let sentence = q.get("sentence").map(|s| s.trim()).unwrap_or("");
    let sl = q.get("sl").map(|s| s.trim().to_lowercase()).filter(|s| s == "vi" || s == "en").unwrap_or_else(|| "en".to_string());
    let tl = q.get("tl").map(|s| s.trim().to_lowercase()).filter(|s| s == "vi" || s == "en").unwrap_or_else(|| if sl == "vi" { "en".to_string() } else { "vi".to_string() });

    if sl == "vi" && tl == "en" {
        let term = raw_word.trim().to_lowercase();
        if term.is_empty() {
            return Err(err(StatusCode::BAD_REQUEST, "Thiếu từ cần tra."));
        }
        let cache_key = format!("vi2en:v1:{}::{}", term, sentence);
        if let Ok(db) = state.db.lock() {
            if let Ok(Some(payload)) = db
                .query_row("SELECT payload FROM lookup_cache WHERE word = ?1", params![cache_key], |r| r.get::<_, String>(0))
                .optional()
            {
                if let Ok(val) = serde_json::from_str::<Value>(&payload) {
                    return Ok(Json(val));
                }
            }
        }
        let api_key = user.api_key;
        if is_groq_key(&api_key) {
            let prompt = format!(
                "You are a Vietnamese-English dictionary for Vietnamese learners.\nTarget Vietnamese word/phrase: \"{}\"\nContext sentence (optional): \"{}\"\nReturn JSON only:\n- \"english\": best concise English equivalent (1-4 words)\n- \"phonetic\": IPA transcription of the English word\n- \"partOfSpeech\": part of speech (noun, verb, adjective, adverb, phrase, etc.)\n- \"definitionEn\": one short English definition\n- \"synonyms\": array of up to 5 natural English synonyms or alternatives",
                term, sentence
            );
            if let Ok(val) = call_groq_json(&state.http, &api_key, &prompt, GROQ_TRANSLATE_MODELS, 10).await {
                let en = val.get("english").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
                let pos = val.get("partOfSpeech").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let def_en = val.get("definitionEn").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let synonyms = val
                    .get("synonyms")
                    .and_then(|v| v.as_array())
                    .map(|arr| arr.iter().filter_map(|x| x.as_str()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).take(5).collect::<Vec<_>>())
                    .unwrap_or_default();
                let result = LookupResult {
                    word: term.clone(),
                    phonetic: val.get("phonetic").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                    audio_url: String::new(),
                    part_of_speech: pos.clone(),
                    definitions: if def_en.is_empty() { vec![] } else { vec![DefinitionItem { part_of_speech: pos, definition: def_en, example: None }] },
                    vi_meaning: en,
                    sentence_translation: None,
                    phrase_in_sentence: None,
                    synonyms,
                    level: None,
                };
                if let Ok(db) = state.db.lock() {
                    let _ = db.execute(
                        "INSERT INTO lookup_cache (word, payload) VALUES (?1, ?2) ON CONFLICT(word) DO UPDATE SET payload = excluded.payload",
                        params![cache_key, serde_json::to_string(&result).unwrap()],
                    );
                }
                return Ok(Json(serde_json::to_value(result).unwrap()));
            }
        }
        let translated = translate_google_lang(&state.http, &term, "vi", "en").await;
        let result = LookupResult {
            word: term,
            phonetic: String::new(),
            audio_url: String::new(),
            part_of_speech: String::new(),
            definitions: vec![],
            vi_meaning: translated,
            sentence_translation: None,
            phrase_in_sentence: None,
            synonyms: vec![],
            level: None,
        };
        return Ok(Json(serde_json::to_value(result).unwrap()));
    }

    let word = raw_word
        .trim()
        .to_lowercase()
        .trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '\'' && c != '-')
        .to_string();

    if word.is_empty() {
        return Err(err(StatusCode::BAD_REQUEST, "Thiếu từ cần tra."));
    }

    let api_key = user.api_key;
    let has_gemini = !api_key.is_empty();
    let cache_key = if has_gemini {
        format!("gemini:v6:{}::{}", word, sentence)
    } else {
        format!("dict:v2:{}", word)
    };

    let cached: Option<String> = {
        let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        db.query_row("SELECT payload FROM lookup_cache WHERE word = ?1", params![cache_key], |r| r.get(0))
            .optional()
            .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    };

    if let Some(payload) = cached {
        if let Ok(mut parsed) = serde_json::from_str::<LookupResult>(&payload) {
            if !sentence.is_empty() {
                if has_gemini {
                    if let Ok(db) = state.db.lock() {
                        if let Ok(Some(shared_tr)) = db
                            .query_row("SELECT payload FROM lookup_cache WHERE word = ?1", params![format!("tr:ai5:vi:{}", sentence)], |r| r.get::<_, String>(0))
                            .optional()
                        {
                            if !shared_tr.is_empty() {
                                parsed.sentence_translation = Some(shared_tr);
                            }
                        }
                    }
                }
                if parsed.sentence_translation.as_deref().unwrap_or("").is_empty() {
                    let tr = translate_google(&state.http, sentence).await;
                    if !tr.is_empty() {
                        parsed.sentence_translation = Some(tr);
                    }
                }
            }
            if parsed.level.is_none() {
                if let Ok(db) = state.db.lock() {
                    parsed.level = lookup_cefr_level(&db, &word);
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
        let mut sentence_translation = g
            .get("sentenceTranslation")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        if !sentence.is_empty() {
            let shared_key = format!("tr:ai5:vi:{}", sentence);
            if let Ok(db) = state.db.lock() {
                if let Ok(Some(existing)) = db
                    .query_row("SELECT payload FROM lookup_cache WHERE word = ?1", params![shared_key], |r| r.get::<_, String>(0))
                    .optional()
                {
                    if !existing.is_empty() {
                        sentence_translation = Some(existing);
                    }
                } else if let Some(ref tr) = sentence_translation {
                    let _ = db.execute(
                        "INSERT INTO lookup_cache (word, payload) VALUES (?1, ?2) ON CONFLICT(word) DO UPDATE SET payload = excluded.payload",
                        params![shared_key, tr],
                    );
                }
            }
        }
        let phrase_in_sentence = g
            .get("phraseInSentence")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| {
                !s.is_empty()
                    && !s.eq_ignore_ascii_case(&word)
                    && (2..=4).contains(&s.split_whitespace().count())
            });
        let mut synonyms: Vec<String> = g
            .get("synonyms")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str())
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case(&word))
                    .take(5)
                    .collect()
            })
            .unwrap_or_default();
        if synonyms.is_empty() {
            synonyms = dict.4;
        }
        let db_level = state
            .db
            .lock()
            .ok()
            .and_then(|db| lookup_cefr_level(&db, &word))
            .or_else(|| g.get("level").and_then(|v| v.as_str()).and_then(normalize_cefr));
        let result = LookupResult {
            word: word.clone(),
            phonetic: g.get("phonetic").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(str::to_string).unwrap_or(dict.0),
            audio_url: dict.1,
            part_of_speech: if !g_pos.is_empty() { g_pos } else { dict.2 },
            definitions,
            vi_meaning: g.get("viMeaning").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            sentence_translation,
            phrase_in_sentence,
            synonyms,
            level: db_level,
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
    let db_level = state.db.lock().ok().and_then(|db| lookup_cefr_level(&db, &word));
    let mut result = LookupResult {
        word: word.clone(),
        phonetic: dict.0,
        audio_url: dict.1,
        part_of_speech: dict.2,
        definitions: dict.3,
        vi_meaning: vi_meaning.clone(),
        sentence_translation: None,
        phrase_in_sentence: None,
        synonyms: dict.4,
        level: db_level,
    };

    if !result.definitions.is_empty() || !vi_meaning.is_empty() {
        if let Ok(db) = state.db.lock() {
            let _ = db.execute(
                "INSERT INTO lookup_cache (word, payload) VALUES (?1, ?2) ON CONFLICT(word) DO UPDATE SET payload = excluded.payload",
                params![cache_key, serde_json::to_string(&result).unwrap()],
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

#[derive(Deserialize)]
struct ContextExplainBody {
    word: Option<String>,
    sentence: Option<String>,
}

async fn context_explain(
    State(state): State<SharedState>,
    headers: HeaderMap,
    Json(body): Json<ContextExplainBody>,
) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
    let word = body.word.unwrap_or_default().trim().to_string();
    let sentence = body.sentence.unwrap_or_default().trim().to_string();
    if word.is_empty() {
        return Err(err(StatusCode::BAD_REQUEST, "Thiếu từ cần giải thích."));
    }

    let api_key = user.api_key;
    if api_key.trim().is_empty() {
        return Err(err(StatusCode::BAD_REQUEST, "Tài khoản chưa cài Groq API Key trên EchoLine."));
    }

    let cache_key = format!("ctxai:v1:{}::{}", word.to_lowercase(), sentence);
    if let Ok(db) = state.db.lock() {
        if let Ok(Some(payload)) = db
            .query_row("SELECT payload FROM lookup_cache WHERE word = ?1", params![cache_key], |r| r.get::<_, String>(0))
            .optional()
        {
            if let Ok(val) = serde_json::from_str::<Value>(&payload) {
                return Ok(Json(val));
            }
        }
    }

    let ctx_part = if sentence.is_empty() {
        String::new()
    } else {
        format!("Context sentence: \"{}\"\n", sentence)
    };
    let prompt = format!(
        "You are an English-Vietnamese tutor for Vietnamese learners.\nTarget word/phrase: \"{}\"\n{}Explain clearly and concisely in everyday Vietnamese.\nReturn JSON only:\n- \"explanation\": 1-2 short sentences explaining the exact nuance/usage of \"{}\" in this context (or generally if no context)\n- \"sentenceTranslation\": natural Vietnamese translation of the context sentence (empty string if no context)\n- \"examples\": array of 2 short objects {{\"en\": \"...\", \"vi\": \"...\"}} showing natural usage of \"{}\"",
        word, ctx_part, word, word
    );

    let result = if is_groq_key(&api_key) {
        call_groq_json(&state.http, &api_key, &prompt, GROQ_TRANSLATE_MODELS, 15)
            .await
            .map_err(|e| err(StatusCode::BAD_GATEWAY, format!("Lỗi gọi Groq API: {}", e)))?
    } else {
        return Err(err(StatusCode::BAD_REQUEST, "Chế độ AI giải thích ngữ cảnh yêu cầu Groq API Key (gsk_...)."));
    };

    if let Ok(db) = state.db.lock() {
        let _ = db.execute(
            "INSERT INTO lookup_cache (word, payload) VALUES (?1, ?2) ON CONFLICT(word) DO UPDATE SET payload = excluded.payload",
            params![cache_key, result.to_string()],
        );
    }

    Ok(Json(result))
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
        "source": r.get::<_, String>(22)?,
        "cefr_level": r.get::<_, Option<String>>(23)?,
    }))
}

const VOCAB_SELECT: &str = "SELECT v.id, v.user_id, v.word, v.phonetic, v.part_of_speech, v.meaning, v.vi_meaning, v.audio_url, v.example_sentence, v.video_id, v.timestamp_start, v.timestamp_end, v.status, v.box, v.interval_days, v.ease_factor, v.last_reviewed, v.next_review, v.repetition_count, v.created_at, vid.title AS video_title, vid.youtube_id AS youtube_id, v.source, wb.level AS cefr_level FROM vocab_items v LEFT JOIN videos vid ON vid.id = v.video_id LEFT JOIN word_bank wb ON lower(wb.word) = lower(v.word)";

async fn review_vocab(State(state): State<SharedState>, headers: HeaderMap) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
    let now_iso = Utc::now().to_rfc3339();
    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;

    let mut due_stmt = db
        .prepare(&format!(
            "{} WHERE v.user_id = ?1 AND v.next_review IS NOT NULL AND v.next_review <= ?2 AND v.status != 'mastered' ORDER BY v.next_review ASC LIMIT 20",
            VOCAB_SELECT
        ))
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let due_items: Vec<Value> = due_stmt
        .query_map(params![user.id, now_iso], row_to_vocab)
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .filter_map(Result::ok)
        .collect();

    let remaining = 15_usize.saturating_sub(due_items.len());
    let new_limit = if due_items.len() < 15 { remaining.max(5).min(10) } else { 0 };

    let mut new_items = Vec::new();
    if new_limit > 0 {
        let target_rank = crate::placement::get_user_target_rank(&db, &user.id);
        let mut new_stmt = db
            .prepare(&format!(
                "{} WHERE v.user_id = ?1 AND v.status = 'new' AND v.next_review IS NULL
                 ORDER BY
                   CASE
                     WHEN wb.level IS NULL THEN 2
                     WHEN (CASE upper(wb.level) WHEN 'A1' THEN 1 WHEN 'A2' THEN 2 WHEN 'B1' THEN 3 WHEN 'B2' THEN 4 WHEN 'C1' THEN 5 WHEN 'C2' THEN 6 ELSE 9 END)
                          BETWEEN ?2 AND ?2 + 1 THEN 0
                     WHEN (CASE upper(wb.level) WHEN 'A1' THEN 1 WHEN 'A2' THEN 2 WHEN 'B1' THEN 3 WHEN 'B2' THEN 4 WHEN 'C1' THEN 5 WHEN 'C2' THEN 6 ELSE 9 END)
                          < ?2 THEN 1
                     ELSE 3
                   END ASC,
                   v.created_at DESC,
                   v.id DESC
                 LIMIT ?3",
                VOCAB_SELECT
            ))
            .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        new_items = new_stmt
            .query_map(params![user.id, target_rank, new_limit as i64], row_to_vocab)
            .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
            .filter_map(Result::ok)
            .collect();
    }

    let (due_count, new_count): (i64, i64) = db
        .query_row(
            "SELECT
               COALESCE(SUM(CASE WHEN next_review IS NOT NULL AND next_review <= ?1 AND status != 'mastered' THEN 1 ELSE 0 END), 0),
               COALESCE(SUM(CASE WHEN status = 'new' AND next_review IS NULL THEN 1 ELSE 0 END), 0)
             FROM vocab_items WHERE user_id = ?2",
            params![now_iso, user.id],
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
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
    let status = q.get("status").map(String::as_str).unwrap_or("");
    let search = q.get("q").map(|s| s.trim().to_lowercase()).unwrap_or_default();
    let valid_status = matches!(status, "new" | "learning" | "mastered");
    let limit = q
        .get("limit")
        .and_then(|s| s.parse::<i64>().ok())
        .map(|n| n.clamp(1, 200));
    let offset = q
        .get("offset")
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(0)
        .max(0);

    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    let mut where_sql = String::from(" WHERE v.user_id = ?1");
    let mut args: Vec<String> = vec![user.id];
    if valid_status {
        args.push(status.to_string());
        where_sql.push_str(&format!(" AND v.status = ?{}", args.len()));
    }
    if !search.is_empty() {
        args.push(format!("%{}%", search));
        let idx = args.len();
        where_sql.push_str(&format!(
            " AND (LOWER(v.word) LIKE ?{idx} OR LOWER(v.meaning) LIKE ?{idx} OR LOWER(v.vi_meaning) LIKE ?{idx})"
        ));
    }

    let params_ref: Vec<&dyn rusqlite::ToSql> = args.iter().map(|s| s as &dyn rusqlite::ToSql).collect();
    let total: i64 = db
        .query_row(
            &format!("SELECT COUNT(*) FROM vocab_items v{}", where_sql),
            params_ref.as_slice(),
            |r| r.get(0),
        )
        .unwrap_or(0);

    let mut sql = format!("{}{} ORDER BY v.created_at DESC, v.id DESC", VOCAB_SELECT, where_sql);
    let mut query_args: Vec<Box<dyn rusqlite::ToSql>> = args
        .iter()
        .map(|s| Box::new(s.clone()) as Box<dyn rusqlite::ToSql>)
        .collect();
    if let Some(lim) = limit {
        query_args.push(Box::new(lim));
        let lim_idx = query_args.len();
        query_args.push(Box::new(offset));
        let off_idx = query_args.len();
        sql.push_str(&format!(" LIMIT ?{} OFFSET ?{}", lim_idx, off_idx));
    }

    let mut stmt = db.prepare(&sql).map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let query_refs: Vec<&dyn rusqlite::ToSql> = query_args.iter().map(|b| b.as_ref()).collect();
    let items: Vec<Value> = stmt
        .query_map(query_refs.as_slice(), row_to_vocab)
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .filter_map(Result::ok)
        .collect();
    let has_more = limit.is_some() && (offset + items.len() as i64) < total;
    Ok(Json(json!({ "items": items, "total": total, "hasMore": has_more })))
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
    headers: HeaderMap,
    Json(body): Json<SaveVocabBody>,
) -> Result<(StatusCode, Json<Value>), ApiErr> {
    let user = require_user(&state, &headers)?;
    let word = body.word.unwrap_or_default().trim().to_lowercase();
    if word.is_empty() {
        return Err(err(StatusCode::BAD_REQUEST, "Thiếu từ vựng."));
    }
    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    db.execute(
        "INSERT INTO vocab_items (user_id, word, phonetic, part_of_speech, meaning, vi_meaning, audio_url, example_sentence, video_id, timestamp_start, timestamp_end)
         VALUES (?11, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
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
            body.timestamp_end,
            user.id
        ],
    )
    .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let item = db
        .query_row(
            &format!("{} WHERE v.user_id = ?1 AND v.word = ?2", VOCAB_SELECT),
            params![user.id, word],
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
    headers: HeaderMap,
    Path(id): Path<i64>,
    Json(body): Json<ReviewBody>,
) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
    if id <= 0 {
        return Err(err(StatusCode::BAD_REQUEST, "ID không hợp lệ."));
    }
    let rating = body.rating.unwrap_or_default();
    if !matches!(rating.as_str(), "again" | "hard" | "good" | "easy") {
        return Err(err(StatusCode::BAD_REQUEST, "Đánh giá phải là again, hard, good hoặc easy."));
    }

    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    let current = db
        .query_row(
            "SELECT status, box, interval_days, ease_factor, repetition_count FROM vocab_items WHERE id = ?1 AND user_id = ?2",
            params![id, user.id],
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
        "UPDATE vocab_items SET status = ?1, box = ?2, interval_days = ?3, ease_factor = ?4, repetition_count = ?5, last_reviewed = ?6, next_review = ?7 WHERE id = ?8 AND user_id = ?9",
        params![
            updated.status,
            updated.box_num,
            updated.interval_days,
            updated.ease_factor,
            updated.repetition_count,
            updated.last_reviewed,
            updated.next_review,
            id,
            user.id
        ],
    )
    .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let item = db
        .query_row(&format!("{} WHERE v.id = ?1 AND v.user_id = ?2", VOCAB_SELECT), params![id, user.id], row_to_vocab)
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(json!({ "item": item })))
}

#[derive(Deserialize)]
struct PatchVocabBody {
    status: Option<String>,
}

async fn patch_vocab(
    State(state): State<SharedState>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    Json(body): Json<PatchVocabBody>,
) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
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
            "UPDATE vocab_items SET status = 'new', box = 1, interval_days = 0, next_review = NULL WHERE id = ?1 AND user_id = ?2",
            params![id, user.id],
        ),
        "learning" => db.execute(
            "UPDATE vocab_items SET status = 'learning', next_review = COALESCE(next_review, ?1) WHERE id = ?2 AND user_id = ?3",
            params![Utc::now().to_rfc3339(), id, user.id],
        ),
        _ => db.execute(
            "UPDATE vocab_items SET status = 'mastered' WHERE id = ?1 AND user_id = ?2",
            params![id, user.id],
        ),
    }
    .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    if changes == 0 {
        return Err(err(StatusCode::NOT_FOUND, "Không tìm thấy từ vựng."));
    }
    let item = db
        .query_row(&format!("{} WHERE v.id = ?1 AND v.user_id = ?2", VOCAB_SELECT), params![id, user.id], row_to_vocab)
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(json!({ "item": item })))
}

async fn delete_vocab(State(state): State<SharedState>, headers: HeaderMap, Path(id): Path<i64>) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
    if id <= 0 {
        return Err(err(StatusCode::BAD_REQUEST, "ID không hợp lệ."));
    }
    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    let changes = db
        .execute("DELETE FROM vocab_items WHERE id = ?1 AND user_id = ?2", params![id, user.id])
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    if changes == 0 {
        return Err(err(StatusCode::NOT_FOUND, "Không tìm thấy từ vựng."));
    }
    Ok(Json(json!({ "deleted": true })))
}

async fn list_word_bank(
    State(state): State<SharedState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
    let tier = q.get("tier").map(|s| s.trim()).unwrap_or("");
    let level = q.get("level").map(|s| s.trim().to_ascii_uppercase()).unwrap_or_default();
    let status = q.get("status").map(|s| s.trim()).unwrap_or("all");
    let search = q.get("search").map(|s| s.trim().to_lowercase()).unwrap_or_default();
    let page = q.get("page").and_then(|s| s.parse::<i64>().ok()).unwrap_or(1).max(1);
    let limit = q.get("limit").and_then(|s| s.parse::<i64>().ok()).unwrap_or(25).clamp(1, 100);
    let offset = (page - 1) * limit;

    let mut where_sql = String::from(" WHERE 1=1");
    let mut vals: Vec<rusqlite::types::Value> = vec![rusqlite::types::Value::Text(user.id.clone())];

    if !tier.is_empty() && tier != "all" {
        vals.push(rusqlite::types::Value::Text(tier.to_string()));
        where_sql.push_str(&format!(" AND wb.tier = ?{}", vals.len()));
    }
    if !level.is_empty() && level != "ALL" && level != "RECOMMENDED" {
        vals.push(rusqlite::types::Value::Text(level.clone()));
        where_sql.push_str(&format!(" AND wb.level = ?{}", vals.len()));
    }
    if !search.is_empty() {
        vals.push(rusqlite::types::Value::Text(format!("%{}%", search)));
        where_sql.push_str(&format!(" AND lower(wb.word) LIKE ?{}", vals.len()));
    }
    match status {
        "unlearned" => where_sql.push_str(" AND vi.id IS NULL"),
        "learning" => where_sql.push_str(" AND vi.status IN ('new', 'learning')"),
        "mastered" => where_sql.push_str(" AND vi.status = 'mastered'"),
        _ => {}
    }

    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    let count_sql = format!(
        "SELECT COUNT(*) FROM word_bank wb LEFT JOIN vocab_items vi ON vi.user_id = ?1 AND lower(vi.word) = lower(wb.word){}",
        where_sql
    );
    let refs_count: Vec<&dyn rusqlite::ToSql> = vals.iter().map(|v| v as &dyn rusqlite::ToSql).collect();
    let total: i64 = db
        .query_row(&count_sql, refs_count.as_slice(), |r| r.get(0))
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut page_vals = vals;
    let order_sql = if level == "RECOMMENDED" {
        let target_rank = crate::placement::get_user_target_rank(&db, &user.id);
        page_vals.push(rusqlite::types::Value::Integer(target_rank));
        let rank_idx = page_vals.len();
        // Match real lookup_cache key prefixes (deep:v1:, dict:v2:, gemini:v6:<word>::*)
        format!(
            "CASE
               WHEN (CASE upper(wb.level) WHEN 'A1' THEN 1 WHEN 'A2' THEN 2 WHEN 'B1' THEN 3 WHEN 'B2' THEN 4 WHEN 'C1' THEN 5 WHEN 'C2' THEN 6 ELSE 7 END) >= ?{r}
                 THEN (CASE upper(wb.level) WHEN 'A1' THEN 1 WHEN 'A2' THEN 2 WHEN 'B1' THEN 3 WHEN 'B2' THEN 4 WHEN 'C1' THEN 5 WHEN 'C2' THEN 6 ELSE 7 END) - ?{r}
               ELSE 10 + (?{r} - (CASE upper(wb.level) WHEN 'A1' THEN 1 WHEN 'A2' THEN 2 WHEN 'B1' THEN 3 WHEN 'B2' THEN 4 WHEN 'C1' THEN 5 WHEN 'C2' THEN 6 ELSE 7 END))
             END ASC,
             CASE
               WHEN EXISTS (
                 SELECT 1 FROM lookup_cache lc
                 WHERE lc.word = 'deep:v1:' || lower(wb.word)
                    OR lc.word = 'dict:v2:' || lower(wb.word)
                    OR (lc.word >= 'gemini:v6:' || lower(wb.word) || '::'
                        AND lc.word < 'gemini:v6:' || lower(wb.word) || ':;')
               ) THEN 0
               ELSE 1
             END ASC,
             ((wb.id * 2654435761) & 2147483647) ASC",
            r = rank_idx
        )
    } else {
        "CASE wb.level WHEN 'A1' THEN 1 WHEN 'A2' THEN 2 WHEN 'B1' THEN 3 WHEN 'B2' THEN 4 WHEN 'C1' THEN 5 ELSE 6 END ASC, lower(wb.word) ASC".to_string()
    };
    page_vals.push(rusqlite::types::Value::Integer(limit));
    let lim_idx = page_vals.len();
    page_vals.push(rusqlite::types::Value::Integer(offset));
    let off_idx = page_vals.len();

    let query_sql = format!(
        "SELECT wb.id, wb.word, wb.pos, wb.level, wb.tier,
                CASE WHEN vi.id IS NULL THEN 'unlearned' WHEN vi.status = 'mastered' THEN 'mastered' ELSE 'learning' END AS learn_status,
                EXISTS(SELECT 1 FROM lookup_cache lc WHERE lc.word = 'deep:v1:' || lower(wb.word)) AS is_cached
         FROM word_bank wb
         LEFT JOIN vocab_items vi ON vi.user_id = ?1 AND lower(vi.word) = lower(wb.word){}
         ORDER BY {}
         LIMIT ?{} OFFSET ?{}",
        where_sql, order_sql, lim_idx, off_idx
    );
    let refs_page: Vec<&dyn rusqlite::ToSql> = page_vals.iter().map(|v| v as &dyn rusqlite::ToSql).collect();
    let mut stmt = db
        .prepare(&query_sql)
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let items: Vec<Value> = stmt
        .query_map(refs_page.as_slice(), |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "word": r.get::<_, String>(1)?,
                "pos": r.get::<_, String>(2)?,
                "level": r.get::<_, String>(3)?,
                "tier": r.get::<_, String>(4)?,
                "status": r.get::<_, String>(5)?,
                "cached": r.get::<_, i64>(6)? != 0,
            }))
        })
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .filter_map(Result::ok)
        .collect();

    Ok(Json(json!({
        "items": items,
        "total": total,
        "page": page,
        "limit": limit,
        "hasMore": offset + (items.len() as i64) < total,
    })))
}

async fn word_bank_stats(State(state): State<SharedState>, headers: HeaderMap) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    let mut stmt = db
        .prepare(
            "SELECT wb.tier, wb.level, COUNT(*) AS total,
                    SUM(CASE WHEN vi.status IN ('new', 'learning') THEN 1 ELSE 0 END) AS learning,
                    SUM(CASE WHEN vi.status = 'mastered' THEN 1 ELSE 0 END) AS mastered
             FROM word_bank wb
             LEFT JOIN vocab_items vi ON vi.user_id = ?1 AND lower(vi.word) = lower(wb.word)
             GROUP BY wb.tier, wb.level",
        )
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut tiers = serde_json::Map::new();
    let rows = stmt
        .query_map(params![user.id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, i64>(4)?,
            ))
        })
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    for row in rows.flatten() {
        let (tier, level, total, learning, mastered) = row;
        let entry = tiers.entry(tier).or_insert_with(|| {
            json!({ "total": 0, "learning": 0, "mastered": 0, "levels": {} })
        });
        if let Some(obj) = entry.as_object_mut() {
            let t_total = obj.get("total").and_then(|v| v.as_i64()).unwrap_or(0) + total;
            let t_learn = obj.get("learning").and_then(|v| v.as_i64()).unwrap_or(0) + learning;
            let t_mast = obj.get("mastered").and_then(|v| v.as_i64()).unwrap_or(0) + mastered;
            obj.insert("total".into(), json!(t_total));
            obj.insert("learning".into(), json!(t_learn));
            obj.insert("mastered".into(), json!(t_mast));
            if let Some(lvls) = obj.get_mut("levels").and_then(|v| v.as_object_mut()) {
                lvls.insert(level, json!({ "total": total, "learning": learning, "mastered": mastered }));
            }
        }
    }

    let limit: i64 = db
        .query_row("SELECT daily_word_limit FROM users WHERE id = ?1", params![user.id], |r| r.get(0))
        .unwrap_or(15)
        .clamp(1, 200);
    let used: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM vocab_items
             WHERE user_id = ?1 AND source = 'word_bank' AND status != 'mastered'
               AND date(created_at, 'localtime') = date('now', 'localtime')",
            params![user.id],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let remaining = (limit - used).max(0);

    Ok(Json(json!({
        "tiers": tiers,
        "daily": { "limit": limit, "used": used, "remaining": remaining }
    })))
}

#[derive(Deserialize)]
struct DailyLimitBody {
    limit: Option<i64>,
}

async fn set_word_bank_daily_limit(
    State(state): State<SharedState>,
    headers: HeaderMap,
    Json(body): Json<DailyLimitBody>,
) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
    let limit = body.limit.unwrap_or(15).clamp(1, 200);
    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    db.execute(
        "UPDATE users SET daily_word_limit = ?1 WHERE id = ?2",
        params![limit, user.id],
    )
    .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(json!({ "limit": limit })))
}

async fn get_daily_quests(State(state): State<SharedState>, headers: HeaderMap) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;

    let word_limit: i64 = db
        .query_row("SELECT daily_word_limit FROM users WHERE id = ?1", params![user.id], |r| r.get(0))
        .unwrap_or(15)
        .clamp(1, 200);
    let new_words_done: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM vocab_items
             WHERE user_id = ?1 AND source = 'word_bank' AND status != 'mastered'
               AND date(created_at, 'localtime') = date('now', 'localtime')",
            params![user.id],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let reviews_done: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM vocab_items
             WHERE user_id = ?1 AND last_reviewed IS NOT NULL
               AND date(last_reviewed, 'localtime') = date('now', 'localtime')",
            params![user.id],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let practice_done: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM practice_progress
             WHERE user_id = ?1 AND date(updated_at, 'localtime') = date('now', 'localtime')",
            params![user.id],
            |r| r.get(0),
        )
        .unwrap_or(0);

    let mut stmt = db
        .prepare(
            "SELECT DISTINCT day FROM (
                SELECT date(created_at, 'localtime') AS day FROM vocab_items WHERE user_id = ?1
                UNION
                SELECT date(last_reviewed, 'localtime') AS day FROM vocab_items WHERE user_id = ?1 AND last_reviewed IS NOT NULL
                UNION
                SELECT date(updated_at, 'localtime') AS day FROM practice_progress WHERE user_id = ?1
                UNION
                SELECT date(created_at, 'localtime') AS day FROM reading_articles WHERE user_id = ?1
            ) WHERE day IS NOT NULL ORDER BY day DESC LIMIT 365",
        )
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let days: Vec<String> = stmt
        .query_map(params![user.id], |r| r.get::<_, String>(0))
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .filter_map(Result::ok)
        .collect();

    let today = chrono::Local::now().date_naive();
    let mut streak = 0_i64;
    let mut expected = today;
    for (idx, d_str) in days.iter().enumerate() {
        let Ok(d) = chrono::NaiveDate::parse_from_str(d_str, "%Y-%m-%d") else { continue };
        if idx == 0 && d == today - chrono::Duration::days(1) {
            expected = d;
        }
        if d == expected {
            streak += 1;
            expected -= chrono::Duration::days(1);
        } else if d < expected {
            break;
        }
    }

    Ok(Json(json!({
        "streak": streak,
        "quests": {
            "newWords": { "done": new_words_done, "target": word_limit },
            "reviews": { "done": reviews_done, "target": 10 },
            "practice": { "done": practice_done, "target": 5 },
        }
    })))
}

async fn list_readings(State(state): State<SharedState>, headers: HeaderMap) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    let mut stmt = db
        .prepare(
            "SELECT id, title, level, content, target_words, created_at
             FROM reading_articles WHERE user_id = ?1 ORDER BY id DESC LIMIT 30",
        )
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let items: Vec<Value> = stmt
        .query_map(params![user.id], |r| {
            let tw_raw: String = r.get(4)?;
            let tw: Value = serde_json::from_str(&tw_raw).unwrap_or_else(|_| json!([]));
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "title": r.get::<_, String>(1)?,
                "level": r.get::<_, String>(2)?,
                "content": r.get::<_, String>(3)?,
                "targetWords": tw,
                "created_at": r.get::<_, String>(5)?,
            }))
        })
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .filter_map(Result::ok)
        .collect();
    Ok(Json(json!({ "items": items })))
}

#[derive(Deserialize)]
struct CreateReadingBody {
    title: Option<String>,
    level: Option<String>,
    content: Option<String>,
}

async fn create_reading(
    State(state): State<SharedState>,
    headers: HeaderMap,
    Json(body): Json<CreateReadingBody>,
) -> Result<(StatusCode, Json<Value>), ApiErr> {
    let user = require_user(&state, &headers)?;
    let content = body.content.unwrap_or_default().trim().to_string();
    if content.is_empty() {
        return Err(err(StatusCode::BAD_REQUEST, "Vui lòng nhập nội dung bài đọc."));
    }
    let title = body
        .title
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Bài đọc cá nhân".to_string());
    let level = body
        .level
        .map(|s| s.trim().to_ascii_uppercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "B1".to_string());

    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    db.execute(
        "INSERT INTO reading_articles (user_id, title, level, content, target_words) VALUES (?1, ?2, ?3, ?4, '[]')",
        params![user.id, title, level, content],
    )
    .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let id = db.last_insert_rowid();
    Ok((
        StatusCode::CREATED,
        Json(json!({ "item": { "id": id, "title": title, "level": level, "content": content, "targetWords": [] } })),
    ))
}

#[derive(Deserialize, Default)]
struct GenerateReadingBody {
    level: Option<String>,
}

async fn generate_reading(
    State(state): State<SharedState>,
    headers: HeaderMap,
    body: Option<Json<GenerateReadingBody>>,
) -> Result<(StatusCode, Json<Value>), ApiErr> {
    let user = require_user(&state, &headers)?;
    if !is_groq_key(&user.api_key) {
        return Err(err(StatusCode::BAD_REQUEST, "Cần nhập Groq API Key (gsk_...) trong Cài đặt để tạo bài đọc."));
    }

    let raw_level = body
        .and_then(|Json(b)| b.level)
        .unwrap_or_default()
        .trim()
        .to_ascii_uppercase();

    let (target_level, words): (String, Vec<String>) = {
        let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        let target_level = match raw_level.as_str() {
            "A1" | "A2" | "B1" | "B2" | "C1" | "C2" => raw_level,
            _ => {
                let rank = crate::placement::get_user_target_rank(&db, &user.id);
                crate::placement::CefrLevel::from_u8(rank as u8).as_str().to_string()
            }
        };

        let mut recent_words: std::collections::HashSet<String> = std::collections::HashSet::new();
        if let Ok(mut rstmt) = db.prepare(
            "SELECT target_words FROM reading_articles WHERE user_id = ?1 ORDER BY id DESC LIMIT 5",
        ) {
            if let Ok(rows) = rstmt.query_map(params![user.id], |r| r.get::<_, String>(0)) {
                for raw in rows.flatten() {
                    if let Ok(arr) = serde_json::from_str::<Vec<String>>(&raw) {
                        for w in arr {
                            let lw = w.trim().to_ascii_lowercase();
                            if !lw.is_empty() {
                                recent_words.insert(lw);
                            }
                        }
                    }
                }
            }
        }

        let mut list: Vec<String> = Vec::new();
        let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();

        let mut all_vocab: Vec<String> = Vec::new();
        if let Ok(mut stmt) = db.prepare(
            "SELECT word FROM vocab_items WHERE user_id = ?1 AND status != 'mastered' ORDER BY RANDOM() LIMIT 60",
        ) {
            if let Ok(rows) = stmt.query_map(params![user.id], |r| r.get::<_, String>(0)) {
                all_vocab = rows.filter_map(Result::ok).collect();
            }
        }

        // 1. Prefer unmastered vocab not used in the last 5 reading articles.
        for w in &all_vocab {
            let lw = w.trim().to_ascii_lowercase();
            if !lw.is_empty() && !recent_words.contains(&lw) && seen.insert(lw) {
                list.push(w.clone());
                if list.len() >= 8 {
                    break;
                }
            }
        }
        // 2. Backfill from any remaining unmastered vocab_items if < 8.
        if list.len() < 8 {
            for w in &all_vocab {
                let lw = w.trim().to_ascii_lowercase();
                if !lw.is_empty() && seen.insert(lw) {
                    list.push(w.clone());
                    if list.len() >= 8 {
                        break;
                    }
                }
            }
        }
        // 3. Backfill from word_bank at target CEFR level (excluding mastered words).
        if list.len() < 8 {
            let wb_level = if target_level == "C2" { "C1" } else { target_level.as_str() };
            if let Ok(mut wb_stmt) = db.prepare(
                "SELECT wb.word FROM word_bank wb
                 LEFT JOIN vocab_items vi ON vi.user_id = ?1 AND lower(vi.word) = lower(wb.word)
                 WHERE wb.level = ?2 AND (vi.id IS NULL OR vi.status != 'mastered')
                 ORDER BY RANDOM() LIMIT 24",
            ) {
                if let Ok(rows) = wb_stmt.query_map(params![user.id, wb_level], |r| r.get::<_, String>(0)) {
                    for w in rows.flatten() {
                        let lw = w.trim().to_ascii_lowercase();
                        if !lw.is_empty() && seen.insert(lw) {
                            list.push(w);
                            if list.len() >= 8 {
                                break;
                            }
                        }
                    }
                }
            }
        }

        (target_level, list)
    };

    let (word_count, style_note) = match target_level.as_str() {
        "A1" => ("70-100", "very simple A1 beginner English: short sentences (6-10 words), basic present/past tense, only everyday vocabulary around the target words"),
        "A2" => ("90-120", "simple A2 elementary English: short clear sentences (8-12 words), common grammar, easy everyday vocabulary; avoid complex idioms or C1/C2 words"),
        "B1" => ("120-150", "clear B1 intermediate English: natural everyday prose with moderate sentence variety and accessible vocabulary"),
        "B2" => ("140-180", "natural B2 upper-intermediate English: varied sentence structures, clear arguments or storytelling, useful collocations"),
        "C1" => ("160-200", "refined C1 advanced English: sophisticated cohesion, nuanced expressions, and rich natural phrasing"),
        _ => ("170-220", "polished C2 proficient English: nuanced tone, advanced idioms/structures, publication-quality style"),
    };

    let prompt = format!(
        "Write an engaging short English reading passage ({} words, strictly CEFR {} level) using {}.\nNaturally weave in these target words: {}.\nReturn strictly valid JSON: {{\"title\": \"Short engaging title\", \"level\": \"{}\", \"content\": \"The full passage in 2-3 short paragraphs.\"}}",
        word_count,
        target_level,
        style_note,
        words.join(", "),
        target_level
    );
    let val = call_groq_json(&state.http, &user.api_key, &prompt, GROQ_TRANSLATE_MODELS, 25)
        .await
        .map_err(|e| err(StatusCode::BAD_GATEWAY, format!("Không tạo được bài đọc: {}", e)))?;

    let title = val.get("title").and_then(|v| v.as_str()).unwrap_or("AI Reading Practice").trim().to_string();
    let level = target_level;
    let content = val.get("content").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    if content.is_empty() {
        return Err(err(StatusCode::BAD_GATEWAY, "AI trả về nội dung trống."));
    }

    let tw_json = serde_json::to_string(&words).unwrap_or_else(|_| "[]".to_string());
    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    db.execute(
        "INSERT INTO reading_articles (user_id, title, level, content, target_words) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![user.id, title, level, content, tw_json],
    )
    .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let id = db.last_insert_rowid();
    Ok((
        StatusCode::CREATED,
        Json(json!({ "item": { "id": id, "title": title, "level": level, "content": content, "targetWords": words } })),
    ))
}

use crate::tts::{reading_audio_path, split_tts_chunks, synthesize_groq_wav};

async fn get_reading_audio(
    State(state): State<SharedState>,
    headers: HeaderMap,
    Path(id): Path<i64>,
) -> Result<Response, ApiErr> {
    let user = require_user(&state, &headers)?;
    let content: String = {
        let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        db.query_row(
            "SELECT content FROM reading_articles WHERE id = ?1 AND user_id = ?2",
            params![id, user.id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or_else(|| err(StatusCode::NOT_FOUND, "Không tìm thấy bài đọc."))?
    };

    let wav_path = reading_audio_path(id, "wav");
    if let Ok(bytes) = std::fs::read(&wav_path) {
        if !bytes.is_empty() {
            return Ok((
                [
                    (header::CONTENT_TYPE, "audio/wav"),
                    (header::CACHE_CONTROL, "private, max-age=86400"),
                    (header::HeaderName::from_static("x-tts-engine"), "groq"),
                ],
                bytes,
            )
                .into_response());
        }
    }

    let mp3_path = reading_audio_path(id, "mp3");
    if let Ok(bytes) = std::fs::read(&mp3_path) {
        if !bytes.is_empty() {
            return Ok((
                [
                    (header::CONTENT_TYPE, "audio/mpeg"),
                    (header::CACHE_CONTROL, "private, max-age=86400"),
                    (header::HeaderName::from_static("x-tts-engine"), "google"),
                ],
                bytes,
            )
                .into_response());
        }
    }

    let chunks = split_tts_chunks(&content, 175);
    if chunks.is_empty() {
        return Err(err(StatusCode::BAD_REQUEST, "Bài đọc trống."));
    }

    // Prefer Groq Orpheus TTS when the account has a Groq API key
    if is_groq_key(&user.api_key) {
        if let Some(wav_bytes) = synthesize_groq_wav(&state.http, &user.api_key, &chunks).await {
            if let Some(parent) = wav_path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let _ = std::fs::write(&wav_path, &wav_bytes);
            return Ok((
                [
                    (header::CONTENT_TYPE, "audio/wav"),
                    (header::CACHE_CONTROL, "private, max-age=86400"),
                    (header::HeaderName::from_static("x-tts-engine"), "groq"),
                ],
                wav_bytes,
            )
                .into_response());
        }
    }

    let ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    let mut combined: Vec<u8> = Vec::new();
    for chunk in chunks {
        let url = format!(
            "https://translate.google.com/translate_tts?ie=UTF-8&q={}&tl=en&client=tw-ob",
            urlencoding::encode(&chunk)
        );
        let res = state
            .http
            .get(url)
            .header("User-Agent", ua)
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .map_err(|e| err(StatusCode::BAD_GATEWAY, format!("Không tạo được audio: {}", e)))?;
        if !res.status().is_success() {
            return Err(err(StatusCode::BAD_GATEWAY, format!("TTS lỗi HTTP {}", res.status())));
        }
        let bytes = res
            .bytes()
            .await
            .map_err(|e| err(StatusCode::BAD_GATEWAY, format!("Lỗi tải audio: {}", e)))?;
        combined.extend_from_slice(&bytes);
    }

    if combined.is_empty() {
        return Err(err(StatusCode::BAD_GATEWAY, "Không nhận được dữ liệu âm thanh."));
    }

    if let Some(parent) = mp3_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(&mp3_path, &combined);

    Ok((
        [
            (header::CONTENT_TYPE, "audio/mpeg"),
            (header::CACHE_CONTROL, "private, max-age=86400"),
            (header::HeaderName::from_static("x-tts-engine"), "google"),
        ],
        combined,
    )
        .into_response())
}

async fn delete_reading(State(state): State<SharedState>, headers: HeaderMap, Path(id): Path<i64>) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    let changes = db
        .execute("DELETE FROM reading_articles WHERE id = ?1 AND user_id = ?2", params![id, user.id])
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    if changes == 0 {
        return Err(err(StatusCode::NOT_FOUND, "Không tìm thấy bài đọc."));
    }
    let _ = std::fs::remove_file(reading_audio_path(id, "wav"));
    let _ = std::fs::remove_file(reading_audio_path(id, "mp3"));
    Ok(Json(json!({ "deleted": true })))
}

async fn get_word_bank_detail(
    State(state): State<SharedState>,
    headers: HeaderMap,
    Path(raw_word): Path<String>,
) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
    let Some(term) = normalize_deep_term(&raw_word) else {
        return Err(err(StatusCode::BAD_REQUEST, "Từ vựng không hợp lệ."));
    };

    let meta = {
        let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        db.query_row(
            "SELECT wb.word, wb.pos, wb.level, wb.tier,
                    CASE WHEN vi.id IS NULL THEN 'unlearned' WHEN vi.status = 'mastered' THEN 'mastered' ELSE 'learning' END
             FROM word_bank wb
             LEFT JOIN vocab_items vi ON vi.user_id = ?1 AND lower(vi.word) = lower(wb.word)
             WHERE lower(wb.word) = ?2",
            params![user.id, term],
            |r| {
                Ok(json!({
                    "word": r.get::<_, String>(0)?,
                    "pos": r.get::<_, String>(1)?,
                    "level": r.get::<_, String>(2)?,
                    "tier": r.get::<_, String>(3)?,
                    "status": r.get::<_, String>(4)?,
                }))
            },
        )
        .optional()
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .unwrap_or_else(|| json!({ "word": term, "pos": "", "level": "", "tier": "", "status": "unlearned" }))
    };

    let (cached, parsed) = lookup_deep_term(&state, &user.api_key, &term).await?;
    Ok(Json(json!({
        "ok": true,
        "cached": cached,
        "meta": meta,
        "result": parsed,
    })))
}

#[derive(Deserialize)]
struct FromBankBody {
    word: Option<String>,
    status: Option<String>,
    mark_known: Option<bool>,
}

async fn add_vocab_from_bank(
    State(state): State<SharedState>,
    headers: HeaderMap,
    Json(body): Json<FromBankBody>,
) -> Result<(StatusCode, Json<Value>), ApiErr> {
    let user = require_user(&state, &headers)?;
    let word = body.word.unwrap_or_default().trim().to_lowercase();
    if word.is_empty() {
        return Err(err(StatusCode::BAD_REQUEST, "Thiếu từ vựng."));
    }

    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    let cache_payload: Option<String> = db
        .query_row(
            "SELECT payload FROM lookup_cache
             WHERE word = ?1 OR word = ?2 OR (word >= ?3 AND word < ?4)
             ORDER BY CASE WHEN word = ?1 THEN 0 WHEN word = ?2 THEN 1 ELSE 2 END
             LIMIT 1",
            params![
                format!("deep:v1:{}", word),
                format!("dict:v2:{}", word),
                format!("gemini:v6:{}::", word),
                format!("gemini:v6:{}:;", word),
            ],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let wb_pos: String = db
        .query_row("SELECT pos FROM word_bank WHERE lower(word) = ?1", params![word], |r| r.get(0))
        .optional()
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .unwrap_or_default();

    let parsed = cache_payload
        .as_deref()
        .and_then(|s| serde_json::from_str::<Value>(s).ok())
        .unwrap_or(Value::Null);

    let phonetic = parsed
        .get("ipa")
        .or_else(|| parsed.get("phonetic"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let pos = parsed
        .get("pos")
        .or_else(|| parsed.get("partOfSpeech"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(&wb_pos)
        .to_string();
    let meaning = parsed
        .get("definition")
        .and_then(|v| v.as_str())
        .or_else(|| {
            parsed
                .get("definitions")
                .and_then(|v| v.as_array())
                .and_then(|arr| arr.first())
                .and_then(|d| d.get("definition"))
                .and_then(|v| v.as_str())
        })
        .unwrap_or("")
        .to_string();
    let vi_meaning = parsed
        .get("meaning")
        .or_else(|| parsed.get("viMeaning"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let example = parsed
        .get("samples")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.first())
        .and_then(|s| s.get("sentence"))
        .and_then(|v| v.as_str())
        .or_else(|| {
            parsed
                .get("definitions")
                .and_then(|v| v.as_array())
                .and_then(|arr| arr.first())
                .and_then(|d| d.get("example"))
                .and_then(|v| v.as_str())
        })
        .or_else(|| {
            parsed
                .get("usage")
                .and_then(|v| v.as_array())
                .and_then(|arr| arr.iter().find_map(|u| u.get("sentence").and_then(|s| s.as_str()).filter(|s| !s.is_empty())))
        })
        .unwrap_or("")
        .to_string();

    let target_status = if body.mark_known.unwrap_or(false) || body.status.as_deref() == Some("mastered") {
        "mastered"
    } else {
        "learning"
    };
    let next_review: Option<String> = if target_status == "mastered" {
        None
    } else {
        Some(chrono::Utc::now().to_rfc3339())
    };
    let interval_days: f64 = if target_status == "mastered" { 30.0 } else { 0.0 };
    db.execute(
        "INSERT INTO vocab_items (user_id, word, phonetic, part_of_speech, meaning, vi_meaning, example_sentence, status, interval_days, next_review, source)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'word_bank')
         ON CONFLICT(user_id, word) DO UPDATE SET
           phonetic = CASE WHEN excluded.phonetic != '' THEN excluded.phonetic ELSE vocab_items.phonetic END,
           part_of_speech = CASE WHEN excluded.part_of_speech != '' THEN excluded.part_of_speech ELSE vocab_items.part_of_speech END,
           meaning = CASE WHEN excluded.meaning != '' THEN excluded.meaning ELSE vocab_items.meaning END,
           vi_meaning = CASE WHEN excluded.vi_meaning != '' THEN excluded.vi_meaning ELSE vocab_items.vi_meaning END,
           example_sentence = CASE WHEN excluded.example_sentence != '' THEN excluded.example_sentence ELSE vocab_items.example_sentence END,
           status = CASE WHEN excluded.status = 'mastered' THEN 'mastered' WHEN vocab_items.status = 'new' THEN 'learning' ELSE vocab_items.status END,
           interval_days = CASE WHEN excluded.status = 'mastered' THEN MAX(vocab_items.interval_days, 30.0) ELSE vocab_items.interval_days END,
           next_review = CASE WHEN excluded.status = 'mastered' THEN NULL ELSE COALESCE(vocab_items.next_review, excluded.next_review) END",
        params![user.id, word, phonetic, pos, meaning, vi_meaning, example, target_status, interval_days, next_review],
    )
    .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let item = db
        .query_row(
            &format!("{} WHERE v.user_id = ?1 AND v.word = ?2", VOCAB_SELECT),
            params![user.id, word],
            row_to_vocab,
        )
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok((StatusCode::CREATED, Json(json!({ "item": item }))))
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
    headers: HeaderMap,
    Json(body): Json<ProgressBody>,
) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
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
         VALUES (?6, ?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(user_id, video_id, segment_idx, mode) DO UPDATE SET
           score = CASE WHEN practice_progress.score > excluded.score THEN practice_progress.score ELSE excluded.score END,
           updated_at = excluded.updated_at",
        params![video_id, segment_idx, mode, clamped, now_iso, user.id],
    )
    .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(json!({ "saved": true, "score": clamped })))
}


#[cfg(test)]
mod tests {
    use super::{gemini_generate_urls, gemini_request_body, is_groq_key, normalize_deep_term, parse_semver};

    #[test]
    fn test_parse_semver() {
        assert_eq!(parse_semver("v1.2.3"), Some((1, 2, 3)));
        assert_eq!(parse_semver("1.0.1"), Some((1, 0, 1)));
        assert!(parse_semver("v1.10.0") > parse_semver("v1.2.0"));
        assert!(parse_semver("v1.0.1") > parse_semver("1.0.0"));
        assert!(parse_semver("1.0.0") == parse_semver("v1.0.0"));
    }

    #[test]
    fn test_normalize_deep_term() {
        assert_eq!(normalize_deep_term("  Mitigate "), Some("mitigate".into()));
        assert_eq!(normalize_deep_term("take it easy"), Some("take it easy".into()));
        assert_eq!(normalize_deep_term("one two three four five"), None);
        assert_eq!(normalize_deep_term("1234"), None);
    }

    #[test]
    fn test_gemini_routing_and_thinking_config() {
        let aq_urls = gemini_generate_urls("AQ.testkey", "gemini-2.5-flash");
        assert_eq!(aq_urls.len(), 2);
        assert!(aq_urls[0].starts_with("https://generativelanguage.googleapis.com/"));
        assert!(aq_urls[1].starts_with("https://aiplatform.googleapis.com/"));

        let aiza_urls = gemini_generate_urls("AIzaTest", "gemini-2.5-flash");
        assert_eq!(aiza_urls.len(), 1);
        assert!(aiza_urls[0].starts_with("https://generativelanguage.googleapis.com/"));

        let b25 = gemini_request_body("hi", "gemini-2.5-flash", 0.25);
        assert_eq!(b25["generationConfig"]["thinkingConfig"]["thinkingBudget"], 0);
        let b20 = gemini_request_body("hi", "gemini-2.0-flash", 0.25);
        assert!(b20["generationConfig"].get("thinkingConfig").is_none());

        assert!(is_groq_key("gsk_abc123"));
        assert!(!is_groq_key("AIzaSy123"));
    }

    #[test]
    fn test_password_hashing_and_username() {
        let hashed = super::hash_password("secret123", "deadbeef");
        assert!(super::verify_password("secret123", &hashed));
        assert!(!super::verify_password("wrong", &hashed));
        assert_eq!(super::normalize_username("  Tuan_01 ").as_deref(), Some("tuan_01"));
        assert_eq!(super::normalize_username("ab"), None);
        assert_eq!(super::normalize_username("bad user!"), None);
    }

    #[test]
    fn test_security_helpers() {
        let c_sec = super::session_cookie("tok", 60, true);
        assert!(c_sec.contains("HttpOnly") && c_sec.contains("SameSite=Lax") && c_sec.contains("; Secure"));
        let c_plain = super::session_cookie("tok", 60, false);
        assert!(!c_plain.contains("; Secure"));
        assert!(super::check_rate_limit("test_bucket", "1.2.3.4", 2, 60).is_ok());
        assert!(super::check_rate_limit("test_bucket", "1.2.3.4", 2, 60).is_ok());
        assert!(super::check_rate_limit("test_bucket", "1.2.3.4", 2, 60).is_err());
    }

    #[test]
    fn test_cefr_candidates_and_normalization() {
        let c = super::cefr_candidates("comprises");
        assert!(c.contains(&"comprises".to_string()));
        assert!(c.contains(&"comprise".to_string()));
        let acq = super::cefr_candidates("acquiring");
        assert!(acq.contains(&"acquire".to_string()));
        assert_eq!(super::normalize_cefr(" b2 ").as_deref(), Some("B2"));
        assert_eq!(super::normalize_cefr("Z9"), None);
    }
}
