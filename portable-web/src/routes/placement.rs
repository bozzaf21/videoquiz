use axum::{
    extract::{Path, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;

use super::{err, require_user, ApiErr};
use crate::db::SharedState;
use crate::placement::cat;
use crate::placement::generator;
use crate::placement::passive;
use crate::placement::{PlacementQuestion, QuestionType, Skill, TestMode};

pub fn router() -> Router<SharedState> {
    Router::new()
        .route("/api/placement/status", get(get_status))
        .route("/api/placement/snooze", post(snooze))
        .route("/api/placement/start", post(start_test))
        .route("/api/placement/{id}/answer", post(submit_answer))
        .route("/api/placement/micro-probe", get(get_micro_probe).post(submit_micro_probe))
        .route("/api/placement/history", get(get_history))
        .route("/api/placement/history/{id}", get(get_history_detail))
        .route("/api/placement/audio/{question_id}", get(get_audio))
}

fn question_to_client_json(q: &PlacementQuestion) -> Value {
    let audio_url = if q.question_type == QuestionType::Dictation && q.audio_path.is_some() {
        Some(format!("/api/placement/audio/{}", q.id))
    } else {
        None
    };
    json!({
        "id": q.id,
        "skill": q.skill.as_str(),
        "question_type": q.question_type.as_str(),
        "cefr_level": q.cefr_level,
        "prompt_text": q.prompt_text,
        "options": q.payload.options,
        "audio_url": audio_url,
        "target_word": q.payload.target_word,
        "grammar_point": q.payload.grammar_point,
    })
}

fn load_answered_question_ids(conn: &Connection, session_id: i64) -> Vec<i64> {
    let Ok(mut stmt) = conn.prepare("SELECT question_id FROM placement_answers WHERE session_id = ?1") else {
        return vec![];
    };
    stmt.query_map(params![session_id], |r| r.get::<_, i64>(0))
        .map(|rows| rows.filter_map(Result::ok).collect())
        .unwrap_or_default()
}

fn load_session_skill_stats(conn: &Connection, session_id: i64) -> HashMap<String, (usize, usize)> {
    let mut stats: HashMap<String, (usize, usize)> = HashMap::new();
    let Ok(mut stmt) = conn.prepare("SELECT skill, is_correct FROM placement_answers WHERE session_id = ?1") else {
        return stats;
    };
    if let Ok(rows) = stmt.query_map(params![session_id], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
    }) {
        for row in rows.flatten() {
            let entry = stats.entry(row.0).or_insert((0, 0));
            entry.0 += 1;
            if row.1 != 0 {
                entry.1 += 1;
            }
        }
    }
    stats
}

fn compute_skill_scores(conn: &Connection, session_id: i64) -> HashMap<String, f64> {
    let mut sums: HashMap<String, (f64, usize)> = HashMap::new();
    let Ok(mut stmt) = conn.prepare("SELECT skill, cefr_level, accuracy FROM placement_answers WHERE session_id = ?1") else {
        return HashMap::new();
    };
    if let Ok(rows) = stmt.query_map(params![session_id], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, f64>(2)?))
    }) {
        for (skill, lvl, acc) in rows.flatten() {
            // Map each item to an approximate CEFR score weighted by accuracy.
            let est = (lvl as f64 + (acc - 0.65) * 1.6).clamp(1.0, 6.0);
            let entry = sums.entry(skill).or_insert((0.0, 0));
            entry.0 += est;
            entry.1 += 1;
        }
    }
    sums.into_iter()
        .map(|(k, (s, n))| (k, ((s / n.max(1) as f64) * 100.0).round() / 100.0))
        .collect()
}

