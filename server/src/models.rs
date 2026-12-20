use std::collections::HashMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone)]
pub struct AppConfig {
    pub bind_addr: String,
    pub static_dir: PathBuf,
    pub content_file: PathBuf,
    pub db_path: PathBuf,
    pub mock_mode: bool,
    pub rattle_ro_dir: PathBuf,
    pub rattle_commit: String,
    pub bin_ttl_secs: u64,
    pub public_base_url: String,
    pub bin_dir: PathBuf,
    pub play_bins_dir: PathBuf,
}

impl AppConfig {
    pub fn from_env() -> Self {
        let bind_addr =
            std::env::var("BIND_ADDR").unwrap_or_else(|_| "127.0.0.1:8080".to_string());
        let static_dir = PathBuf::from(
            std::env::var("STATIC_DIR").unwrap_or_else(|_| "../web/dist".to_string()),
        );
        let content_file = PathBuf::from(
            std::env::var("CONTENT_FILE").unwrap_or_else(|_| "../content/lessons.json".to_string()),
        );
        let db_path = PathBuf::from(
            std::env::var("DB_PATH")
                .unwrap_or_else(|_| "./data/rattle-playground.sqlite".to_string()),
        );
        let mock_mode = std::env::var("RATTLE_MOCK")
            .map(|v| matches!(v.as_str(), "1" | "true" | "TRUE" | "yes" | "YES"))
            .unwrap_or(false);
        let rattle_ro_dir = PathBuf::from(
            std::env::var("RATTLE_RO_DIR").unwrap_or_else(|_| "/opt/rattle-ro".to_string()),
        );
        let rattle_commit =
            std::env::var("RATTLE_COMMIT").unwrap_or_else(|_| "3237c14".to_string());
        let bin_ttl_secs = std::env::var("BIN_TTL_SECS")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(3600);
        let public_base_url = std::env::var("PUBLIC_BASE_URL")
            .unwrap_or_else(|_| "https://rattle.mereith.dev".to_string());
        let bin_dir = PathBuf::from(
            std::env::var("BIN_DIR").unwrap_or_else(|_| "/tmp/rattle-bins".to_string()),
        );
        let play_bins_dir = std::env::var("PLAY_BINS_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|_| {
                db_path
                    .parent()
                    .filter(|p| !p.as_os_str().is_empty())
                    .map(|p| p.join("play-bins"))
                    .unwrap_or_else(|| PathBuf::from("./data/play-bins"))
            });

        Self {
            bind_addr,
            static_dir,
            content_file,
            db_path,
            mock_mode,
            rattle_ro_dir,
            rattle_commit,
            bin_ttl_secs,
            public_base_url,
            bin_dir,
            play_bins_dir,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExecutionMode {
    ProveAndRun,
    FastRun,
    AnttCheck,
}

impl ExecutionMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::ProveAndRun => "prove_and_run",
            Self::FastRun => "fast_run",
            Self::AnttCheck => "antt_check",
        }
    }

    pub fn is_proof_lane(&self) -> bool {
        matches!(self, Self::ProveAndRun)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Dialect {
    Rattle,
    Rust,
}

impl Dialect {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Rattle => "rattle",
            Self::Rust => "rust",
        }
    }
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize)]
pub struct ExecuteRequest {
    pub mode: ExecutionMode,
    pub dialect: Dialect,
    pub files: HashMap<String, String>,
    #[serde(default = "default_true")]
    pub include_asm: bool,
    #[serde(default)]
    #[allow(dead_code)]
    pub turnstile_token: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ExecuteAcceptedResponse {
    pub job_id: String,
    pub queue_position: usize,
    pub stream_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ExecutionStatus {
    Proved,
    ProofFailed,
    CompileError,
    RuntimeError,
    Timeout,
    UnprovedOk,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StageDurations {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub contracts: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub typing: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub theorem: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub verdict: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub compiling: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run: Option<u64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Verdict {
    pub proved: bool,
    pub axioms: Vec<String>,
    pub unconfined: bool,
    pub stages_ms: StageDurations,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Diagnostic {
    pub file: String,
    pub line: usize,
    pub col: usize,
    pub severity: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FrameEntry {
    pub width: usize,
    pub height: usize,
    pub rows: Vec<String>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub meta: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TelemetrySample {
    pub tick: i64,
    pub alt: f64,
    pub vel: f64,
    pub fuel: f64,
    pub thrust: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum VisualOutput {
    Frames {
        format: String,
        width: usize,
        height: usize,
        frames: Vec<FrameEntry>,
    },
    Ppm {
        width: usize,
        height: usize,
        max_val: u16,
        pixels: Vec<u8>,
    },
    Telemetry {
        samples: Vec<TelemetrySample>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExecutionResult {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub job_id: Option<String>,
    pub status: ExecutionStatus,
    pub cached: bool,
    pub verdict: Verdict,
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
    pub diagnostics: Vec<Diagnostic>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assembly: Option<String>,
    pub rattle_commit: String,
    #[serde(default)]
    pub playable: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visual: Option<VisualOutput>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StageEvent {
    pub stage: String,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct HealthResponse {
    pub ok: bool,
    pub rattle_commit: String,
    pub mode_backend: String,
    pub fast_busy: usize,
    pub proof_busy: usize,
    pub proof_queue: usize,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ShareRequest {
    pub mode: ExecutionMode,
    pub dialect: Dialect,
    pub files: HashMap<String, String>,
    #[serde(default)]
    pub title: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ShareResponse {
    pub id: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ShareDetail {
    pub id: String,
    pub mode: ExecutionMode,
    pub dialect: Dialect,
    pub files: HashMap<String, String>,
    pub title: Option<String>,
    pub created_at: i64,
    pub views: i64,
    pub cached_result: Option<ExecutionResult>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ApiErrorBody {
    pub error: String,
    pub recovery: String,
}
