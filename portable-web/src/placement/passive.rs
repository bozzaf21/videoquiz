use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

use super::{CefrLevel, TriggerKind};

pub const DAY_SECS: i64 = 86_400;
pub const WEEK_SECS: f64 = 604_800.0;
pub const CACHE_TTL_SECS: i64 = 600;
pub const MICRO_PROBE_COOLDOWN_SECS: i64 = 48 * 3_600;
pub const GRAMMAR_PROBE_MAX_AGE_SECS: i64 = 45 * DAY_SECS;
pub const STALE_SIGMA_THRESHOLD: f64 = 0.50;
pub const DEFAULT_ANCHOR_SIGMA: f64 = 0.35;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserCefrProfile {
    pub user_id: String,
    pub anchor_theta: Option<f64>,
    pub anchor_sigma: f64,
    pub anchor_cefr: Option<String>,
    pub anchor_at: Option<i64>,
    pub passive_theta: f64,
    pub passive_confidence: f64,
    pub grammar_probe_theta: Option<f64>,
    pub last_probe_at: i64,
    pub anchor_vocab_snapshot: i64,
    pub anchor_segment_snapshot: i64,
    pub anchor_reading_snapshot: i64,
    pub snoozed_until: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
pub struct ActivityCounts {
    pub vocab_7d: i64,
    pub segments: i64,
    pub readings: i64,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
pub struct EffortProgress {
    pub new_vocab_7d: i64,
    pub new_segments: i64,
    pub new_readings: i64,
    pub has_effort: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PassiveEstimate {
    pub passive_theta: f64,
    pub display_theta: f64,
    pub confidence: f64,
    pub vocab_score: Option<f64>,
    pub listening_score: Option<f64>,
    pub reading_score: Option<f64>,
    pub grammar_score: Option<f64>,
    pub effective_sigma: f64,
    pub is_stale: bool,
    pub counts: ActivityCounts,
}

#[inline]
pub fn effective_sigma(anchor_sigma: f64, anchor_at: Option<i64>, now: i64) -> f64 {
    let Some(at) = anchor_at else {
        return 2.0;
    };
    let weeks = ((now - at) as f64 / WEEK_SECS).max(0.0);
    (anchor_sigma * anchor_sigma + 0.015 * weeks).sqrt()
}

#[inline]
pub fn is_stale(eff_sigma: f64) -> bool {
    eff_sigma >= STALE_SIGMA_THRESHOLD
}

#[inline]
pub fn sm2_mastery(interval_days: f64, ease_factor: f64) -> f64 {
    if interval_days < 3.0 {
        0.10
    } else if interval_days < 14.0 {
        0.45
    } else if interval_days < 30.0 {
        0.75
    } else if ease_factor >= 2.0 {
        1.00
    } else {
        0.75
    }
}

#[inline]
pub fn display_theta_anchored(anchor_theta: Option<f64>, passive_theta: f64) -> f64 {
    match anchor_theta {
        Some(anchor) => (anchor + (passive_theta - anchor).clamp(-0.5, 0.8)).clamp(1.0, 6.0),
        None => passive_theta.clamp(1.0, 6.0),
    }
}

pub fn compute_effort_progress(profile: &UserCefrProfile, counts: &ActivityCounts) -> EffortProgress {
    let new_vocab_7d = (counts.vocab_7d - profile.anchor_vocab_snapshot).max(0);
    let new_segments = (counts.segments - profile.anchor_segment_snapshot).max(0);
    let new_readings = (counts.readings - profile.anchor_reading_snapshot).max(0);
    let has_effort = new_vocab_7d >= 40 || new_segments >= 15 || new_readings >= 5;
    EffortProgress {
        new_vocab_7d,
        new_segments,
        new_readings,
        has_effort,
    }
}

/// Evaluates auto-trigger in strict priority order:
/// snooze -> baseline -> 14d cooldown -> staleness (45d A1-A2 / 60d B1+) -> effort gate + drift.
pub fn evaluate_trigger(profile: &UserCefrProfile, counts: &ActivityCounts, now: i64) -> TriggerKind {
    if now < profile.snoozed_until {
        return TriggerKind::None;
    }
    let Some(anchor_at) = profile.anchor_at else {
        return TriggerKind::Baseline;
    };
    let age = now.saturating_sub(anchor_at);
    if age < 14 * DAY_SECS {
        return TriggerKind::None;
    }

    let anchor_cefr = profile
        .anchor_cefr
        .as_deref()
        .and_then(CefrLevel::from_str_lossy)
        .or_else(|| profile.anchor_theta.map(CefrLevel::from_theta))
        .unwrap_or(CefrLevel::A1);
    let eff_sigma = effective_sigma(profile.anchor_sigma, profile.anchor_at, now);
    let stale_days = if anchor_cefr.as_u8() <= 2 { 45 } else { 60 };
    if age >= stale_days * DAY_SECS || is_stale(eff_sigma) {
        return TriggerKind::Full;
    }

    let effort = compute_effort_progress(profile, counts);
    let anchor_theta = profile.anchor_theta.unwrap_or(2.0);
    let drift = (profile.passive_theta - anchor_theta).abs();
    if effort.has_effort && profile.passive_confidence >= 0.4 && drift >= 0.4 {
        return TriggerKind::Mini;
    }

    TriggerKind::None
}

pub fn load_or_create_profile(
    conn: &Connection,
    user_id: &str,
    now: i64,
) -> rusqlite::Result<UserCefrProfile> {
    let existing = conn
        .query_row(
            "SELECT user_id, anchor_theta, anchor_sigma, anchor_cefr, anchor_at, passive_theta,
                    passive_confidence, grammar_probe_theta, last_probe_at,
                    anchor_vocab_snapshot, anchor_segment_snapshot,
                    anchor_reading_snapshot, snoozed_until, updated_at
             FROM user_cefr_profile
             WHERE user_id = ?1",
            params![user_id],
            |r| {
                Ok(UserCefrProfile {
                    user_id: r.get(0)?,
                    anchor_theta: r.get(1)?,
                    anchor_sigma: r.get(2)?,
                    anchor_cefr: r.get(3)?,
                    anchor_at: r.get(4)?,
                    passive_theta: r.get(5)?,
                    passive_confidence: r.get(6)?,
                    grammar_probe_theta: r.get(7)?,
                    last_probe_at: r.get(8)?,
                    anchor_vocab_snapshot: r.get(9)?,
                    anchor_segment_snapshot: r.get(10)?,
                    anchor_reading_snapshot: r.get(11)?,
                    snoozed_until: r.get(12)?,
                    updated_at: r.get(13)?,
                })
            },
        )
        .optional()?;

    if let Some(p) = existing {
        return Ok(p);
    }

    conn.execute(
        "INSERT INTO user_cefr_profile (user_id, anchor_sigma, passive_theta, passive_confidence, last_probe_at, updated_at)
         VALUES (?1, ?2, 2.0, 0.0, 0, 0)",
        params![user_id, DEFAULT_ANCHOR_SIGMA],
    )?;

    Ok(UserCefrProfile {
        user_id: user_id.to_string(),
        anchor_theta: None,
        anchor_sigma: DEFAULT_ANCHOR_SIGMA,
        anchor_cefr: None,
        anchor_at: None,
        passive_theta: 2.0,
        passive_confidence: 0.0,
        grammar_probe_theta: None,
        last_probe_at: 0,
        anchor_vocab_snapshot: 0,
        anchor_segment_snapshot: 0,
        anchor_reading_snapshot: 0,
        snoozed_until: 0,
        updated_at: 0,
    })
}

pub fn compute_activity_counts(conn: &Connection, user_id: &str) -> rusqlite::Result<ActivityCounts> {
    let vocab_7d: i64 = conn.query_row(
        "SELECT COUNT(*) FROM vocab_items WHERE user_id = ?1 AND interval_days >= 7.0 AND repetition_count >= 2",
        params![user_id],
        |r| r.get(0),
    )?;
    let segments: i64 = conn.query_row(
        "SELECT COUNT(*) FROM practice_progress WHERE user_id = ?1",
        params![user_id],
        |r| r.get(0),
    )?;
    let readings: i64 = conn.query_row(
        "SELECT COUNT(*) FROM reading_articles WHERE user_id = ?1",
        params![user_id],
        |r| r.get(0),
    )?;
    Ok(ActivityCounts {
        vocab_7d,
        segments,
        readings,
    })
}

fn load_word_bank_levels(conn: &Connection) -> rusqlite::Result<HashMap<String, u8>> {
    let mut map = HashMap::new();
    let mut stmt = conn.prepare("SELECT word, level FROM word_bank")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
    for row in rows.flatten() {
        if let Some(level) = CefrLevel::from_str_lossy(&row.1) {
            map.insert(row.0.to_ascii_lowercase(), level.as_u8());
        }
    }
    Ok(map)
}

fn estimate_vocab_pillar(conn: &Connection, user_id: &str) -> rusqlite::Result<Option<f64>> {
    let mut stmt = conn.prepare(
        "SELECT LOWER(v.word), v.interval_days, v.ease_factor, w.level
         FROM vocab_items v
         JOIN word_bank w ON LOWER(v.word) = LOWER(w.word)
         WHERE v.user_id = ?1",
    )?;
    let mut level_weight = [0.0f64; 7];
    let mut learned_7d = HashSet::new();
    let mut matched_any = false;

    let rows = stmt.query_map(params![user_id], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, f64>(1)?,
            r.get::<_, f64>(2)?,
            r.get::<_, String>(3)?,
        ))
    })?;
    for row in rows.flatten() {
        let (word, interval_days, ease_factor, level_str) = row;
        if interval_days >= 7.0 {
            learned_7d.insert(word);
        }
        if let Some(level) = CefrLevel::from_str_lossy(&level_str) {
            level_weight[level.as_u8() as usize] += sm2_mastery(interval_days, ease_factor);
            matched_any = true;
        }
    }

    if !matched_any {
        return Ok(None);
    }

    // Negative signal: recently looked-up words (last 30 days) not yet retained (interval < 7).
    let mut lookup_penalties = [0.0f64; 7];
    let mut lookup_stmt = conn.prepare(
        "SELECT LOWER(w.word), w.level
         FROM lookup_cache l
         JOIN word_bank w ON (
           l.word = 'deep:v1:' || lower(w.word)
           OR l.word = 'dict:v2:' || lower(w.word)
           OR (l.word >= 'gemini:v6:' || lower(w.word) || '::'
               AND l.word < 'gemini:v6:' || lower(w.word) || ':;')
         )
         WHERE l.updated_at >= datetime('now', '-30 days')
         ORDER BY l.updated_at DESC
         LIMIT 100",
    )?;
    let lookup_rows = lookup_stmt.query_map([], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })?;
    for row in lookup_rows.flatten() {
        let (word, level_str) = row;
        if !learned_7d.contains(&word) {
            if let Some(level) = CefrLevel::from_str_lossy(&level_str) {
                let idx = level.as_u8() as usize;
                lookup_penalties[idx] = (lookup_penalties[idx] + 0.05).min(0.35);
            }
        }
    }

    let mut num = 0.0;
    let mut den = 0.0;
    for lvl in 1usize..=6usize {
        let eff = (level_weight[lvl] - lookup_penalties[lvl]).max(0.0);
        if eff > 0.0 {
            num += (lvl as f64) * eff;
            den += eff;
        }
    }
    if den <= 0.0 {
        return Ok(None);
    }
    Ok(Some((num / den).clamp(1.0, 6.0)))
}

