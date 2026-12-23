use std::collections::HashMap;

use super::{CefrLevel, QuestionType, Skill, TestMode};

pub const GRID_LEN: usize = 61;
pub const THETA_MIN: f64 = 0.5;
pub const THETA_STEP: f64 = 0.1;
pub const IRT_A: f64 = 1.3;
pub const DICTATION_PASS_THRESHOLD: f64 = 0.85;

#[inline]
pub fn grid_theta(k: usize) -> f64 {
    THETA_MIN + THETA_STEP * (k as f64)
}

/// Returns `(normalized_grid, mu_0, sigma_0)` using the warm-start prior.
pub fn init_prior(passive_theta: f64, confidence: f64) -> ([f64; GRID_LEN], f64, f64) {
    init_prior_with_sigma(passive_theta, confidence, 0.0)
}

/// Returns `(normalized_grid, mu_0, sigma_0)` widening the prior when `effective_sigma` is larger.
pub fn init_prior_with_sigma(
    passive_theta: f64,
    confidence: f64,
    effective_sigma: f64,
) -> ([f64; GRID_LEN], f64, f64) {
    let c = confidence.clamp(0.0, 1.0);
    let mu_0 = if c == 0.0 { 2.0 } else { passive_theta.clamp(0.5, 6.5) };
    let sigma_0 = effective_sigma.max(2.0 - 1.1 * c).max(0.1);

    let mut grid = [0.0f64; GRID_LEN];
    let denom = 2.0 * sigma_0 * sigma_0;
    let mut sum = 0.0;
    for (k, slot) in grid.iter_mut().enumerate() {
        let d = grid_theta(k) - mu_0;
        let w = (-(d * d) / denom).exp();
        *slot = w;
        sum += w;
    }

    if sum > 0.0 {
        for slot in &mut grid {
            *slot /= sum;
        }
    } else {
        let u = 1.0 / (GRID_LEN as f64);
        grid.fill(u);
    }

    (grid, mu_0, sigma_0)
}

#[inline]
pub fn guessing_for(question_type: QuestionType) -> f64 {
    match question_type {
        QuestionType::Mcq => 0.25,
        QuestionType::Dictation => 0.0,
        QuestionType::Lextale => 0.5,
    }
}

#[inline]
pub fn is_dictation_correct(accuracy: f64) -> bool {
    accuracy >= DICTATION_PASS_THRESHOLD
}

/// 1PL IRT model with discrimination `a = 1.3` and pseudo-guessing `c`.
#[inline]
pub fn irt_prob_correct(theta: f64, b: f64, guessing_c: f64) -> f64 {
    let c = guessing_c.clamp(0.0, 0.99);
    c + (1.0 - c) / (1.0 + (-IRT_A * (theta - b)).exp())
}

pub fn update_posterior(grid: &mut [f64; GRID_LEN], b: f64, guessing_c: f64, is_correct: bool) {
    let mut next = [0.0f64; GRID_LEN];
    let mut sum = 0.0;
    for k in 0..GRID_LEN {
        let p = irt_prob_correct(grid_theta(k), b, guessing_c);
        let likelihood = if is_correct { p } else { 1.0 - p };
        let w = grid[k] * likelihood;
        next[k] = w;
        sum += w;
    }

    if sum > 0.0 && sum.is_finite() {
        for k in 0..GRID_LEN {
            grid[k] = next[k] / sum;
        }
    }
}

pub fn mean_and_sigma(grid: &[f64; GRID_LEN]) -> (f64, f64) {
    let mut mu = 0.0;
    for (k, &w) in grid.iter().enumerate() {
        mu += grid_theta(k) * w;
    }
    let mut var = 0.0;
    for (k, &w) in grid.iter().enumerate() {
        let d = grid_theta(k) - mu;
        var += d * d * w;
    }
    (mu, var.max(0.0).sqrt())
}

#[inline]
pub fn target_cefr_level(theta: f64) -> u8 {
    theta.round().clamp(1.0, 6.0) as u8
}

#[inline]
pub fn cefr_from_theta(theta: f64) -> CefrLevel {
    CefrLevel::from_theta(theta)
}

