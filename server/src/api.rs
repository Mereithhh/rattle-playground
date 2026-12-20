use std::collections::HashMap;
use std::convert::Infallible;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{any, get, post};
use axum::{Json, Router};
use futures_util::stream::{self, Stream};
use futures_util::StreamExt;
use tokio::sync::{broadcast, RwLock, Semaphore};
use tokio_stream::wrappers::BroadcastStream;
use tower_http::cors::{Any, CorsLayer};
use tower_http::services::ServeDir;
use tower_http::trace::TraceLayer;
use ulid::Ulid;

use crate::cache::CacheStore;
use crate::models::{
    ApiErrorBody, AppConfig, ExecuteAcceptedResponse, ExecuteRequest, ExecutionResult,
    HealthResponse, ShareRequest, StageEvent,
};
use crate::runner::{ExecutionEngine, JobEvent, JobRequest};
use crate::validate::{
    compute_cache_key, compute_share_hash, validate_files, validate_mode_files,
};
use crate::ws_play::ws_play_handler;

pub const FAST_CONCURRENCY: usize = 4;
pub const PROOF_CONCURRENCY: usize = 2;
pub const MAX_PROOF_QUEUE: usize = 16;

struct JobRecord {
    tx: broadcast::Sender<JobEvent>,
    history: Vec<StageEvent>,
    completed: Option<ExecutionResult>,
}

#[derive(Clone)]
pub struct AppState {
    pub config: AppConfig,
    pub cache: CacheStore,
    pub engine: Arc<dyn ExecutionEngine>,
    pub fast_sem: Arc<Semaphore>,
    pub proof_sem: Arc<Semaphore>,
    pub fast_busy: Arc<AtomicUsize>,
    pub proof_busy: Arc<AtomicUsize>,
    pub proof_queue: Arc<AtomicUsize>,
    jobs: Arc<RwLock<HashMap<String, Arc<RwLock<JobRecord>>>>>,
}

impl AppState {
    pub fn new(config: AppConfig, cache: CacheStore, engine: Arc<dyn ExecutionEngine>) -> Self {
        Self {
            config,
            cache,
            engine,
            fast_sem: Arc::new(Semaphore::new(FAST_CONCURRENCY)),
            proof_sem: Arc::new(Semaphore::new(PROOF_CONCURRENCY)),
            fast_busy: Arc::new(AtomicUsize::new(0)),
            proof_busy: Arc::new(AtomicUsize::new(0)),
            proof_queue: Arc::new(AtomicUsize::new(0)),
            jobs: Arc::new(RwLock::new(HashMap::new())),
        }
    }
}

pub fn build_router(state: AppState) -> Router {
    let static_dir = state.config.static_dir.clone();
    let index_file = static_dir.join("index.html");
    let serve_dir = ServeDir::new(static_dir);
    let fallback_index = index_file.clone();

    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    Router::new()
        .route("/api/v1/health", get(health_handler))
        .route("/api/v1/lessons", get(lessons_handler))
        .route("/api/v1/execute", post(execute_handler))
        .route("/api/v1/jobs/:id/stream", get(job_stream_handler))
        .route("/api/v1/play/prepare", post(play_prepare_handler))
        .route("/api/v1/play/:id", get(ws_play_handler))
        .route("/api/v1/share", post(share_create_handler))
        .route("/api/v1/share/:id", get(share_get_handler))
        .route("/api/*path", any(api_not_found_handler))
        .fallback_service(serve_dir.fallback(get(move || {
            let path = fallback_index.clone();
            async move { spa_index_handler(path).await }
        })))
        .layer(cors)
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

async fn api_not_found_handler() -> Response {
    (
        StatusCode::NOT_FOUND,
        Json(ApiErrorBody {
            error: "API endpoint not found.".to_string(),
            recovery: "Check the request path and try again.".to_string(),
        }),
    )
        .into_response()
}

async fn spa_index_handler(index_file: std::path::PathBuf) -> Response {
    match tokio::fs::read_to_string(&index_file).await {
        Ok(html) => (StatusCode::OK, Html(html)).into_response(),
        Err(_) => (StatusCode::NOT_FOUND, "index.html not found").into_response(),
    }
}

async fn health_handler(State(state): State<AppState>) -> Json<HealthResponse> {
    Json(HealthResponse {
        ok: true,
        rattle_commit: state.config.rattle_commit.clone(),
        mode_backend: state.engine.backend_name().to_string(),
        fast_busy: state.fast_busy.load(Ordering::Relaxed),
        proof_busy: state.proof_busy.load(Ordering::Relaxed),
        proof_queue: state.proof_queue.load(Ordering::Relaxed),
    })
}

async fn lessons_handler(State(state): State<AppState>) -> Response {
    match tokio::fs::read_to_string(&state.config.content_file).await {
        Ok(content) => match serde_json::from_str::<serde_json::Value>(&content) {
            Ok(val) => (StatusCode::OK, Json(val)).into_response(),
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(ApiErrorBody {
                    error: format!("Invalid lessons JSON: {e}"),
                    recovery: "Check content/lessons.json syntax on the server.".to_string(),
                }),
            )
                .into_response(),
        },
        Err(_) => (
            StatusCode::OK,
            Json(serde_json::json!({
                "lessons": [],
                "demos": [],
                "examples": []
            })),
        )
            .into_response(),
    }
}