fn estimate_listening_pillar(conn: &Connection, user_id: &str) -> rusqlite::Result<Option<f64>> {
    let mut stmt = conn.prepare(
        "SELECT p.score, s.text
         FROM practice_progress p
         JOIN segments s ON s.video_id = p.video_id AND s.idx = p.segment_idx
         WHERE p.user_id = ?1 AND p.mode = 'dictation'
         ORDER BY p.updated_at DESC
         LIMIT 30",
    )?;
    let entries: Vec<(i64, String)> = stmt
        .query_map(params![user_id], |r| Ok((r.get(0)?, r.get(1)?)))?
        .filter_map(Result::ok)
        .collect();

    if entries.is_empty() {
        return Ok(None);
    }

    let wb = load_word_bank_levels(conn)?;
    let mut total = 0.0;
    for (raw_score, text) in &entries {
        let mut levels: Vec<u8> = text
            .split(|c: char| !c.is_ascii_alphabetic() && c != '\'')
            .filter_map(|tok| {
                let clean = tok.trim_matches('\'').to_ascii_lowercase();
                if clean.len() < 2 {
                    return None;
                }
                wb.get(&clean).copied()
            })
            .collect();

        let b_seg = if levels.is_empty() {
            2.5
        } else {
            levels.sort_unstable();
            let idx = ((levels.len() as f64) * 0.8).floor() as usize;
            levels[idx.min(levels.len() - 1)] as f64
        };

        let acc = if *raw_score > 1 {
            (*raw_score as f64) / 100.0
        } else {
            *raw_score as f64
        }
        .clamp(0.0, 1.0);
        let theta_seg = (b_seg + 1.5 * (acc - 0.75)).clamp(1.0, 6.0);
        total += theta_seg;
    }

    Ok(Some((total / entries.len() as f64).clamp(1.0, 6.0)))
}

