use std::time::{Duration, Instant};

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use crate::api::AppState;
use crate::models::ApiErrorBody;
use crate::runner::mock::PlatformerState;
use crate::runner::sandbox::spawn_interactive_sandbox;
use crate::validate::is_safe_job_id;

const MAX_SESSION_SECS: u64 = 180;
const IDLE_TIMEOUT_SECS: u64 = 45;

pub async fn ws_play_handler(
    ws: WebSocketUpgrade,
    Path(id): Path<String>,
    State(state): State<AppState>,
) -> Response {
    if !is_safe_job_id(&id) {
        return (
            StatusCode::BAD_REQUEST,
            axum::Json(ApiErrorBody {
                error: "Invalid play session ID.".to_string(),
                recovery: "Run a playable demo via POST /api/v1/execute first.".to_string(),
            }),
        )
            .into_response();
    }

    if state.engine.is_mock() {
        return ws.on_upgrade(move |socket| run_mock_play_session(socket));
    }

    let Some(bin_path) = state.engine.resolve_binary(&id) else {
        return (
            StatusCode::NOT_FOUND,
            axum::Json(ApiErrorBody {
                error: format!("No live binary found for job {id} (expired or not playable)."),
                recovery: "Re-run the playable demo to generate a fresh interactive session."
                    .to_string(),
            }),
        )
            .into_response();
    };

    ws.on_upgrade(move |socket| run_sandbox_play_session(socket, bin_path))
}

fn normalize_command(raw: &str) -> Option<&'static str> {
    let trimmed = raw.trim().to_ascii_uppercase();
    match trimmed.as_str() {
        "L" | "LEFT" | "ARROWLEFT" | "A" => Some("L"),
        "R" | "RIGHT" | "ARROWRIGHT" | "D" => Some("R"),
        "J" | "JUMP" | "SPACE" | " " | "W" | "ARROWUP" => Some("J"),
        "U" | "UP" => Some("U"),
        "DOWN" | "S" | "ARROWDOWN" => Some("D"),
        "N" | "NOOP" => Some("N"),
        "RESET" => Some("RESET"),
        "Q" | "QUIT" => Some("Q"),
        _ => None,
    }
}

async fn run_mock_play_session(mut socket: WebSocket) {
    let mut game = PlatformerState::new();
    let started = Instant::now();
    let mut last_input = Instant::now();
    let mut ticker = tokio::time::interval(Duration::from_millis(100)); // 10 FPS

    // Send initial frame immediately.
    if socket
        .send(Message::Text(game.format_frame()))
        .await
        .is_err()
    {
        return;
    }

    let mut pending_cmd: Option<&'static str> = None;

    loop {
        if started.elapsed() >= Duration::from_secs(MAX_SESSION_SECS) {
            let _ = socket
                .send(Message::Text("@STATUS timeout reason=max_wall_60s".to_string()))
                .await;
            let _ = socket.close().await;
            return;
        }
        if last_input.elapsed() >= Duration::from_secs(IDLE_TIMEOUT_SECS) {
            let _ = socket
                .send(Message::Text("@STATUS timeout reason=idle_15s".to_string()))
                .await;
            let _ = socket.close().await;
            return;
        }

        tokio::select! {
            _ = ticker.tick() => {
                game.step(pending_cmd.take());
                if socket.send(Message::Text(game.format_frame())).await.is_err() {
                    return;
                }
            }
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(Message::Text(txt))) => {
                        last_input = Instant::now();
                        if let Some(cmd) = normalize_command(&txt) {
                            if cmd == "Q" {
                                let _ = socket.close().await;
                                return;
                            }
                            if cmd == "RESET" {
                                game.step(Some("RESET"));
                                pending_cmd = None;
                                let _ = socket.send(Message::Text(game.format_frame())).await;
                            } else {
                                pending_cmd = Some(cmd);
                            }
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => return,
                    Some(Ok(Message::Ping(p))) => {
                        let _ = socket.send(Message::Pong(p)).await;
                    }
                    _ => {}
                }
            }
        }
    }
}

