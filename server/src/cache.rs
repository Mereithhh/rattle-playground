use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use rand::Rng;
use rusqlite::{params, Connection, OptionalExtension};

use crate::models::{Dialect, ExecutionMode, ExecutionResult, ShareDetail, ShareResponse};
use crate::validate::compute_cache_key;

const MAX_CACHE_ENTRIES: i64 = 50_000;
const EVICT_BATCH: i64 = 5_000;
const BASE62: &[u8] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

#[derive(Clone)]
pub struct CacheStore {
    conn: Arc<Mutex<Connection>>,
    public_base_url: String,
    rattle_commit: String,
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn generate_slug() -> String {
    let mut rng = rand::thread_rng();
    (0..7)
        .map(|_| BASE62[rng.gen_range(0..BASE62.len())] as char)
        .collect()
}

fn parse_mode(s: &str) -> ExecutionMode {
    match s {
        "fast_run" => ExecutionMode::FastRun,
        "antt_check" => ExecutionMode::AnttCheck,
        _ => ExecutionMode::ProveAndRun,
    }
}

fn parse_dialect(s: &str) -> Dialect {
    match s {
        "rust" => Dialect::Rust,
        _ => Dialect::Rattle,
    }
}

impl CacheStore {
    pub fn open(
        path: &Path,
        public_base_url: String,
        rattle_commit: String,
    ) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("failed to create db dir {:?}: {e}", parent))?;
            }
        }

        let conn =
            Connection::open(path).map_err(|e| format!("failed to open sqlite {:?}: {e}", path))?;

        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA busy_timeout = 5000;
             PRAGMA foreign_keys = ON;

             CREATE TABLE IF NOT EXISTS cache_entries (
               hash         TEXT PRIMARY KEY,
               mode         TEXT NOT NULL,
               result_json  TEXT NOT NULL,
               created_at   INTEGER NOT NULL,
               last_hit_at  INTEGER NOT NULL,
               hit_count    INTEGER NOT NULL DEFAULT 1
             );

             CREATE INDEX IF NOT EXISTS idx_cache_last_hit
               ON cache_entries (last_hit_at);

             CREATE TABLE IF NOT EXISTS snippets (
               id           TEXT PRIMARY KEY,
               content_hash TEXT NOT NULL UNIQUE,
               mode         TEXT NOT NULL,
               dialect      TEXT NOT NULL,
               files_json   TEXT NOT NULL,
               title        TEXT,
               created_at   INTEGER NOT NULL,
               views        INTEGER NOT NULL DEFAULT 0
             );",
        )
        .map_err(|e| format!("failed to initialize sqlite schema: {e}"))?;

        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            public_base_url: public_base_url.trim_end_matches('/').to_string(),
            rattle_commit,
        })
    }

    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, String> {
        let conn =
            Connection::open_in_memory().map_err(|e| format!("open_in_memory failed: {e}"))?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS cache_entries (
               hash         TEXT PRIMARY KEY,
               mode         TEXT NOT NULL,
               result_json  TEXT NOT NULL,
               created_at   INTEGER NOT NULL,
               last_hit_at  INTEGER NOT NULL,
               hit_count    INTEGER NOT NULL DEFAULT 1
             );
             CREATE INDEX IF NOT EXISTS idx_cache_last_hit
               ON cache_entries (last_hit_at);
             CREATE TABLE IF NOT EXISTS snippets (
               id           TEXT PRIMARY KEY,
               content_hash TEXT NOT NULL UNIQUE,
               mode         TEXT NOT NULL,
               dialect      TEXT NOT NULL,
               files_json   TEXT NOT NULL,
               title        TEXT,
               created_at   INTEGER NOT NULL,
               views        INTEGER NOT NULL DEFAULT 0
             );",
        )
        .map_err(|e| format!("schema init failed: {e}"))?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            public_base_url: "https://rattle.mereith.dev".to_string(),
            rattle_commit: "3237c14".to_string(),
        })
    }

    pub async fn get_cache(&self, hash: String) -> Result<Option<ExecutionResult>, String> {
        let conn = self.conn.clone();
        tokio::task::spawn_blocking(move || {
            let guard = conn.lock().map_err(|_| "sqlite mutex poisoned".to_string())?;
            let row: Option<String> = guard
                .query_row(
                    "SELECT result_json FROM cache_entries WHERE hash = ?1",
                    params![&hash],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| format!("cache lookup failed: {e}"))?;

            if let Some(json) = row {
                let ts = now_secs();
                let _ = guard.execute(
                    "UPDATE cache_entries SET last_hit_at = ?1, hit_count = hit_count + 1 WHERE hash = ?2",
                    params![ts, &hash],
                );
                let mut res: ExecutionResult = serde_json::from_str(&json)
                    .map_err(|e| format!("failed to parse cached result: {e}"))?;
                res.cached = true;
                return Ok(Some(res));
            }
            Ok(None)
        })
        .await
        .map_err(|e| format!("spawn_blocking failed: {e}"))?
    }

    pub async fn put_cache(
        &self,
        hash: String,
        mode: ExecutionMode,
        result: ExecutionResult,
    ) -> Result<(), String> {
        let conn = self.conn.clone();
        tokio::task::spawn_blocking(move || {
            let json = serde_json::to_string(&result)
                .map_err(|e| format!("failed to serialize result: {e}"))?;
            let ts = now_secs();
            let guard = conn.lock().map_err(|_| "sqlite mutex poisoned".to_string())?;
            guard
                .execute(
                    "INSERT INTO cache_entries (hash, mode, result_json, created_at, last_hit_at, hit_count)
                     VALUES (?1, ?2, ?3, ?4, ?4, 1)
                     ON CONFLICT(hash) DO UPDATE SET
                       result_json = excluded.result_json,
                       last_hit_at = excluded.last_hit_at,
                       hit_count = hit_count + 1",
                    params![hash, mode.as_str(), json, ts],
                )
                .map_err(|e| format!("cache insert failed: {e}"))?;

            Self::evict_lru_locked(&guard, MAX_CACHE_ENTRIES, EVICT_BATCH);
            Ok(())
        })
        .await
        .map_err(|e| format!("spawn_blocking failed: {e}"))?
    }

    fn evict_lru_locked(conn: &Connection, max_entries: i64, evict_batch: i64) {
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM cache_entries", [], |r| r.get(0))
            .unwrap_or(0);
        if count > max_entries {
            let to_delete = (count - max_entries).max(evict_batch);
            let _ = conn.execute(
                "DELETE FROM cache_entries WHERE hash IN (
                   SELECT hash FROM cache_entries ORDER BY last_hit_at ASC LIMIT ?1
                 )",
                params![to_delete],
            );
        }
    }

    pub async fn create_snippet(
        &self,
        content_hash: String,
        mode: ExecutionMode,
        dialect: Dialect,
        files: HashMap<String, String>,
        title: Option<String>,
    ) -> Result<ShareResponse, String> {
        let conn = self.conn.clone();
        let base_url = self.public_base_url.clone();
        tokio::task::spawn_blocking(move || {
            let guard = conn.lock().map_err(|_| "sqlite mutex poisoned".to_string())?;

            let existing: Option<String> = guard
                .query_row(
                    "SELECT id FROM snippets WHERE content_hash = ?1",
                    params![&content_hash],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| format!("snippet dedup query failed: {e}"))?;

            if let Some(id) = existing {
                return Ok(ShareResponse {
                    url: format!("{base_url}/s/{id}"),
                    id,
                });
            }

            let files_json = serde_json::to_string(&files)
                .map_err(|e| format!("failed to serialize files: {e}"))?;
            let clean_title = title.and_then(|t| {
                let s = t.trim().chars().take(120).collect::<String>();
                if s.is_empty() {
                    None
                } else {
                    Some(s)
                }
            });
            let ts = now_secs();

            for _ in 0..8 {
                let id = generate_slug();
                let res = guard.execute(
                    "INSERT INTO snippets (id, content_hash, mode, dialect, files_json, title, created_at, views)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0)",
                    params![
                        &id,
                        &content_hash,
                        mode.as_str(),
                        dialect.as_str(),
                        &files_json,
                        &clean_title,
                        ts
                    ],
                );
                match res {
                    Ok(_) => {
                        return Ok(ShareResponse {
                            url: format!("{base_url}/s/{id}"),
                            id,
                        });
                    }
                    Err(rusqlite::Error::SqliteFailure(err, _))
                        if err.extended_code == rusqlite::ffi::SQLITE_CONSTRAINT_PRIMARYKEY =>
                    {
                        continue;
                    }
                    Err(e) => return Err(format!("snippet insert failed: {e}")),
                }
            }

            Err("failed to allocate unique share slug".to_string())
        })
        .await
        .map_err(|e| format!("spawn_blocking failed: {e}"))?
    }

    pub async fn get_snippet(&self, id: String) -> Result<Option<ShareDetail>, String> {
        let conn = self.conn.clone();
        let commit = self.rattle_commit.clone();
        tokio::task::spawn_blocking(move || {
            let guard = conn.lock().map_err(|_| "sqlite mutex poisoned".to_string())?;
            let row = guard
                .query_row(
                    "SELECT id, mode, dialect, files_json, title, created_at, views
                     FROM snippets WHERE id = ?1",
                    params![&id],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                            r.get::<_, Option<String>>(4)?,
                            r.get::<_, i64>(5)?,
                            r.get::<_, i64>(6)?,
                        ))
                    },
                )
                .optional()
                .map_err(|e| format!("snippet lookup failed: {e}"))?;

            let Some((sid, mode_s, dialect_s, files_json, title, created_at, views)) = row else {
                return Ok(None);
            };

            let _ = guard.execute(
                "UPDATE snippets SET views = views + 1 WHERE id = ?1",
                params![&sid],
            );

            let mode = parse_mode(&mode_s);
            let dialect = parse_dialect(&dialect_s);
            let files: HashMap<String, String> = serde_json::from_str(&files_json)
                .map_err(|e| format!("failed to parse snippet files: {e}"))?;

            let cache_key = compute_cache_key(&commit, mode, dialect, &files);
            let cached_json: Option<String> = guard
                .query_row(
                    "SELECT result_json FROM cache_entries WHERE hash = ?1",
                    params![cache_key],
                    |r| r.get(0),
                )
                .optional()
                .unwrap_or(None);

            let cached_result = cached_json.and_then(|j| {
                let mut res: ExecutionResult = serde_json::from_str(&j).ok()?;
                res.cached = true;
                Some(res)
            });

            Ok(Some(ShareDetail {
                id: sid,
                mode,
                dialect,
                files,
                title,
                created_at,
                views: views + 1,
                cached_result,
            }))
        })
        .await
        .map_err(|e| format!("spawn_blocking failed: {e}"))?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{ExecutionStatus, Verdict};

    #[tokio::test]
    async fn cache_roundtrip_and_share_dedup() {
        let store = CacheStore::open_in_memory().unwrap();
        let mut files = HashMap::new();
        files.insert("src/main.rt".to_string(), "fn main() {}".to_string());

        let result = ExecutionResult {
            job_id: Some("job1".to_string()),
            status: ExecutionStatus::Proved,
            cached: false,
            verdict: Verdict {
                proved: true,
                axioms: vec![],
                unconfined: false,
                stages_ms: Default::default(),
            },
            stdout: "ok\n".to_string(),
            stderr: String::new(),
            exit_code: 0,
            diagnostics: vec![],
            assembly: None,
            rattle_commit: "3237c14".to_string(),
            playable: false,
            visual: None,
        };

        let key = compute_cache_key("3237c14", ExecutionMode::ProveAndRun, Dialect::Rattle, &files);
        store
            .put_cache(key.clone(), ExecutionMode::ProveAndRun, result)
            .await
            .unwrap();

        let hit = store.get_cache(key).await.unwrap().expect("cache hit");
        assert!(hit.cached);
        assert_eq!(hit.status, ExecutionStatus::Proved);

        let s1 = store
            .create_snippet(
                "hash123".to_string(),
                ExecutionMode::ProveAndRun,
                Dialect::Rattle,
                files.clone(),
                Some("Test".to_string()),
            )
            .await
            .unwrap();
        let s2 = store
            .create_snippet(
                "hash123".to_string(),
                ExecutionMode::ProveAndRun,
                Dialect::Rattle,
                files,
                Some("Test 2".to_string()),
            )
            .await
            .unwrap();
        assert_eq!(s1.id, s2.id);

        let detail = store.get_snippet(s1.id.clone()).await.unwrap().unwrap();
        assert_eq!(detail.views, 1);
        assert!(detail.cached_result.is_some());
    }
}