fn pick_next_question(
    conn: &Connection,
    user_id: &str,
    skill: Skill,
    target_level: u8,
    exclude_ids: &[i64],
) -> Option<PlacementQuestion> {
    if let Ok(Some(q)) = generator::fetch_unused_question(conn, user_id, skill, target_level, exclude_ids) {
        return Some(q);
    }
    if skill == Skill::Vocab {
        if let Ok(Some(q)) = generator::generate_vocab_mcq(conn, target_level, &[]) {
            return Some(q);
        }
    }
    // Fallback across any skill if the requested pool is temporarily empty.
    for fallback_skill in [Skill::Vocab, Skill::Grammar, Skill::Reading, Skill::Listening] {
        if fallback_skill == skill {
            continue;
        }
        if let Ok(Some(q)) = generator::fetch_unused_question(conn, user_id, fallback_skill, target_level, exclude_ids) {
            return Some(q);
        }
    }
    generator::generate_vocab_mcq(conn, target_level, &[]).ok().flatten()
}

fn build_progress(mode: TestMode, current_1based: usize) -> Value {
    json!({
        "current": current_1based,
        "min_questions": mode.min_questions(),
        "max_questions": mode.max_questions(),
    })
}

async fn get_status(State(state): State<SharedState>, headers: HeaderMap) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
    let now = Utc::now().timestamp();
    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    let (profile, estimate) = passive::refresh_profile_if_stale(&db, &user.id, now, false)
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let trigger = passive::evaluate_trigger(&profile, &estimate.counts, now);
    let days_since_last = profile.anchor_at.map(|ts| ((now - ts).max(0) / passive::DAY_SECS));
    let effort_progress = passive::compute_effort_progress(&profile, &estimate.counts);

    Ok(Json(json!({
        "anchor_cefr": profile.anchor_cefr,
        "anchor_theta": profile.anchor_theta,
        "effective_sigma": (estimate.effective_sigma * 100.0).round() / 100.0,
        "is_stale": estimate.is_stale,
        "passive_theta": (estimate.display_theta * 100.0).round() / 100.0,
        "passive_confidence": (estimate.confidence * 100.0).round() / 100.0,
        "trigger": trigger.as_str(),
        "days_since_last": days_since_last,
        "effort_progress": {
            "new_vocab_7d": effort_progress.new_vocab_7d,
            "new_segments": effort_progress.new_segments,
            "new_readings": effort_progress.new_readings,
        },
    })))
}

#[derive(Deserialize)]
struct SnoozeBody {
    days: Option<i64>,
}

async fn snooze(
    State(state): State<SharedState>,
    headers: HeaderMap,
    Json(body): Json<SnoozeBody>,
) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
    let days = body.days.unwrap_or(7).clamp(1, 30);
    let now = Utc::now().timestamp();
    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    let snoozed_until = passive::set_snooze(&db, &user.id, days, now)
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(json!({ "ok": true, "snoozed_until": snoozed_until })))
}

#[derive(Deserialize)]
struct StartBody {
    mode: Option<String>,
}