async fn execute_handler(
    State(state): State<AppState>,
    Json(req): Json<ExecuteRequest>,
) -> Response {
    if let Err(err) = validate_files(&req.files) {
        return (StatusCode::BAD_REQUEST, Json(err.into_body())).into_response();
    }
    if let Err(err) = validate_mode_files(req.mode, &req.files) {
        return (StatusCode::BAD_REQUEST, Json(err.into_body())).into_response();
    }

    let cache_key = compute_cache_key(
        &state.config.rattle_commit,
        req.mode,
        req.dialect,
        &req.files,
    );

    // Layer 0: SQLite content-addressed cache hit
    if let Ok(Some(cached)) = state.cache.get_cache(cache_key.clone()).await {
        if cached.playable {
            if let Some(ref jid) = cached.job_id {
                state.engine.restore_playable(&cache_key, jid);
            }
        }
        return (StatusCode::OK, Json(cached)).into_response();
    }

    let is_proof = req.mode.is_proof_lane();
    let queue_position = if is_proof {
        let prev = state.proof_queue.fetch_add(1, Ordering::SeqCst);
        if prev >= MAX_PROOF_QUEUE {
            state.proof_queue.fetch_sub(1, Ordering::SeqCst);
            return (
                StatusCode::TOO_MANY_REQUESTS,
                Json(ApiErrorBody {
                    error: format!(
                        "Proof queue is full ({MAX_PROOF_QUEUE} pending jobs)."
                    ),
                    recovery: "Try Fast Run (--unproved) for instant feedback or retry in 10 seconds."
                        .to_string(),
                }),
            )
                .into_response();
        }
        prev + 1
    } else {
        1
    };

    let job_id = Ulid::new().to_string();
    let (tx, _) = broadcast::channel::<JobEvent>(64);
    let record = Arc::new(RwLock::new(JobRecord {
        tx: tx.clone(),
        history: vec![StageEvent {
            stage: "queued".to_string(),
            elapsed_ms: 0,
        }],
        completed: None,
    }));

    state
        .jobs
        .write()
        .await
        .insert(job_id.clone(), record.clone());

    let job_req = JobRequest {
        job_id: job_id.clone(),
        cache_key: cache_key.clone(),
        mode: req.mode,
        dialect: req.dialect,
        files: req.files,
        include_asm: req.include_asm,
    };

    // Bridge stage events into history while broadcasting to SSE clients.
    let (inner_tx, mut inner_rx) = broadcast::channel::<JobEvent>(64);
    let record_for_hist = record.clone();
    let tx_for_sse = tx.clone();
    let fwd_task = tokio::spawn(async move {
        while let Ok(evt) = inner_rx.recv().await {
            if let JobEvent::Stage(ref se) = evt {
                record_for_hist.write().await.history.push(se.clone());
            }
            let _ = tx_for_sse.send(evt);
        }
    });

    let state_bg = state.clone();
    let job_id_bg = job_id.clone();
    tokio::spawn(async move {
        let result = if is_proof {
            let permit = state_bg.proof_sem.acquire().await.ok();
            state_bg.proof_queue.fetch_sub(1, Ordering::SeqCst);
            state_bg.proof_busy.fetch_add(1, Ordering::SeqCst);
            let res = state_bg.engine.execute(job_req, inner_tx).await;
            state_bg.proof_busy.fetch_sub(1, Ordering::SeqCst);
            drop(permit);
            res
        } else {
            let permit = state_bg.fast_sem.acquire().await.ok();
            state_bg.fast_busy.fetch_add(1, Ordering::SeqCst);
            let res = state_bg.engine.execute(job_req, inner_tx).await;
            state_bg.fast_busy.fetch_sub(1, Ordering::SeqCst);
            drop(permit);
            res
        };

        // Ensure history forwarder finishes queued stage events.
        let _ = fwd_task.await;

        // Save completed result to cache & job record.
        let _ = state_bg
            .cache
            .put_cache(cache_key, req.mode, result.clone())
            .await;

        {
            let mut guard = record.write().await;
            guard.completed = Some(result.clone());
        }
        let _ = tx.send(JobEvent::Complete(result));

        // Retain job metadata briefly so late SSE clients still receive completion.
        let jobs = state_bg.jobs.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(120)).await;
            jobs.write().await.remove(&job_id_bg);
        });
    });

    let stream_url = format!("/api/v1/jobs/{job_id}/stream");
    (
        StatusCode::ACCEPTED,
        Json(ExecuteAcceptedResponse {
            job_id,
            queue_position,
            stream_url,
        }),
    )
        .into_response()
}

