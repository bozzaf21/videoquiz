use chrono::{Duration, Utc};

#[derive(Debug, Clone)]
pub struct SrsState {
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
    let mut box_num = if current.box_num > 0 { current.box_num } else { 1 };
    let interval_days: f64;
    let status: String;

    match rating {
        "again" => {
            box_num = 1;
            interval_days = 1.0;
            status = "learning".to_string();
        }
        "hard" => {
            let base = if prev_interval > 0.0 { prev_interval } else { 1.0 };
            interval_days = ((base * 1.2 * 10.0).round() / 10.0).max(1.0);
            status = "learning".to_string();
        }
        _ => {
            box_num = (box_num + 1).min(5);
            interval_days = if prev_interval <= 0.0 {
                1.0
            } else {
                (prev_interval * ease * 10.0).round() / 10.0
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
        assert_eq!(r1.interval_days, 1.0);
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
}