async fn start_test(
    State(state): State<SharedState>,
    headers: HeaderMap,
    Json(body): Json<StartBody>,
) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
    let requested_mode = TestMode::from_str_lossy(body.mode.as_deref().unwrap_or("baseline"))
        .unwrap_or(TestMode::Baseline);
    let now = Utc::now().timestamp();

    let (session_id, mode, center_level, question, q_count, resumed) = {
        let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        let existing: Option<(i64, String, f64, i64)> = db
            .query_row(
                "SELECT id, mode, current_theta, question_count FROM placement_sessions
                 WHERE user_id = ?1 AND status = 'in_progress'
                 ORDER BY id DESC LIMIT 1",
                params![user.id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()
            .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

        if let Some((sid, mode_str, theta, q_cnt)) = existing {
            let mode = TestMode::from_str_lossy(&mode_str).unwrap_or(requested_mode);
            let answered = load_answered_question_ids(&db, sid);
            let stats = load_session_skill_stats(&db, sid);
            let weakest = cat::compute_weakest_skill(&stats);
            let next_skill = cat::select_next_skill(mode, q_cnt.max(0) as usize, weakest);
            let target_lvl = cat::target_cefr_level(theta);
            if let Some(q) = pick_next_question(&db, &user.id, next_skill, target_lvl, &answered) {
                (sid, mode, target_lvl, Some(q), q_cnt.max(0) as usize, true)
            } else {
                // Close empty stale session and create a fresh one below.
                let _ = db.execute(
                    "UPDATE placement_sessions SET status = 'abandoned' WHERE id = ?1",
                    params![sid],
                );
                let (_, est) = passive::refresh_profile_if_stale(&db, &user.id, now, false)
                    .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
                let (grid, mu, sigma) = cat::init_prior_with_sigma(est.passive_theta, est.confidence, est.effective_sigma);
                let grid_json = serde_json::to_string(&grid.to_vec()).unwrap_or_else(|_| "[]".to_string());
                db.execute(
                    "INSERT INTO placement_sessions (user_id, mode, status, prior_mu, prior_sigma, posterior_grid_json, current_theta, current_sigma, question_count, started_at)
                     VALUES (?1, ?2, 'in_progress', ?3, ?4, ?5, ?6, ?7, 0, ?8)",
                    params![user.id, requested_mode.as_str(), mu, sigma, grid_json, mu, sigma, now],
                )
                .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
                let new_sid = db.last_insert_rowid();
                let lvl = cat::target_cefr_level(mu);
                let first_skill = cat::select_next_skill(requested_mode, 0, Skill::Vocab);
                let q = pick_next_question(&db, &user.id, first_skill, lvl, &[]);
                (new_sid, requested_mode, lvl, q, 0, false)
            }
        } else {
            let (_, est) = passive::refresh_profile_if_stale(&db, &user.id, now, false)
                .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            let (grid, mu, sigma) = cat::init_prior_with_sigma(est.passive_theta, est.confidence, est.effective_sigma);
            let grid_json = serde_json::to_string(&grid.to_vec()).unwrap_or_else(|_| "[]".to_string());
            db.execute(
                "INSERT INTO placement_sessions (user_id, mode, status, prior_mu, prior_sigma, posterior_grid_json, current_theta, current_sigma, question_count, started_at)
                 VALUES (?1, ?2, 'in_progress', ?3, ?4, ?5, ?6, ?7, 0, ?8)",
                params![user.id, requested_mode.as_str(), mu, sigma, grid_json, mu, sigma, now],
            )
            .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            let new_sid = db.last_insert_rowid();
            let lvl = cat::target_cefr_level(mu);
            let first_skill = cat::select_next_skill(requested_mode, 0, Skill::Vocab);
            let q = pick_next_question(&db, &user.id, first_skill, lvl, &[]);
            (new_sid, requested_mode, lvl, q, 0, false)
        }
    };

    if !user.api_key.is_empty() {
        generator::spawn_pool_refill(state.clone(), user.id.clone(), user.api_key.clone(), center_level);
    }

    let Some(q) = question else {
        if !user.api_key.is_empty() {
            let _ = generator::refill_skill_batch(&state, &user.api_key, Skill::Grammar, center_level, 3).await;
            let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
            if let Some(retry_q) = pick_next_question(&db, &user.id, Skill::Grammar, center_level, &[]) {
                return Ok(Json(json!({
                    "session_id": session_id,
                    "question": question_to_client_json(&retry_q),
                    "progress": build_progress(mode, q_count + 1),
                    "resumed": resumed,
                })));
            }
        }
        return Err(err(
            StatusCode::SERVICE_UNAVAILABLE,
            "Kho câu hỏi tạm thời chưa đủ. Hãy tra thêm vài từ vựng hoặc cấu hình API key AI rồi thử lại.",
        ));
    };

    Ok(Json(json!({
        "session_id": session_id,
        "question": question_to_client_json(&q),
        "progress": build_progress(mode, q_count + 1),
        "resumed": resumed,
    })))
}

#[derive(Deserialize)]
struct AnswerBody {
    question_id: i64,
    answer: String,
    time_ms: Option<i64>,
    accuracy: Option<f64>,
}

fn score_mcq(q: &PlacementQuestion, raw_answer: &str) -> (bool, String) {
    let correct_answer = q
        .payload
        .correct_index
        .and_then(|i| q.payload.options.get(i))
        .cloned()
        .or_else(|| q.payload.answer_text.clone())
        .unwrap_or_default();
    let trimmed = raw_answer.trim();
    let idx = trimmed.parse::<usize>().ok();
    let is_correct = (idx.is_some() && idx == q.payload.correct_index)
        || (!correct_answer.is_empty() && trimmed.eq_ignore_ascii_case(correct_answer.trim()));
    (is_correct, correct_answer)
}

async fn submit_answer(
    State(state): State<SharedState>,
    headers: HeaderMap,
    Path(session_id): Path<i64>,
    Json(body): Json<AnswerBody>,
) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
    let now = Utc::now().timestamp();

    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    let session: Option<(String, String, String, i64)> = db
        .query_row(
            "SELECT mode, status, posterior_grid_json, question_count FROM placement_sessions
             WHERE id = ?1 AND user_id = ?2",
            params![session_id, user.id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let Some((mode_str, status, grid_json, q_count_i64)) = session else {
        return Err(err(StatusCode::NOT_FOUND, "Không tìm thấy phiên kiểm tra."));
    };
    if status != "in_progress" {
        return Err(err(StatusCode::BAD_REQUEST, "Phiên kiểm tra đã kết thúc."));
    }
    let mode = TestMode::from_str_lossy(&mode_str).unwrap_or(TestMode::Baseline);

    let q = generator::get_question_by_id(&db, body.question_id)
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or_else(|| err(StatusCode::NOT_FOUND, "Không tìm thấy câu hỏi."))?;

    let (is_correct, accuracy, correct_answer) = match q.question_type {
        QuestionType::Dictation => {
            let acc = body.accuracy.unwrap_or(0.0).clamp(0.0, 1.0);
            let ok = cat::is_dictation_correct(acc);
            let ans = q.payload.answer_text.clone().unwrap_or_else(|| q.prompt_text.clone());
            (ok, acc, ans)
        }
        _ => {
            let (ok, ans) = score_mcq(&q, &body.answer);
            (ok, if ok { 1.0 } else { 0.0 }, ans)
        }
    };

    let mut grid = [1.0 / 61.0; 61];
    if let Ok(vec) = serde_json::from_str::<Vec<f64>>(&grid_json) {
        if vec.len() == 61 {
            grid.copy_from_slice(&vec);
        }
    }
    let c = cat::guessing_for(q.question_type);
    cat::update_posterior(&mut grid, q.cefr_level as f64, c, is_correct);
    let (theta_after, sigma_after) = cat::mean_and_sigma(&grid);
    let new_count = (q_count_i64.max(0) as usize) + 1;
    let new_grid_json = serde_json::to_string(&grid.to_vec()).unwrap_or_else(|_| "[]".to_string());

    db.execute(
        "INSERT INTO placement_answers (session_id, user_id, question_id, skill, cefr_level, user_answer, is_correct, accuracy, theta_after, time_ms, answered_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            session_id,
            user.id,
            q.id,
            q.skill.as_str(),
            q.cefr_level as i64,
            body.answer.trim(),
            if is_correct { 1i64 } else { 0i64 },
            accuracy,
            theta_after,
            body.time_ms.unwrap_or(0).max(0),
            now
        ],
    )
    .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let should_finish = cat::should_stop(mode, new_count, sigma_after);
    if !should_finish {
        let answered = load_answered_question_ids(&db, session_id);
        let stats = load_session_skill_stats(&db, session_id);
        let weakest = cat::compute_weakest_skill(&stats);
        let next_skill = cat::select_next_skill(mode, new_count, weakest);
        let target_lvl = cat::target_cefr_level(theta_after);
        let next_q = pick_next_question(&db, &user.id, next_skill, target_lvl, &answered);

        if let Some(nq) = next_q {
            db.execute(
                "UPDATE placement_sessions SET posterior_grid_json = ?1, current_theta = ?2, current_sigma = ?3, question_count = ?4 WHERE id = ?5",
                params![new_grid_json, theta_after, sigma_after, new_count as i64, session_id],
            )
            .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

            return Ok(Json(json!({
                "is_correct": is_correct,
                "explanation": q.payload.explanation,
                "correct_answer": correct_answer,
                "finished": false,
                "next_question": question_to_client_json(&nq),
                "progress": build_progress(mode, new_count + 1),
            })));
        }
    }

    // Finish session & persist anchor.
    let estimated_cefr = cat::cefr_from_theta(theta_after);
    let mut skill_scores = compute_skill_scores(&db, session_id);
    if mode == TestMode::Mini {
        let prev_scores_json: Option<String> = db
            .query_row(
                "SELECT skill_scores_json FROM placement_sessions
                 WHERE user_id = ?1 AND status = 'completed' AND skill_scores_json IS NOT NULL
                 ORDER BY CASE WHEN mode IN ('baseline', 'full') THEN 0 ELSE 1 END ASC, completed_at DESC, id DESC
                 LIMIT 1",
                params![user.id],
                |r| r.get(0),
            )
            .optional()
            .ok()
            .flatten();
        if let Some(prev_json) = prev_scores_json {
            if let Ok(prev_map) = serde_json::from_str::<HashMap<String, f64>>(&prev_json) {
                let mut blended = prev_map.clone();
                for (skill, new_val) in skill_scores {
                    let val = match prev_map.get(&skill) {
                        Some(old_val) => ((0.7 * old_val + 0.3 * new_val) * 100.0).round() / 100.0,
                        None => new_val,
                    };
                    blended.insert(skill, val);
                }
                skill_scores = blended;
            }
        }
    }
    let skill_scores_json = serde_json::to_string(&skill_scores).unwrap_or_else(|_| "{}".to_string());
    let prev_profile = passive::load_or_create_profile(&db, &user.id, now)
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let previous_theta = prev_profile.anchor_theta;
    let delta = previous_theta.map(|p| ((theta_after - p) * 100.0).round() / 100.0);

    db.execute(
        "UPDATE placement_sessions
         SET status = 'completed', posterior_grid_json = ?1, current_theta = ?2, current_sigma = ?3,
             estimated_cefr = ?4, skill_scores_json = ?5, question_count = ?6, completed_at = ?7
         WHERE id = ?8",
        params![
            new_grid_json,
            theta_after,
            sigma_after,
            estimated_cefr.as_str(),
            skill_scores_json,
            new_count as i64,
            now,
            session_id
        ],
    )
    .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let _ = passive::save_anchor(&db, &user.id, theta_after, sigma_after, estimated_cefr, now);

    let correct_count: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM placement_answers WHERE session_id = ?1 AND is_correct = 1",
            params![session_id],
            |r| r.get(0),
        )
        .unwrap_or(0);

    let mut wrong_answers: Vec<Value> = Vec::new();
    if let Ok(mut stmt) = db.prepare(
        "SELECT a.question_id, a.skill, a.user_answer, a.cefr_level, q.prompt_text, q.payload_json
         FROM placement_answers a
         JOIN placement_questions q ON q.id = a.question_id
         WHERE a.session_id = ?1 AND a.is_correct = 0
         ORDER BY a.id ASC",
    ) {
        if let Ok(rows) = stmt.query_map(params![session_id], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
            ))
        }) {
            for (qid, skill, u_ans, lvl, prompt, p_json) in rows.flatten() {
                let payload: Value = serde_json::from_str(&p_json).unwrap_or(json!({}));
                let c_ans = payload
                    .get("correct_index")
                    .and_then(|v| v.as_u64())
                    .and_then(|i| payload.get("options").and_then(|o| o.get(i as usize)).and_then(|s| s.as_str()))
                    .or_else(|| payload.get("answer_text").and_then(|s| s.as_str()))
                    .unwrap_or("")
                    .to_string();
                wrong_answers.push(json!({
                    "question_id": qid,
                    "skill": skill,
                    "prompt_text": prompt,
                    "user_answer": u_ans,
                    "correct_answer": c_ans,
                    "explanation": payload.get("explanation").and_then(|s| s.as_str()).unwrap_or(""),
                    "target_word": payload.get("target_word").and_then(|s| s.as_str()),
                    "cefr_level": lvl,
                }));
            }
        }
    }

    Ok(Json(json!({
        "is_correct": is_correct,
        "explanation": q.payload.explanation,
        "correct_answer": correct_answer,
        "finished": true,
        "next_question": null,
        "summary": {
            "cefr": estimated_cefr.as_str(),
            "theta": (theta_after * 100.0).round() / 100.0,
            "previous_theta": previous_theta.map(|p| (p * 100.0).round() / 100.0),
            "delta": delta,
            "skill_scores": skill_scores,
            "wrong_answers": wrong_answers,
            "question_count": new_count,
            "correct_count": correct_count,
        }
    })))
}

