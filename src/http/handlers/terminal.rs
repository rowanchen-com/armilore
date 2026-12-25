//! Web terminal: a WebSocket bridged to an interactive shell in the data root. Needs an
//! administrator session (not an API token), an `Origin` header and full host access.

use crate::auth::authenticate_request;
use crate::http::error::ApiError;
use crate::http::extract::AdminUser;
use crate::state::AppState;
use axum::extract::State;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::http::HeaderMap;
use axum::response::IntoResponse;
use futures_util::{SinkExt, StreamExt};
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

pub async fn terminal_ws(
    State(state): State<AppState>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
    AdminUser(user): AdminUser,
) -> Result<impl IntoResponse, ApiError> {
    if !state.full_host_access || user.id == 0 || !headers.contains_key("origin") {
        return Err(ApiError::forbidden("Linux panel session required"));
    }
    let cwd = state.layout.root.clone();
    Ok(ws.on_upgrade(move |socket| handle_terminal_socket(socket, cwd, state, headers)))
}

/// Pumps socket text to the shell's stdin and its stdout and stderr lines back. Every five
/// seconds the upgrade request's credentials are checked again, and the shell is killed
/// once they are no longer an administrator's.
async fn handle_terminal_socket(
    socket: WebSocket,
    cwd: PathBuf,
    state: AppState,
    headers: HeaderMap,
) {
    let (mut ws_tx, mut ws_rx) = socket.split();
    let _ = ws_tx
        .send(Message::Text(
            format!("Armilore Interactive Shell (Rust) — {}\r\n", cwd.display()).into(),
        ))
        .await;

    let mut cmd = if cfg!(windows) {
        let mut c = Command::new("powershell.exe");
        c.args(["-NoLogo", "-NoProfile"]);
        c
    } else {
        let mut c = Command::new("bash");
        c.arg("-i");
        c
    };

    let Ok(mut child) = cmd
        .kill_on_drop(true)
        .current_dir(&cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
    else {
        let _ = ws_tx
            .send(Message::Text("Failed to launch shell process.\r\n".into()))
            .await;
        return;
    };

    let mut stdin = child.stdin.take();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let (out_tx, mut out_rx) = tokio::sync::mpsc::channel::<String>(128);
    if let Some(out) = stdout {
        let tx = out_tx.clone();
        tokio::spawn(async move {
            let mut reader = BufReader::new(out).lines();
            while let Ok(Some(line)) = reader.next_line().await {
                if tx.send(format!("{line}\r\n")).await.is_err() {
                    break;
                }
            }
        });
    }
    if let Some(err) = stderr {
        let tx = out_tx.clone();
        tokio::spawn(async move {
            let mut reader = BufReader::new(err).lines();
            while let Ok(Some(line)) = reader.next_line().await {
                if tx.send(format!("{line}\r\n")).await.is_err() {
                    break;
                }
            }
        });
    }
    drop(out_tx);

    let mut auth_check = tokio::time::interval(Duration::from_secs(5));
    loop {
        tokio::select! {
            _ = auth_check.tick() => {
                if !authenticate_request(&state.db, &headers).is_some_and(|user| user.is_admin()) {
                    break;
                }
            }
            Some(line) = out_rx.recv() => {
                if ws_tx.send(Message::Text(line.into())).await.is_err() {
                    break;
                }
            }
            msg = ws_rx.next() => {
                match msg {
                    Some(Ok(Message::Text(text))) => {
                        if let Some(ref mut sin) = stdin {
                            let _ = sin.write_all(text.as_bytes()).await;
                            let _ = sin.flush().await;
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    _ => {}
                }
            }
        }
    }
    let _ = child.kill().await;
}
