//! Web terminal: a WebSocket bridged to an interactive shell in the data root. Needs an
//! administrator session (not an API token) and an `Origin` header.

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
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;

pub async fn terminal_ws(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Query(q): axum::extract::Query<crate::pty::ExecQuery>,
    ws: WebSocketUpgrade,
    AdminUser(user): AdminUser,
) -> Result<impl IntoResponse, ApiError> {
    if (!state.full_host_access && !state.dev_mode)
        || user.id == 0
        || !headers.contains_key("origin")
    {
        return Err(ApiError::forbidden(
            "Administrator terminal session required",
        ));
    }
    let cwd = state.layout.root.clone();
    if cfg!(target_os = "linux") {
        return Ok(ws.max_message_size(1024 * 1024).on_upgrade(move |socket| {
            crate::pty::serve(
                socket,
                crate::pty::Target::Host(cwd),
                q.cols,
                q.rows,
                move || {
                    authenticate_request(&state.db, &headers)
                        .is_some_and(|u| u.id == user.id && u.is_admin())
                },
            )
        }));
    }
    Ok(ws.on_upgrade(move |socket| handle_terminal_socket(socket, cwd, state, headers)))
}

fn spawn_shell(cwd: &PathBuf) -> std::io::Result<(tokio::process::Child, bool)> {
    #[cfg(windows)]
    {
        let mut c = Command::new("powershell.exe");
        c.args(["-NoLogo", "-NoProfile", "-NoExit", "-Command", "-"]);
        c.kill_on_drop(true)
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        Ok((c.spawn()?, true))
    }
    #[cfg(not(windows))]
    {
        // Prefer util-linux `script` to allocate a genuine PTY so prompts, colors and
        // interactive tools work cleanly; fall back to `bash -i` if unavailable.
        let mut pty_cmd = Command::new("script");
        pty_cmd
            .args(["-qfc", "/bin/bash -i", "/dev/null"])
            .env("TERM", "xterm-256color")
            .kill_on_drop(true)
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Ok(child) = pty_cmd.spawn() {
            return Ok((child, false));
        }
        let mut fallback = Command::new("bash");
        fallback
            .arg("-i")
            .env("TERM", "xterm-256color")
            .kill_on_drop(true)
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        Ok((fallback.spawn()?, true))
    }
}

/// Pumps raw bytes between the WebSocket and shell process. On piped non-PTY shells (such as
/// Windows PowerShell preview), performs clean local echo and line editing so xterm.js feels
/// responsive and natural.
async fn handle_terminal_socket(
    socket: WebSocket,
    cwd: PathBuf,
    state: AppState,
    headers: HeaderMap,
) {
    let (mut ws_tx, mut ws_rx) = socket.split();
    let display_cwd = cwd
        .to_string_lossy()
        .strip_prefix(r"\\?\")
        .map(str::to_owned)
        .unwrap_or_else(|| cwd.to_string_lossy().into_owned());
    let _ = ws_tx
        .send(Message::Text(
            format!("Armilore Shell · {display_cwd}\r\n").into(),
        ))
        .await;

    let Ok((mut child, line_echo)) = spawn_shell(&cwd) else {
        let _ = ws_tx
            .send(Message::Text("Failed to launch shell process.\r\n".into()))
            .await;
        return;
    };

    if line_echo {
        let _ = ws_tx
            .send(Message::Text(format!("PS {display_cwd}> ").into()))
            .await;
    }

    let mut stdin = child.stdin.take();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let (out_tx, mut out_rx) = tokio::sync::mpsc::channel::<String>(128);
    if let Some(mut out) = stdout {
        let tx = out_tx.clone();
        tokio::spawn(async move {
            let mut buf = [0u8; 4096];
            while let Ok(n) = out.read(&mut buf).await {
                if n == 0 {
                    break;
                }
                let text = String::from_utf8_lossy(&buf[..n]).replace('\n', "\r\n");
                let text = text.replace("\r\r\n", "\r\n");
                if tx.send(text).await.is_err() {
                    break;
                }
            }
        });
    }
    if let Some(mut err) = stderr {
        let tx = out_tx.clone();
        tokio::spawn(async move {
            let mut buf = [0u8; 4096];
            while let Ok(n) = err.read(&mut buf).await {
                if n == 0 {
                    break;
                }
                let text = String::from_utf8_lossy(&buf[..n]).replace('\n', "\r\n");
                let text = text.replace("\r\r\n", "\r\n");
                if tx.send(text).await.is_err() {
                    break;
                }
            }
        });
    }
    drop(out_tx);

    let mut auth_check = tokio::time::interval(Duration::from_secs(5));
    let mut line_buf = String::new();

    loop {
        tokio::select! {
            _ = auth_check.tick() => {
                if !authenticate_request(&state.db, &headers).is_some_and(|user| user.is_admin()) {
                    break;
                }
            }
            Some(chunk) = out_rx.recv() => {
                if ws_tx.send(Message::Text(chunk.into())).await.is_err() {
                    break;
                }
            }
            msg = ws_rx.next() => {
                match msg {
                    Some(Ok(Message::Text(text))) => {
                        if text.starts_with('{') && serde_json::from_str::<serde_json::Value>(&text)
                            .is_ok_and(|v|v["type"]=="resize"&&v["cols"].is_u64()&&v["rows"].is_u64()){continue;}
                        if line_echo {
                            for ch in text.chars() {
                                match ch {
                                    '\r' | '\n' => {
                                        let _ = ws_tx.send(Message::Text("\r\n".into())).await;
                                        if let Some(ref mut sin) = stdin {
                                            let trimmed = line_buf.trim();
                                            let cmd_line = if cfg!(windows) {
                                                if trimmed.is_empty() {
                                                    "[Console]::Out.Write(\"PS $((Get-Location).Path)> \")\n".to_string()
                                                } else {
                                                    format!("{trimmed}; [Console]::Out.Write(\"PS $((Get-Location).Path)> \")\n")
                                                }
                                            } else {
                                                format!("{line_buf}\n")
                                            };
                                            let _ = sin.write_all(cmd_line.as_bytes()).await;
                                            let _ = sin.flush().await;
                                        }
                                        line_buf.clear();
                                    }
                                    '\x08' | '\x7f' => {
                                        if line_buf.pop().is_some() {
                                            let _ = ws_tx.send(Message::Text("\x08 \x08".into())).await;
                                        }
                                    }
                                    '\x03' => {
                                        line_buf.clear();
                                        let _ = ws_tx.send(Message::Text(format!("^C\r\nPS {display_cwd}> ").into())).await;
                                    }
                                    c if !c.is_control() => {
                                        line_buf.push(c);
                                        let _ = ws_tx.send(Message::Text(c.to_string().into())).await;
                                    }
                                    _ => {}
                                }
                            }
                        } else if let Some(ref mut sin) = stdin {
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