fn estimate_reading_pillar(conn: &Connection, user_id: &str) -> rusqlite::Result<Option<f64>> {
    let mut stmt = conn.prepare("SELECT level FROM reading_articles WHERE user_id = ?1")?;
    let rows = stmt.query_map(params![user_id], |r| r.get::<_, String>(0))?;
    let mut sum = 0.0;
    let mut count = 0usize;
    for row in rows.flatten() {
        if let Some(level) = CefrLevel::from_str_lossy(&row) {
            sum += level.midpoint();
            count += 1;
        }
    }
    if count == 0 {
        return Ok(None);
    }
    Ok(Some((sum / count as f64).clamp(1.0, 6.0)))
}

pub fn compute_passive_estimate(
    conn: &Connection,
    user_id: &str,
    profile: &UserCefrProfile,
    now: i64,
) -> rusqlite::Result<PassiveEstimate> {
    let counts = compute_activity_counts(conn, user_id)?;
    let vocab_score = estimate_vocab_pillar(conn, user_id)?;
    let listening_score = estimate_listening_pillar(conn, user_id)?;
    let reading_score = estimate_reading_pillar(conn, user_id)?;
    let grammar_score = profile.grammar_probe_theta.filter(|_| {
        profile.last_probe_at > 0 && now.saturating_sub(profile.last_probe_at) <= GRAMMAR_PROBE_MAX_AGE_SECS
    });

    let mut w_sum = 0.0;
    let mut val_sum = 0.0;
    if let Some(v) = vocab_score {
        w_sum += 0.40;
        val_sum += 0.40 * v;
    }
    if let Some(l) = listening_score {
        w_sum += 0.30;
        val_sum += 0.30 * l;
    }
    if let Some(r) = reading_score {
        w_sum += 0.15;
        val_sum += 0.15 * r;
    }
    if let Some(g) = grammar_score {
        w_sum += 0.15;
        val_sum += 0.15 * g;
    }

    let passive_theta = if w_sum > 0.0 {
        (val_sum / w_sum).clamp(1.0, 6.0)
    } else {
        2.0
    };
    let confidence = (0.5 * (counts.vocab_7d as f64 / 150.0).min(1.0)
        + 0.35 * (counts.segments as f64 / 30.0).min(1.0)
        + 0.15 * (counts.readings as f64 / 5.0).min(1.0))
    .min(1.0);
    let display_theta = display_theta_anchored(profile.anchor_theta, passive_theta);
    let eff_sigma = effective_sigma(profile.anchor_sigma, profile.anchor_at, now);

    Ok(PassiveEstimate {
        passive_theta,
        display_theta,
        confidence,
        vocab_score,
        listening_score,
        reading_score,
        grammar_score,
        effective_sigma: eff_sigma,
        is_stale: is_stale(eff_sigma),
        counts,
    })
}