async fn play_prepare_handler(
    State(state): State<AppState>,
    Json(req): Json<ExecuteRequest>,
) -> Response {
    if let Err(err) = validate_files(&req.files) {
        return (StatusCode::BAD_REQUEST, Json(err.into_body())).into_response();
    }
    if !req.files.contains_key("src/main.rt") {
        return (
            StatusCode::BAD_REQUEST,
            Json(ApiErrorBody {
                error: "Interactive play requires src/main.rt.".to_string(),
                recovery: "Select a playable Rattle demo such as Rattle Jump.".to_string(),
            }),
        )
            .into_response();
    }
    let cache_key = compute_cache_key(
        &state.config.rattle_commit,
        req.mode,
        req.dialect,
        &req.files,
    );
    let candidate_id = if let Ok(Some(cached)) = state.cache.get_cache(cache_key.clone()).await {
        cached.job_id.unwrap_or_else(|| Ulid::new().to_string())
    } else {
        Ulid::new().to_string()
    };

    let _permit = state.fast_sem.acquire().await.ok();
    match state
        .engine
        .ensure_playable_binary(&cache_key, &candidate_id, &req)
        .await
    {
        Ok(job_id) => (StatusCode::OK, Json(serde_json::json!({ "job_id": job_id }))).into_response(),
        Err(msg) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(ApiErrorBody {
                error: msg,
                recovery: "Re-run the demo or try Replay mode.".to_string(),
            }),
        )
            .into_response(),
    }
}