/// Blueprint skill selection using round-robin interleaving so all 4 skills
/// are measured evenly as CAT converges, then reinforcing the weakest skill.
pub fn select_next_skill(mode: TestMode, question_index_0based: usize, weakest_skill: Skill) -> Skill {
    const CYCLE: [Skill; 4] = [Skill::Vocab, Skill::Grammar, Skill::Listening, Skill::Reading];
    match mode {
        TestMode::Baseline | TestMode::Full => {
            if question_index_0based < 24 {
                CYCLE[question_index_0based % 4]
            } else {
                weakest_skill
            }
        }
        TestMode::Mini => {
            if question_index_0based < 8 {
                CYCLE[question_index_0based % 4]
            } else {
                weakest_skill
            }
        }
    }
}

pub fn should_stop(mode: TestMode, answered_count: usize, sigma: f64) -> bool {
    match mode {
        TestMode::Baseline | TestMode::Full => {
            answered_count >= 28 || (answered_count >= 16 && sigma < 0.35)
        }
        TestMode::Mini => answered_count >= 10 || (answered_count >= 8 && sigma < 0.32),
    }
}

/// Returns the weakest skill from `(correct, total)` counts; defaults to `Vocab` on empty.
pub fn compute_weakest_skill(skill_stats: &HashMap<String, (usize, usize)>) -> Skill {
    let order = [Skill::Vocab, Skill::Grammar, Skill::Listening, Skill::Reading];
    let mut best_skill = Skill::Vocab;
    let mut lowest_acc = f64::INFINITY;
    for skill in order {
        if let Some(&(correct, total)) = skill_stats.get(skill.as_str()) {
            if total > 0 {
                let acc = (correct as f64) / (total as f64);
                if acc < lowest_acc {
                    lowest_acc = acc;
                    best_skill = skill;
                }
            }
        }
    }
    best_skill
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_all_correct_converges_high() {
        let (mut grid, _, _) = init_prior(2.0, 0.0);
        for _ in 0..16 {
            let (mu, _) = mean_and_sigma(&grid);
            let b = target_cefr_level(mu) as f64;
            update_posterior(&mut grid, b, 0.25, true);
        }
        let (mu, sigma) = mean_and_sigma(&grid);
        assert!(mu >= 5.0, "expected high theta, got {}", mu);
        assert!(sigma < 0.8, "expected tighter sigma, got {}", sigma);
        assert!(matches!(cefr_from_theta(mu), CefrLevel::C1 | CefrLevel::C2));
    }

    #[test]
    fn test_all_wrong_converges_low() {
        let (mut grid, _, _) = init_prior(4.0, 0.5);
        for _ in 0..16 {
            let (mu, _) = mean_and_sigma(&grid);
            let b = target_cefr_level(mu) as f64;
            update_posterior(&mut grid, b, 0.25, false);
        }
        let (mu, _) = mean_and_sigma(&grid);
        assert!(mu < 1.5, "expected A1 theta, got {}", mu);
        assert_eq!(cefr_from_theta(mu), CefrLevel::A1);
    }

    #[test]
    fn test_oscillating_b1_stabilizes_near_b1() {
        let (mut grid, _, _) = init_prior(3.0, 0.4);
        // Answer correctly below/at 3.0 and incorrectly above 3.0
        let pattern = [
            (2.0, true),
            (3.0, true),
            (4.0, false),
            (3.0, false),
            (2.0, true),
            (3.0, true),
            (4.0, false),
            (3.0, true),
            (4.0, false),
            (3.0, false),
            (2.0, true),
            (3.0, true),
            (4.0, false),
            (3.0, true),
        ];
        for (b, ok) in pattern {
            update_posterior(&mut grid, b, 0.25, ok);
        }
        let (mu, sigma) = mean_and_sigma(&grid);
        assert!((2.5..3.5).contains(&mu), "expected B1 theta, got {}", mu);
        assert!(sigma < 0.65, "expected reasonable sigma, got {}", sigma);
        assert_eq!(cefr_from_theta(mu), CefrLevel::B1);
    }

    #[test]
    fn test_blueprint_and_early_stop() {
        assert_eq!(select_next_skill(TestMode::Baseline, 0, Skill::Reading), Skill::Vocab);
        assert_eq!(select_next_skill(TestMode::Baseline, 1, Skill::Reading), Skill::Grammar);
        assert_eq!(select_next_skill(TestMode::Baseline, 2, Skill::Reading), Skill::Listening);
        assert_eq!(select_next_skill(TestMode::Baseline, 3, Skill::Reading), Skill::Reading);
        assert_eq!(select_next_skill(TestMode::Baseline, 4, Skill::Reading), Skill::Vocab);
        assert_eq!(select_next_skill(TestMode::Full, 24, Skill::Grammar), Skill::Grammar);
        assert_eq!(select_next_skill(TestMode::Full, 27, Skill::Listening), Skill::Listening);

        assert_eq!(select_next_skill(TestMode::Mini, 0, Skill::Vocab), Skill::Vocab);
        assert_eq!(select_next_skill(TestMode::Mini, 1, Skill::Vocab), Skill::Grammar);
        assert_eq!(select_next_skill(TestMode::Mini, 2, Skill::Vocab), Skill::Listening);
        assert_eq!(select_next_skill(TestMode::Mini, 3, Skill::Vocab), Skill::Reading);
        assert_eq!(select_next_skill(TestMode::Mini, 8, Skill::Reading), Skill::Reading);

        assert!(!should_stop(TestMode::Baseline, 15, 0.20));
        assert!(should_stop(TestMode::Baseline, 16, 0.34));
        assert!(!should_stop(TestMode::Baseline, 16, 0.35));
        assert!(should_stop(TestMode::Baseline, 28, 1.0));

        assert!(!should_stop(TestMode::Mini, 7, 0.20));
        assert!(should_stop(TestMode::Mini, 8, 0.31));
        assert!(should_stop(TestMode::Mini, 10, 1.0));
    }

    #[test]
    fn test_cefr_label_thresholds() {
        assert_eq!(cefr_from_theta(1.49), CefrLevel::A1);
        assert_eq!(cefr_from_theta(1.50), CefrLevel::A2);
        assert_eq!(cefr_from_theta(2.49), CefrLevel::A2);
        assert_eq!(cefr_from_theta(2.50), CefrLevel::B1);
        assert_eq!(cefr_from_theta(3.49), CefrLevel::B1);
        assert_eq!(cefr_from_theta(3.50), CefrLevel::B2);
        assert_eq!(cefr_from_theta(4.49), CefrLevel::B2);
        assert_eq!(cefr_from_theta(4.50), CefrLevel::C1);
        assert_eq!(cefr_from_theta(5.49), CefrLevel::C1);
        assert_eq!(cefr_from_theta(5.50), CefrLevel::C2);
    }

    #[test]
    fn test_dictation_threshold_and_prior() {
        assert!(!is_dictation_correct(0.84));
        assert!(is_dictation_correct(0.85));
        assert_eq!(guessing_for(QuestionType::Mcq), 0.25);
        assert_eq!(guessing_for(QuestionType::Dictation), 0.0);

        let (grid, mu0, sigma0) = init_prior(3.5, 0.0);
        let sum: f64 = grid.iter().sum();
        assert!((sum - 1.0).abs() < 1e-9);
        assert_eq!(mu0, 2.0);
        assert!((sigma0 - 2.0).abs() < 1e-9);
    }

    #[test]
    fn test_init_prior_with_sigma_widens_prior() {
        let (narrow_grid, narrow_mu, narrow_sigma0) = init_prior(3.0, 1.0);
        let (wide_grid, wide_mu, wide_sigma0) = init_prior_with_sigma(3.0, 1.0, 1.5);
        assert!((narrow_mu - wide_mu).abs() < 1e-9);
        assert!((narrow_sigma0 - 0.9).abs() < 1e-9);
        assert!((wide_sigma0 - 1.5).abs() < 1e-9);
        let (_, narrow_post_sigma) = mean_and_sigma(&narrow_grid);
        let (_, wide_post_sigma) = mean_and_sigma(&wide_grid);
        assert!(wide_post_sigma > narrow_post_sigma);
        let sum: f64 = wide_grid.iter().sum();
        assert!((sum - 1.0).abs() < 1e-9);
    }
}
