use chrono::{Duration, Utc};

#[derive(Debug, Clone)]
pub struct SrsState {
    #[allow(dead_code)]
    pub status: String,
    pub box_num: i64,
    pub interval_days: f64,
    pub ease_factor: f64,
    pub repetition_count: i64,
}

#[derive(Debug, Clone)]
pub struct SrsUpdate {
    pub status: String,
    pub box_num: i64,
    pub interval_days: f64,
    pub ease_factor: f64,
    pub repetition_count: i64,
    pub last_reviewed: String,
    pub next_review: String,
}

pub fn calculate_next_srs(current: &SrsState, rating: &str) -> SrsUpdate {
    let ease = if current.ease_factor > 0.0 { current.ease_factor } else { 2.5 };
    let prev_interval = if current.interval_days > 0.0 { current.interval_days } else { 0.0 };
    let mut box_num = current.box_num.clamp(1, 5);
    let interval_days: f64;
    let status: String;

    match rating {
        "again" => {
            box_num = 1;
            interval_days = if prev_interval <= 0.0 { 10.0 / 1440.0 } else { 1.0 };
            status = "learning".to_string();
        }
        "hard" => {
            let base = if prev_interval > 0.0 { prev_interval } else { 1.0 };
            interval_days = ((base * 1.2 * 10.0).round() / 10.0).max(1.0);
            status = "learning".to_string();
        }
        "easy" => {
            box_num = (box_num + 1).min(5);
            let good_days = if prev_interval <= 0.0 {
                3.0
            } else {
                (prev_interval * ease * 10.0).round() / 10.0
            };
            interval_days = if prev_interval <= 0.0 {
                5.0
            } else {
                ((prev_interval * ease * 1.3 * 10.0).round() / 10.0).max(good_days + 1.0)
            };
            status = if box_num >= 5 { "mastered" } else { "learning" }.to_string();
        }
        _ => {
            box_num = (box_num + 1).min(5);
            interval_days = if prev_interval <= 0.0 {
                3.0
            } else {
                let hard_days = ((prev_interval * 1.2 * 10.0).round() / 10.0).max(1.0);
                ((prev_interval * ease * 10.0).round() / 10.0).max(hard_days + 1.0)
            };
            status = if box_num >= 5 { "mastered" } else { "learning" }.to_string();
        }
    }

    let now = Utc::now();
    let millis = (interval_days * 24.0 * 60.0 * 60.0 * 1000.0).round() as i64;
    let next = now + Duration::milliseconds(millis);

    SrsUpdate {
        status,
        box_num,
        interval_days,
        ease_factor: ease,
        repetition_count: current.repetition_count + 1,
        last_reviewed: now.to_rfc3339(),
        next_review: next.to_rfc3339(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_srs_progression_and_reset() {
        let s = SrsState {
            status: "new".into(),
            box_num: 1,
            interval_days: 0.0,
            ease_factor: 2.5,
            repetition_count: 0,
        };
        let r1 = calculate_next_srs(&s, "good");
        assert_eq!(r1.box_num, 2);
        assert_eq!(r1.interval_days, 3.0);
        assert_eq!(r1.status, "learning");

        let r2 = calculate_next_srs(
            &SrsState {
                status: r1.status,
                box_num: 4,
                interval_days: 10.0,
                ease_factor: 2.5,
                repetition_count: 3,
            },
            "good",
        );
        assert_eq!(r2.box_num, 5);
        assert_eq!(r2.status, "mastered");

        let r_again = calculate_next_srs(
            &SrsState {
                status: "learning".into(),
                box_num: 4,
                interval_days: 10.0,
                ease_factor: 2.5,
                repetition_count: 3,
            },
            "again",
        );
        assert_eq!(r_again.box_num, 1);
        assert_eq!(r_again.interval_days, 1.0);
    }

    #[test]
    fn test_srs_invariants_across_all_ratings_and_inputs() {
        for box_in in [0, 1, 2, 5, 99] {
            for interval_in in [-5.0, 0.0, 0.5, 1.0, 14.0] {
                for rating in ["again", "hard", "good", "easy"] {
                    let out = calculate_next_srs(
                        &SrsState {
                            status: "new".into(),
                            box_num: box_in,
                            interval_days: interval_in,
                            ease_factor: 2.5,
                            repetition_count: 0,
                        },
                        rating,
                    );
                    assert!((1..=5).contains(&out.box_num), "box_num out of range: {}", out.box_num);
                    assert!(out.interval_days > 0.0, "interval_days <= 0: {}", out.interval_days);
                    assert!(out.next_review > out.last_reviewed);
                }
                let s = SrsState {
                    status: "new".into(),
                    box_num: box_in,
                    interval_days: interval_in,
                    ease_factor: 2.5,
                    repetition_count: 0,
                };
                let d_again = calculate_next_srs(&s, "again").interval_days;
                let d_hard = calculate_next_srs(&s, "hard").interval_days;
                let d_good = calculate_next_srs(&s, "good").interval_days;
                let d_easy = calculate_next_srs(&s, "easy").interval_days;
                assert!(d_again <= d_hard && d_hard < d_good && d_good < d_easy,
                    "non-monotonic intervals for prev={}: {} <= {} < {} < {}", interval_in, d_again, d_hard, d_good, d_easy);
            }
        }
    }
}