/// Refreshes cached passive values if `updated_at` is older than 10 minutes or `force` is true.
pub fn refresh_profile_if_stale(
    conn: &Connection,
    user_id: &str,
    now: i64,
    force: bool,
) -> rusqlite::Result<(UserCefrProfile, PassiveEstimate)> {
    let mut profile = load_or_create_profile(conn, user_id, now)?;
    let counts = compute_activity_counts(conn, user_id)?;

    if !force && profile.updated_at > 0 && now.saturating_sub(profile.updated_at) < CACHE_TTL_SECS {
        let eff_sigma = effective_sigma(profile.anchor_sigma, profile.anchor_at, now);
        let grammar_score = profile.grammar_probe_theta.filter(|_| {
            profile.last_probe_at > 0
                && now.saturating_sub(profile.last_probe_at) <= GRAMMAR_PROBE_MAX_AGE_SECS
        });
        let estimate = PassiveEstimate {
            passive_theta: profile.passive_theta,
            display_theta: display_theta_anchored(profile.anchor_theta, profile.passive_theta),
            confidence: profile.passive_confidence,
            vocab_score: None,
            listening_score: None,
            reading_score: None,
            grammar_score,
            effective_sigma: eff_sigma,
            is_stale: is_stale(eff_sigma),
            counts,
        };
        return Ok((profile, estimate));
    }

    let estimate = compute_passive_estimate(conn, user_id, &profile, now)?;
    conn.execute(
        "UPDATE user_cefr_profile
         SET passive_theta = ?1, passive_confidence = ?2, updated_at = ?3
         WHERE user_id = ?4",
        params![estimate.passive_theta, estimate.confidence, now, user_id],
    )?;
    profile.passive_theta = estimate.passive_theta;
    profile.passive_confidence = estimate.confidence;
    profile.updated_at = now;
    Ok((profile, estimate))
}