async fn get_micro_probe(State(state): State<SharedState>, headers: HeaderMap) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
    let now = Utc::now().timestamp();
    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    let profile = passive::load_or_create_profile(&db, &user.id, now)
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    if profile.last_probe_at > 0 && now.saturating_sub(profile.last_probe_at) < passive::MICRO_PROBE_COOLDOWN_SECS {
        return Ok(Json(json!({ "question": null })));
    }

    let base_theta = profile.grammar_probe_theta.unwrap_or(profile.passive_theta);
    let target_level = cat::target_cefr_level(base_theta);
    let question = generator::fetch_unused_question(&db, &user.id, Skill::Grammar, target_level, &[])
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .filter(|q| q.question_type == QuestionType::Mcq);

    Ok(Json(json!({
        "question": question.as_ref().map(question_to_client_json),
    })))
}

#[derive(Deserialize)]
struct MicroProbeAnswerBody {
    question_id: i64,
    answer: String,
    time_ms: Option<i64>,
}

async fn submit_micro_probe(
    State(state): State<SharedState>,
    headers: HeaderMap,
    Json(body): Json<MicroProbeAnswerBody>,
) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
    let now = Utc::now().timestamp();
    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;

    let q = generator::get_question_by_id(&db, body.question_id)
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or_else(|| err(StatusCode::NOT_FOUND, "Không tìm thấy câu hỏi."))?;

    let (is_correct, correct_answer) = score_mcq(&q, &body.answer);

    let theta_after = passive::record_micro_probe(&db, &user.id, q.cefr_level, is_correct, now)
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    db.execute(
        "INSERT INTO placement_answers (session_id, user_id, question_id, skill, cefr_level, user_answer, is_correct, accuracy, theta_after, time_ms, answered_at)
         VALUES (NULL, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            user.id,
            q.id,
            q.skill.as_str(),
            q.cefr_level as i64,
            body.answer.trim(),
            if is_correct { 1i64 } else { 0i64 },
            if is_correct { 1.0f64 } else { 0.0f64 },
            theta_after,
            body.time_ms.unwrap_or(0).max(0),
            now
        ],
    )
    .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(json!({
        "is_correct": is_correct,
        "explanation": q.payload.explanation,
        "correct_answer": correct_answer,
    })))
}