async fn run_sandbox_play_session(mut socket: WebSocket, bin_path: std::path::PathBuf) {
    let mut child = match spawn_interactive_sandbox(&bin_path) {
        Ok(c) => c,
        Err(e) => {
            let _ = socket
                .send(Message::Text(format!("@ERROR {e}")))
                .await;
            let _ = socket.close().await;
            return;
        }
    };

    let Some(mut stdin) = child.stdin.take() else {
        let _ = child.kill().await;
        return;
    };
    let Some(stdout) = child.stdout.take() else {
        let _ = child.kill().await;
        return;
    };

    // Signal interactive mode to the binary.
    if stdin.write_all(b"INTERACTIVE\n").await.is_err() {
        let _ = child.kill().await;
        return;
    }
    let _ = stdin.flush().await;

    let mut lines = BufReader::new(stdout).lines();
    let started = Instant::now();
    let mut last_input = Instant::now();
    let mut tick_timer = tokio::time::interval(Duration::from_millis(180));
    tick_timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut pending_cmd: Option<&'static str> = None;
    let mut game_over = false;

    loop {
        tokio::select! {
            _ = tick_timer.tick() => {
                if started.elapsed() >= Duration::from_secs(MAX_SESSION_SECS)
                    || last_input.elapsed() >= Duration::from_secs(IDLE_TIMEOUT_SECS)
                {
                    let _ = stdin.write_all(b"Q\n").await;
                    let _ = child.kill().await;
                    let _ = socket.close().await;
                    return;
                }
                if !game_over {
                    let cmd = pending_cmd.take().unwrap_or("N");
                    let payload = format!("{cmd}\n");
                    if stdin.write_all(payload.as_bytes()).await.is_err() {
                        let _ = child.kill().await;
                        return;
                    }
                    let _ = stdin.flush().await;
                }
            }
            line_res = lines.next_line() => {
                match line_res {
                    Ok(Some(line)) => {
                        if line.contains("status=WIN") || line.contains("status=OVER") {
                            game_over = true;
                        } else if line.contains("status=PLAY") {
                            game_over = false;
                        }
                        if socket.send(Message::Text(line)).await.is_err() {
                            let _ = child.kill().await;
                            return;
                        }
                    }
                    Ok(None) | Err(_) => {
                        let _ = socket.close().await;
                        return;
                    }
                }
            }
            ws_msg = socket.recv() => {
                match ws_msg {
                    Some(Ok(Message::Text(txt))) => {
                        last_input = Instant::now();
                        if let Some(cmd) = normalize_command(&txt) {
                            if cmd == "Q" {
                                let _ = stdin.write_all(b"Q\n").await;
                                let _ = stdin.flush().await;
                                let _ = child.kill().await;
                                let _ = socket.close().await;
                                return;
                            }
                            if cmd == "RESET" {
                                pending_cmd = None;
                                game_over = false;
                                if stdin.write_all(b"RESET\n").await.is_err() {
                                    let _ = child.kill().await;
                                    return;
                                }
                                let _ = stdin.flush().await;
                            } else if !game_over {
                                // Send immediately for snappy controls without waiting for next tick.
                                pending_cmd = None;
                                let payload = format!("{cmd}\n");
                                if stdin.write_all(payload.as_bytes()).await.is_err() {
                                    let _ = child.kill().await;
                                    return;
                                }
                                let _ = stdin.flush().await;
                            }
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => {
                        let _ = stdin.write_all(b"Q\n").await;
                        let _ = child.kill().await;
                        return;
                    }
                    Some(Ok(Message::Ping(p))) => {
                        let _ = socket.send(Message::Pong(p)).await;
                    }
                    _ => {}
                }
            }
        }
    }
}