async fn job_stream_handler(
    Path(id): Path<String>,
    State(state): State<AppState>,
) -> Response {
    let maybe_record = state.jobs.read().await.get(&id).cloned();
    let Some(record) = maybe_record else {
        return (
            StatusCode::NOT_FOUND,
            Json(ApiErrorBody {
                error: format!("Job {id} not found or expired."),
                recovery: "Re-submit your code via POST /api/v1/execute.".to_string(),
            }),
        )
            .into_response();
    };

    let (history, completed, rx) = {
        let guard = record.read().await;
        (guard.history.clone(), guard.completed.clone(), guard.tx.subscribe())
    };

    let hist_stream = stream::iter(history.into_iter().map(|se| {
        let data = serde_json::to_string(&se).unwrap_or_default();
        Ok::<Event, Infallible>(Event::default().event("stage").data(data))
    }));

    let combined: std::pin::Pin<Box<dyn Stream<Item = Result<Event, Infallible>> + Send>> =
        if let Some(done) = completed {
            let done_data = serde_json::to_string(&done).unwrap_or_default();
            let done_stream = stream::once(async move {
                Ok::<Event, Infallible>(Event::default().event("complete").data(done_data))
            });
            Box::pin(hist_stream.chain(done_stream))
        } else {
            let live_stream = BroadcastStream::new(rx).filter_map(|res| async move {
                match res {
                    Ok(JobEvent::Stage(se)) => {
                        let data = serde_json::to_string(&se).unwrap_or_default();
                        Some(Ok::<Event, Infallible>(
                            Event::default().event("stage").data(data),
                        ))
                    }
                    Ok(JobEvent::Complete(result)) => {
                        let data = serde_json::to_string(&result).unwrap_or_default();
                        Some(Ok::<Event, Infallible>(
                            Event::default().event("complete").data(data),
                        ))
                    }
                    Err(_) => None,
                }
            });
            Box::pin(hist_stream.chain(live_stream))
        };

    Sse::new(combined)
        .keep_alive(KeepAlive::new().interval(Duration::from_secs(10)).text("ping"))
        .into_response()
}

async fn share_create_handler(
    State(state): State<AppState>,
    Json(req): Json<ShareRequest>,
) -> Response {
    if let Err(err) = validate_files(&req.files) {
        return (StatusCode::BAD_REQUEST, Json(err.into_body())).into_response();
    }
    if let Err(err) = validate_mode_files(req.mode, &req.files) {
        return (StatusCode::BAD_REQUEST, Json(err.into_body())).into_response();
    }
    let content_hash = compute_share_hash(req.mode, req.dialect, &req.files);
    match state
        .cache
        .create_snippet(content_hash, req.mode, req.dialect, req.files, req.title)
        .await
    {
        Ok(resp) => (StatusCode::OK, Json(resp)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(ApiErrorBody {
                error: format!("Failed to store shared snippet: {e}"),
                recovery: "Retry in a moment.".to_string(),
            }),
        )
            .into_response(),
    }
}