async fn get_history(State(state): State<SharedState>, headers: HeaderMap) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    let mut stmt = db
        .prepare(
            "SELECT id, mode, estimated_cefr, current_theta, skill_scores_json, question_count, completed_at
             FROM placement_sessions
             WHERE user_id = ?1 AND status = 'completed'
             ORDER BY completed_at DESC, id DESC
             LIMIT 30",
        )
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let items: Vec<Value> = stmt
        .query_map(params![user.id], |r| {
            let scores_json: Option<String> = r.get(4)?;
            let scores: Option<Value> = scores_json.and_then(|s| serde_json::from_str(&s).ok());
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "mode": r.get::<_, String>(1)?,
                "estimated_cefr": r.get::<_, Option<String>>(2)?.unwrap_or_else(|| "A1".to_string()),
                "current_theta": r.get::<_, f64>(3)?,
                "skill_scores": scores,
                "question_count": r.get::<_, i64>(5)?,
                "completed_at": r.get::<_, Option<i64>>(6)?.unwrap_or(0),
            }))
        })
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .filter_map(Result::ok)
        .collect();

    Ok(Json(json!({ "items": items })))
}

async fn get_history_detail(
    State(state): State<SharedState>,
    headers: HeaderMap,
    Path(session_id): Path<i64>,
) -> Result<Json<Value>, ApiErr> {
    let user = require_user(&state, &headers)?;
    let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;

    let session_exists: Option<i64> = db
        .query_row(
            "SELECT id FROM placement_sessions WHERE id = ?1 AND user_id = ?2",
            params![session_id, user.id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    if session_exists.is_none() {
        return Err(err(StatusCode::NOT_FOUND, "Không tìm thấy phiên kiểm tra."));
    }

    let mut stmt = db
        .prepare(
            "SELECT a.question_id, a.skill, a.cefr_level, a.user_answer, a.is_correct, a.accuracy, q.prompt_text, q.payload_json
             FROM placement_answers a
             JOIN placement_questions q ON q.id = a.question_id
             WHERE a.session_id = ?1 AND a.user_id = ?2
             ORDER BY a.id ASC",
        )
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let answers: Vec<Value> = stmt
        .query_map(params![session_id, user.id], |r| {
            let p_json: String = r.get(7)?;
            let payload: Value = serde_json::from_str(&p_json).unwrap_or_else(|_| json!({}));
            let correct_answer = payload
                .get("correct_index")
                .and_then(|v| v.as_u64())
                .and_then(|i| payload.get("options").and_then(|o| o.get(i as usize)).and_then(|s| s.as_str()))
                .or_else(|| payload.get("answer_text").and_then(|s| s.as_str()))
                .unwrap_or("")
                .to_string();
            let raw_ans: String = r.get(3)?;
            let display_ans = raw_ans
                .trim()
                .parse::<usize>()
                .ok()
                .and_then(|i| payload.get("options").and_then(|o| o.get(i)).and_then(|s| s.as_str()))
                .map(str::to_string)
                .unwrap_or(raw_ans);
            Ok(json!({
                "question_id": r.get::<_, i64>(0)?,
                "skill": r.get::<_, String>(1)?,
                "cefr_level": r.get::<_, i64>(2)?,
                "user_answer": display_ans,
                "is_correct": r.get::<_, i64>(4)? != 0,
                "accuracy": r.get::<_, f64>(5)?,
                "prompt_text": r.get::<_, String>(6)?,
                "correct_answer": correct_answer,
                "explanation": payload.get("explanation").and_then(|s| s.as_str()).unwrap_or(""),
                "target_word": payload.get("target_word").and_then(|s| s.as_str()),
            }))
        })
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .filter_map(Result::ok)
        .collect();

    Ok(Json(json!({ "session_id": session_id, "answers": answers })))
}

async fn get_audio(
    State(state): State<SharedState>,
    headers: HeaderMap,
    Path(question_id): Path<i64>,
) -> Result<Response, ApiErr> {
    let _user = require_user(&state, &headers)?;
    let audio_path: Option<String> = {
        let db = state.db.lock().map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        db.query_row(
            "SELECT audio_path FROM placement_questions WHERE id = ?1",
            params![question_id],
            |r| r.get::<_, Option<String>>(0),
        )
        .optional()
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .flatten()
    };
    let Some(path_str) = audio_path.filter(|s| !s.is_empty()) else {
        return Err(err(StatusCode::NOT_FOUND, "Câu hỏi chưa có audio."));
    };
    let bytes = std::fs::read(&path_str)
        .map_err(|_| err(StatusCode::NOT_FOUND, "Không tìm thấy file audio."))?;
    let content_type = if path_str.ends_with(".mp3") {
        "audio/mpeg"
    } else {
        "audio/wav"
    };
    Ok((
        [
            (header::CONTENT_TYPE, content_type),
            (header::CACHE_CONTROL, "private, max-age=86400"),
        ],
        bytes,
    )
        .into_response())
}