pub fn save_anchor(
    conn: &Connection,
    user_id: &str,
    theta: f64,
    sigma: f64,
    cefr: CefrLevel,
    now: i64,
) -> rusqlite::Result<UserCefrProfile> {
    let _ = load_or_create_profile(conn, user_id, now)?;
    let counts = compute_activity_counts(conn, user_id)?;
    conn.execute(
        "UPDATE user_cefr_profile
         SET anchor_theta = ?1,
             anchor_sigma = ?2,
             anchor_cefr = ?3,
             anchor_at = ?4,
             anchor_vocab_snapshot = ?5,
             anchor_segment_snapshot = ?6,
             anchor_reading_snapshot = ?7,
             snoozed_until = 0,
             updated_at = ?4
         WHERE user_id = ?8",
        params![
            theta,
            sigma.max(0.1),
            cefr.as_str(),
            now,
            counts.vocab_7d,
            counts.segments,
            counts.readings,
            user_id
        ],
    )?;
    load_or_create_profile(conn, user_id, now)
}

/// Applies a lightweight Elo update (K = 0.25) to `grammar_probe_theta` and records `last_probe_at`.
pub fn record_micro_probe(
    conn: &Connection,
    user_id: &str,
    question_cefr_level: u8,
    is_correct: bool,
    now: i64,
) -> rusqlite::Result<f64> {
    let profile = load_or_create_profile(conn, user_id, now)?;
    let current = profile
        .grammar_probe_theta
        .unwrap_or(profile.passive_theta)
        .clamp(1.0, 6.0);
    let b = (question_cefr_level as f64).clamp(1.0, 6.0);
    let expected = 1.0 / (1.0 + (-(current - b)).exp());
    let actual = if is_correct { 1.0 } else { 0.0 };
    let next = (current + 0.25 * (actual - expected)).clamp(1.0, 6.0);
    conn.execute(
        "UPDATE user_cefr_profile
         SET grammar_probe_theta = ?1, last_probe_at = ?2, updated_at = 0
         WHERE user_id = ?3",
        params![next, now, user_id],
    )?;
    Ok(next)
}