async fn share_get_handler(
    Path(id): Path<String>,
    State(state): State<AppState>,
) -> Response {
    if id.is_empty() || id.len() > 16 || !id.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return (
            StatusCode::BAD_REQUEST,
            Json(ApiErrorBody {
                error: "Invalid share slug.".to_string(),
                recovery: "Verify the permalink URL and try again.".to_string(),
            }),
        )
            .into_response();
    }

    match state.cache.get_snippet(id).await {
        Ok(Some(detail)) => (StatusCode::OK, Json(detail)).into_response(),
        Ok(None) => (
            StatusCode::NOT_FOUND,
            Json(ApiErrorBody {
                error: "Shared snippet not found.".to_string(),
                recovery: "Check the link or create a new share from the workbench.".to_string(),
            }),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(ApiErrorBody {
                error: format!("Database error: {e}"),
                recovery: "Retry in a moment.".to_string(),
            }),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use tower::ServiceExt;

    use crate::models::ExecutionStatus;
    use crate::runner::mock::MockEngine;

    fn test_state() -> AppState {
        let cfg = AppConfig {
            bind_addr: "127.0.0.1:0".to_string(),
            static_dir: "/tmp/nonexistent-static".into(),
            content_file: "/tmp/nonexistent-lessons.json".into(),
            db_path: ":memory:".into(),
            mock_mode: true,
            rattle_ro_dir: "/opt/rattle-ro".into(),
            rattle_commit: "3237c14".to_string(),
            bin_ttl_secs: 600,
            public_base_url: "https://rattle.mereith.dev".to_string(),
            bin_dir: "/tmp/rattle-bins-test".into(),
            play_bins_dir: "/tmp/rattle-play-bins-test".into(),
        };
        let cache = CacheStore::open_in_memory().unwrap();
        let engine = Arc::new(MockEngine::fast_for_test("3237c14".to_string()));
        AppState::new(cfg, cache, engine)
    }

    #[tokio::test]
    async fn health_and_lessons_graceful_defaults() {
        let app = build_router(test_state());
        let resp = app
            .clone()
            .oneshot(Request::builder().uri("/api/v1/health").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        let lessons = app
            .oneshot(Request::builder().uri("/api/v1/lessons").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(lessons.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn play_prepare_returns_job_id() {
        let app = build_router(test_state());
        let body = serde_json::json!({
            "mode": "prove_and_run",
            "dialect": "rust",
            "files": { "src/main.rt": "fn main() {}" }
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/play/prepare")
                    .header("content-type", "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(resp.into_body(), 4096).await.unwrap();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert!(val.get("job_id").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false));
    }

    #[tokio::test]
    async fn execute_rejects_forbidden_input() {
        let app = build_router(test_state());
        let body = serde_json::json!({
            "mode": "prove_and_run",
            "dialect": "rattle",
            "files": {
                "src/main.rt": "extern \"C\" { fn system(); }"
            }
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/execute")
                    .header("content-type", "application/json")
                    .body(Body::from(serde_json::to_vec(&body).unwrap()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn execute_miss_then_cache_hit_and_share() {
        let state = test_state();
        let app = build_router(state);
        let body = serde_json::json!({
            "mode": "prove_and_run",
            "dialect": "rattle",
            "files": {
                "src/main.rt": "fn max(a: i32, b: i32) -> i32 { if a >= b { a } else { b } }"
            },
            "include_asm": true
        });

        let resp1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/execute")
                    .header("content-type", "application/json")
                    .body(Body::from(serde_json::to_vec(&body).unwrap()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp1.status(), StatusCode::ACCEPTED);

        // Give background mock job a moment to complete and populate cache.
        tokio::time::sleep(Duration::from_millis(80)).await;

        let resp2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/execute")
                    .header("content-type", "application/json")
                    .body(Body::from(serde_json::to_vec(&body).unwrap()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp2.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(resp2.into_body(), 1024 * 1024).await.unwrap();
        let cached: ExecutionResult = serde_json::from_slice(&bytes).unwrap();
        assert!(cached.cached);
        assert_eq!(cached.status, ExecutionStatus::Proved);

        let share_req = serde_json::json!({
            "mode": "prove_and_run",
            "dialect": "rattle",
            "files": {
                "src/main.rt": "fn max(a: i32, b: i32) -> i32 { if a >= b { a } else { b } }"
            },
            "title": "Max demo"
        });
        let share_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/share")
                    .header("content-type", "application/json")
                    .body(Body::from(serde_json::to_vec(&share_req).unwrap()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(share_resp.status(), StatusCode::OK);
        let sb = axum::body::to_bytes(share_resp.into_body(), 16 * 1024).await.unwrap();
        let share_json: serde_json::Value = serde_json::from_slice(&sb).unwrap();
        let id = share_json["id"].as_str().unwrap();

        let get_resp = app
            .oneshot(
                Request::builder()
                    .uri(format!("/api/v1/share/{id}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(get_resp.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn spa_deep_links_return_200_and_unknown_api_returns_404() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("index.html"), "<html>ok</html>").unwrap();
        let cfg = AppConfig {
            bind_addr: "127.0.0.1:0".to_string(),
            static_dir: dir.path().to_path_buf(),
            content_file: "/tmp/nonexistent-lessons.json".into(),
            db_path: ":memory:".into(),
            mock_mode: true,
            rattle_ro_dir: "/opt/rattle-ro".into(),
            rattle_commit: "3237c14".to_string(),
            bin_ttl_secs: 600,
            public_base_url: "https://rattle.mereith.dev".to_string(),
            bin_dir: "/tmp/rattle-bins-test".into(),
            play_bins_dir: "/tmp/rattle-play-bins-test".into(),
        };
        let state = AppState::new(
            cfg,
            CacheStore::open_in_memory().unwrap(),
            Arc::new(MockEngine::fast_for_test("3237c14".to_string())),
        );
        let app = build_router(state);

        let spa_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/demo/symbolic-math")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(spa_resp.status(), StatusCode::OK);

        let api_resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/v1/does-not-exist")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(api_resp.status(), StatusCode::NOT_FOUND);
    }
}
