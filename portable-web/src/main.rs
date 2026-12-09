#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod db;
mod routes;
mod srs;
mod youtube;

use chrono::Utc;
use rusqlite::Connection;
use std::process::Command;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::net::TcpListener;

use crate::db::{init_db, load_gemini_key, AppState};

fn open_browser(url: &str) {
    #[cfg(target_os = "windows")]
    {
        let _ = Command::new("cmd").args(["/C", "start", "", url]).spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg(url).spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = Command::new("xdg-open").arg(url).spawn();
    }
}

#[tokio::main]
async fn main() {
    if let Ok(exe) = std::env::current_exe() {
        let old = exe.with_extension("old.exe");
        if old.exists() {
            let _ = std::fs::remove_file(old);
        }
    }

    let data_dir = dirs::data_dir()
        .unwrap_or_else(|| std::path::PathBuf::from("."))
        .join("EchoLine");
    let _ = std::fs::create_dir_all(&data_dir);

    let db_path = data_dir.join("echoline.db");
    let settings_path = data_dir.join("settings.json");
    let gemini_key = load_gemini_key(&settings_path);

    let conn = Connection::open(&db_path).expect("Khong mo duoc SQLite database");
    init_db(&conn).expect("Khong khoi tao duoc bang SQLite");

    let now_ms = Utc::now().timestamp_millis();
    let state = Arc::new(AppState {
        db: Mutex::new(conn),
        settings_path,
        gemini_api_key: Mutex::new(gemini_key),
        http: reqwest::Client::new(),
        last_ping_ms: AtomicI64::new(now_ms),
        bye_at_ms: AtomicI64::new(0),
    });

    let listener = match TcpListener::bind("127.0.0.1:3001").await {
        Ok(l) => l,
        Err(_) => TcpListener::bind("127.0.0.1:0")
            .await
            .expect("Khong mo duoc cong localhost"),
    };
    let port = listener.local_addr().expect("Khong doc duoc dia chi cong").port();
    let url = format!("http://127.0.0.1:{}/", port);

    println!("========================================");
    println!("  EchoLine dang chay tai: {}", url);
    println!("  Du lieu luu tai: {}", data_dir.display());
    println!("  Dong cua so nay de tat server.");
    println!("========================================");

    if std::env::var("ECHOLINE_NO_BROWSER").as_deref() != Ok("1") {
        open_browser(&url);
    }

    if std::env::var("ECHOLINE_NO_SHUTDOWN").as_deref() != Ok("1") {
        let watch = state.clone();
        let started_ms = Utc::now().timestamp_millis();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(1)).await;
                let now = Utc::now().timestamp_millis();
                let bye_at = watch.bye_at_ms.load(Ordering::Relaxed);
                if bye_at > 0 && now - bye_at >= 4_000 {
                    std::process::exit(0);
                }
                let last_ping = watch.last_ping_ms.load(Ordering::Relaxed);
                if now - started_ms >= 30_000 && now - last_ping >= 120_000 {
                    std::process::exit(0);
                }
            }
        });
    }

    let app = routes::router(state);
    axum::serve(listener, app).await.expect("Loi server HTTP");
}
