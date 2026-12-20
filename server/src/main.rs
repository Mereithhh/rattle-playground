mod api;
mod cache;
mod models;
mod runner;
mod validate;
mod visual;
mod ws_play;

use std::sync::Arc;
use std::time::Duration;

use tokio::net::TcpListener;
use tracing_subscriber::EnvFilter;

use crate::api::{build_router, AppState};
use crate::cache::CacheStore;
use crate::models::AppConfig;
use crate::runner::mock::MockEngine;
use crate::runner::sandbox::RealSandboxEngine;
use crate::runner::{BinStore, ExecutionEngine};

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("info,tower_http=info")),
        )
        .init();

    let config = AppConfig::from_env();
    tracing::info!(
        bind_addr = %config.bind_addr,
        mock_mode = config.mock_mode,
        rattle_commit = %config.rattle_commit,
        static_dir = ?config.static_dir,
        content_file = ?config.content_file,
        db_path = ?config.db_path,
        "starting rattle-playground-server"
    );

    let cache = CacheStore::open(
        &config.db_path,
        config.public_base_url.clone(),
        config.rattle_commit.clone(),
    )
    .expect("failed to initialize SQLite cache");

    let bin_store = BinStore::new(
        config.bin_dir.clone(),
        config.play_bins_dir.clone(),
        config.bin_ttl_secs,
    );
    let cleanup_store = bin_store.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(60));
        loop {
            interval.tick().await;
            let removed = cleanup_store.cleanup_expired();
            if removed > 0 {
                tracing::debug!(removed, "cleaned expired interactive binaries");
            }
        }
    });

    let engine: Arc<dyn ExecutionEngine> = if config.mock_mode {
        tracing::info!("using MockEngine (RATTLE_MOCK=1)");
        Arc::new(MockEngine::new(config.rattle_commit.clone()))
    } else {
        Arc::new(RealSandboxEngine::new(
            config.rattle_ro_dir.clone(),
            config.rattle_commit.clone(),
            bin_store,
        ))
    };

    let bind_addr = config.bind_addr.clone();
    let state = AppState::new(config, cache, engine);
    let app = build_router(state);

    let listener = TcpListener::bind(&bind_addr)
        .await
        .expect("failed to bind TCP listener");
    tracing::info!(addr = %bind_addr, "HTTP server listening");

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .expect("server exited with error");
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    tracing::info!("shutdown signal received");
}