pub fn set_snooze(
    conn: &Connection,
    user_id: &str,
    days: i64,
    now: i64,
) -> rusqlite::Result<i64> {
    let _ = load_or_create_profile(conn, user_id, now)?;
    let snoozed_until = now + days.clamp(1, 90) * DAY_SECS;
    conn.execute(
        "UPDATE user_cefr_profile SET snoozed_until = ?1 WHERE user_id = ?2",
        params![snoozed_until, user_id],
    )?;
    Ok(snoozed_until)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_profile() -> UserCefrProfile {
        UserCefrProfile {
            user_id: "u1".to_string(),
            anchor_theta: Some(2.0),
            anchor_sigma: DEFAULT_ANCHOR_SIGMA,
            anchor_cefr: Some("A2".to_string()),
            anchor_at: Some(0),
            passive_theta: 2.0,
            passive_confidence: 0.5,
            grammar_probe_theta: None,
            last_probe_at: 0,
            anchor_vocab_snapshot: 10,
            anchor_segment_snapshot: 5,
            anchor_reading_snapshot: 1,
            snoozed_until: 0,
            updated_at: 0,
        }
    }

    #[test]
    fn test_trigger_priority_snooze_and_baseline() {
        let mut p = base_profile();
        p.anchor_at = None;
        p.snoozed_until = 1000;
        let counts = ActivityCounts::default();
        assert_eq!(evaluate_trigger(&p, &counts, 500), TriggerKind::None);
        assert_eq!(evaluate_trigger(&p, &counts, 1000), TriggerKind::Baseline);
    }

    #[test]
    fn test_trigger_cooldown_and_staleness() {
        let mut p = base_profile();
        p.anchor_at = Some(0);
        p.passive_theta = 3.0;
        let counts = ActivityCounts {
            vocab_7d: 100,
            segments: 50,
            readings: 10,
        };
        assert_eq!(evaluate_trigger(&p, &counts, 13 * DAY_SECS), TriggerKind::None);
        assert_eq!(evaluate_trigger(&p, &counts, 45 * DAY_SECS), TriggerKind::Full);

        p.anchor_cefr = Some("B1".to_string());
        p.anchor_theta = Some(3.0);
        p.passive_theta = 3.0;
        assert_eq!(evaluate_trigger(&p, &counts, 45 * DAY_SECS), TriggerKind::None);
        assert_eq!(evaluate_trigger(&p, &counts, 60 * DAY_SECS), TriggerKind::Full);
    }

    #[test]
    fn test_trigger_effort_and_drift() {
        let mut p = base_profile();
        p.anchor_at = Some(0);
        p.anchor_theta = Some(2.0);
        p.anchor_cefr = Some("A2".to_string());
        p.passive_theta = 2.5;
        p.passive_confidence = 0.45;
        let now = 20 * DAY_SECS;

        let no_effort = ActivityCounts {
            vocab_7d: 20,
            segments: 10,
            readings: 2,
        };
        assert_eq!(evaluate_trigger(&p, &no_effort, now), TriggerKind::None);

        let with_effort = ActivityCounts {
            vocab_7d: 50,
            segments: 5,
            readings: 1,
        };
        assert_eq!(evaluate_trigger(&p, &with_effort, now), TriggerKind::Mini);

        p.passive_confidence = 0.39;
        assert_eq!(evaluate_trigger(&p, &with_effort, now), TriggerKind::None);

        p.passive_confidence = 0.5;
        p.passive_theta = 2.39;
        assert_eq!(evaluate_trigger(&p, &with_effort, now), TriggerKind::None);
    }

    #[test]
    fn test_sm2_mastery_and_anchor_clamp() {
        assert_eq!(sm2_mastery(2.9, 2.5), 0.10);
        assert_eq!(sm2_mastery(3.0, 2.5), 0.45);
        assert_eq!(sm2_mastery(14.0, 2.5), 0.75);
        assert_eq!(sm2_mastery(30.0, 2.0), 1.00);
        assert_eq!(sm2_mastery(30.0, 1.9), 0.75);

        assert!((display_theta_anchored(Some(3.0), 5.0) - 3.8).abs() < 1e-9);
        assert!((display_theta_anchored(Some(3.0), 1.0) - 2.5).abs() < 1e-9);
        assert!((display_theta_anchored(None, 2.7) - 2.7).abs() < 1e-9);
    }

    #[test]
    fn test_effective_sigma_and_is_stale() {
        assert!((effective_sigma(0.35, None, 1000) - 2.0).abs() < 1e-9);
        assert!((effective_sigma(0.35, Some(1000), 1000) - 0.35).abs() < 1e-9);
        // After 9 weeks: sqrt(0.35^2 + 0.015 * 9) = sqrt(0.1225 + 0.135) = sqrt(0.2575) ~= 0.5074
        let nine_weeks = 9 * 7 * DAY_SECS;
        let eff = effective_sigma(0.35, Some(0), nine_weeks);
        assert!((eff - (0.35_f64 * 0.35 + 0.015 * 9.0).sqrt()).abs() < 1e-9);
        assert!(is_stale(eff));
        assert!(!is_stale(0.49));
        assert!(is_stale(0.50));
    }

    #[test]
    fn test_record_micro_probe_elo_direction() {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::init_db(&conn).unwrap();
        let now = 1_000_000;
        let after_ok = record_micro_probe(&conn, "u1", 3, true, now).unwrap();
        assert!(after_ok > 2.0, "expected correct probe to raise theta, got {}", after_ok);
        let after_wrong = record_micro_probe(&conn, "u1", 2, false, now + 100).unwrap();
        assert!(
            after_wrong < after_ok,
            "expected wrong probe to lower theta from {}, got {}",
            after_ok,
            after_wrong
        );
        let p = load_or_create_profile(&conn, "u1", now + 100).unwrap();
        assert_eq!(p.last_probe_at, now + 100);
        assert!((p.grammar_probe_theta.unwrap() - after_wrong).abs() < 1e-9);
    }
}
