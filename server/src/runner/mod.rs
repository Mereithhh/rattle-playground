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
    pub cache_key: String,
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
    fn restore_playable(&self, cache_key: &str, job_id: &str) -> bool;
    async fn ensure_playable_binary(
        &self,
        cache_key: &str,
        job_id: &str,
        req: &crate::models::ExecuteRequest,
    ) -> Result<String, String>;
}

/// Manages ephemeral compiled binaries under `bin_dir/<job_id>/app` and persistent
/// cache-keyed playable binaries under `persistent_root/<cache_key>/app`.
#[derive(Clone)]
pub struct BinStore {
    root: PathBuf,
    persistent_root: PathBuf,
    ttl: Duration,
}

fn is_safe_cache_key(key: &str) -> bool {
    !key.is_empty() && key.len() <= 128 && key.chars().all(|c| c.is_ascii_hexdigit())
}

impl BinStore {
    pub fn new(root: PathBuf, persistent_root: PathBuf, ttl_secs: u64) -> Self {
        let _ = std::fs::create_dir_all(&root);
        let _ = std::fs::create_dir_all(&persistent_root);
        Self {
            root,
            persistent_root,
            ttl: Duration::from_secs(ttl_secs),
        }
    }

    fn copy_executable(src_bin: &Path, dir: &Path) -> Result<PathBuf, String> {
        std::fs::create_dir_all(dir).map_err(|e| format!("create bin dir: {e}"))?;
        let dst = dir.join("app");
        let tmp = dir.join("app.tmp");
        std::fs::copy(src_bin, &tmp).map_err(|e| format!("copy bin: {e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755));
        }
        std::fs::rename(&tmp, &dst).map_err(|e| format!("rename bin: {e}"))?;
        Ok(dst)
    }

    pub fn store_binary(&self, job_id: &str, src_bin: &Path) -> Result<PathBuf, String> {
        if !is_safe_job_id(job_id) {
            return Err("invalid job_id".to_string());
        }
        Self::copy_executable(src_bin, &self.root.join(job_id))
    }

    pub fn store_persistent(&self, cache_key: &str, src_bin: &Path) -> Result<PathBuf, String> {
        if !is_safe_cache_key(cache_key) {
            return Err("invalid cache_key".to_string());
        }
        Self::copy_executable(src_bin, &self.persistent_root.join(cache_key))
    }

    pub fn resolve_persistent(&self, cache_key: &str) -> Option<PathBuf> {
        if !is_safe_cache_key(cache_key) {
            return None;
        }
        let path = self.persistent_root.join(cache_key).join("app");
        if path.is_file() {
            Some(path)
        } else {
            None
        }
    }

    pub fn restore_to_job(&self, cache_key: &str, job_id: &str) -> Option<PathBuf> {
        if !is_safe_job_id(job_id) {
            return None;
        }
        if let Some(existing) = self.resolve(job_id) {
            return Some(existing);
        }
        let src = self.resolve_persistent(cache_key)?;
        self.store_binary(job_id, &src).ok()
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
