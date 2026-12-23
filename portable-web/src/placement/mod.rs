pub mod cat;
pub mod generator;
pub mod passive;

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum CefrLevel {
    A1,
    A2,
    B1,
    B2,
    C1,
    C2,
}

impl CefrLevel {
    pub fn as_u8(self) -> u8 {
        match self {
            Self::A1 => 1,
            Self::A2 => 2,
            Self::B1 => 3,
            Self::B2 => 4,
            Self::C1 => 5,
            Self::C2 => 6,
        }
    }

    pub fn from_u8(level: u8) -> Self {
        match level {
            0 | 1 => Self::A1,
            2 => Self::A2,
            3 => Self::B1,
            4 => Self::B2,
            5 => Self::C1,
            _ => Self::C2,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::A1 => "A1",
            Self::A2 => "A2",
            Self::B1 => "B1",
            Self::B2 => "B2",
            Self::C1 => "C1",
            Self::C2 => "C2",
        }
    }

    pub fn from_str_lossy(s: &str) -> Option<Self> {
        match s.trim().to_ascii_uppercase().as_str() {
            "A1" => Some(Self::A1),
            "A2" => Some(Self::A2),
            "B1" => Some(Self::B1),
            "B2" => Some(Self::B2),
            "C1" => Some(Self::C1),
            "C2" => Some(Self::C2),
            _ => None,
        }
    }

    pub fn from_theta(theta: f64) -> Self {
        if theta < 1.5 {
            Self::A1
        } else if theta < 2.5 {
            Self::A2
        } else if theta < 3.5 {
            Self::B1
        } else if theta < 4.5 {
            Self::B2
        } else if theta < 5.5 {
            Self::C1
        } else {
            Self::C2
        }
    }

    pub fn midpoint(self) -> f64 {
        self.as_u8() as f64
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Skill {
    Vocab,
    Grammar,
    Listening,
    Reading,
}

impl Skill {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Vocab => "vocab",
            Self::Grammar => "grammar",
            Self::Listening => "listening",
            Self::Reading => "reading",
        }
    }

    pub fn from_str_lossy(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "vocab" => Some(Self::Vocab),
            "grammar" => Some(Self::Grammar),
            "listening" => Some(Self::Listening),
            "reading" => Some(Self::Reading),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum QuestionType {
    Mcq,
    Dictation,
    Lextale,
}

impl QuestionType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Mcq => "mcq",
            Self::Dictation => "dictation",
            Self::Lextale => "lextale",
        }
    }

    pub fn from_str_lossy(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "mcq" => Some(Self::Mcq),
            "dictation" => Some(Self::Dictation),
            "lextale" => Some(Self::Lextale),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TestMode {
    Baseline,
    Mini,
    Full,
}

impl TestMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Baseline => "baseline",
            Self::Mini => "mini",
            Self::Full => "full",
        }
    }

    pub fn from_str_lossy(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "baseline" => Some(Self::Baseline),
            "mini" => Some(Self::Mini),
            "full" => Some(Self::Full),
            _ => None,
        }
    }

    pub fn min_questions(self) -> usize {
        match self {
            Self::Mini => 8,
            Self::Baseline | Self::Full => 16,
        }
    }

    pub fn max_questions(self) -> usize {
        match self {
            Self::Mini => 10,
            Self::Baseline | Self::Full => 28,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TriggerKind {
    None,
    Baseline,
    Mini,
    Full,
}

impl TriggerKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Baseline => "baseline",
            Self::Mini => "mini",
            Self::Full => "full",
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct QuestionPayload {
    #[serde(default)]
    pub options: Vec<String>,
    #[serde(default)]
    pub correct_index: Option<usize>,
    #[serde(default)]
    pub answer_text: Option<String>,
    #[serde(default)]
    pub explanation: String,
    #[serde(default)]
    pub target_word: Option<String>,
    #[serde(default)]
    pub grammar_point: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlacementQuestion {
    pub id: i64,
    pub skill: Skill,
    pub question_type: QuestionType,
    pub cefr_level: u8,
    pub prompt_text: String,
    pub payload: QuestionPayload,
    pub audio_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlacementSummary {
    pub session_id: i64,
    pub mode: TestMode,
    pub estimated_cefr: CefrLevel,
    pub theta: f64,
    pub sigma: f64,
    pub question_count: usize,
    pub skill_scores: HashMap<String, f64>,
    pub anchor_delta: Option<f64>,
}

/// Shared CEFR target rank (1=A1 .. 6=C2) from user_cefr_profile.
/// Prefers anchor_cefr, falls back to rounded passive_theta, defaults to 1 (A1).
pub fn get_user_target_rank(conn: &rusqlite::Connection, user_id: &str) -> i64 {
    let row: Option<(Option<String>, f64)> = conn
        .query_row(
            "SELECT anchor_cefr, passive_theta FROM user_cefr_profile WHERE user_id = ?1",
            rusqlite::params![user_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok();
    match row {
        Some((Some(ref cefr), _)) => CefrLevel::from_str_lossy(cefr)
            .map(|c| c.as_u8() as i64)
            .unwrap_or(1),
        Some((None, theta)) => theta.round().clamp(1.0, 6.0) as i64,
        None => 1,
    }
}
