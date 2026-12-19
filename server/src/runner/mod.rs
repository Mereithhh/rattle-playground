pub mod mock;
pub mod sandbox;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use async_trait::async_trait;
use tokio::sync::broadcast;

use crate::models::{Dialect, ExecutionMode, ExecutionResult, StageEvent};
use crate::validate::is_safe_job_id;

#[derive(Debug, Clone)]
pub struct JobRequest {
    pub job_id: String,
    pub mode: ExecutionMode,
    pub dialect: Dialect,
    pub files: HashMap<String, String>,
    pub include_asm: bool,
}

#[derive(Debug, Clone)]
pub enum JobEvent {
    Stage(StageEvent),
    Complete(ExecutionResult),
}

#[async_trait]
pub trait ExecutionEngine: Send + Sync {
    fn backend_name(&self) -> &'static str;
    fn is_mock(&self) -> bool;
    async fn execute(&self, req: JobRequest, tx: broadcast::Sender<JobEvent>) -> ExecutionResult;
    fn resolve_binary(&self, job_id: &str) -> Option<PathBuf>;
}

/// Manages ephemeral compiled binaries under `bin_dir/<job_id>/app` for live interactive play.
#[derive(Clone)]
pub struct BinStore {
    root: PathBuf,
    ttl: Duration,
}

impl BinStore {
    pub fn new(root: PathBuf, ttl_secs: u64) -> Self {
        let _ = std::fs::create_dir_all(&root);
        Self {
            root,
            ttl: Duration::from_secs(ttl_secs),
        }
    }

    pub fn store_binary(&self, job_id: &str, src_bin: &Path) -> Result<PathBuf, String> {
        if !is_safe_job_id(job_id) {
            return Err("invalid job_id".to_string());
        }
        let dir = self.root.join(job_id);
        std::fs::create_dir_all(&dir).map_err(|e| format!("create bin dir: {e}"))?;
        let dst = dir.join("app");
        std::fs::copy(src_bin, &dst).map_err(|e| format!("copy bin: {e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&dst, std::fs::Permissions::from_mode(0o755));
        }
        Ok(dst)
    }

    pub fn resolve(&self, job_id: &str) -> Option<PathBuf> {
        if !is_safe_job_id(job_id) {
            return None;
        }
        let path = self.root.join(job_id).join("app");
        if path.is_file() {
            Some(path)
        } else {
            None
        }
    }

    pub fn cleanup_expired(&self) -> usize {
        let Ok(entries) = std::fs::read_dir(&self.root) else {
            return 0;
        };
        let now = SystemTime::now();
        let mut removed = 0usize;
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let expired = entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|mtime| now.duration_since(mtime).ok())
                .map(|age| age > self.ttl)
                .unwrap_or(false);
            if expired && std::fs::remove_dir_all(&path).is_ok() {
                removed += 1;
            }
        }
        removed
    }
}
