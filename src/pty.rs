//! Shared host and Docker PTY. Only authenticated WebSocket handlers select targets.
use crate::docker::valid_name;
use axum::extract::ws::Message;
use axum::extract::ws::WebSocket;
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;
use std::{
    fs::File,
    io::{self, Read, Write},
    os::fd::AsRawFd,
};
use tokio::io::unix::AsyncFd;
use tokio::process::Command;
pub(crate) mod ssh;

#[derive(Deserialize)]
pub struct ExecQuery {
    pub ssh: Option<i64>,
    pub revision: Option<i64>,
    #[serde(default)]
    pub user: String,
    #[serde(default = "default_shell")]
    pub shell: String,
    #[serde(default = "default_cols")]
    pub cols: u16,
    #[serde(default = "default_rows")]
    pub rows: u16,
    #[serde(default)]
    pub cwd: Option<String>,
}

fn default_shell() -> String {
    "/bin/sh".into()
}
fn default_cols() -> u16 {
    120
}
fn default_rows() -> u16 {
    36
}

pub fn allowed_shell(raw: &str) -> Option<String> {
    let raw = raw.trim();
    let (dir, name) = raw.rsplit_once('/').unwrap_or(("/bin", raw));
    if matches!(dir, "/bin" | "/usr/bin" | "/usr/local/bin")
        && matches!(
            name,
            "sh" | "bash" | "ash" | "zsh" | "fish" | "dash" | "ksh" | "tcsh" | "csh"
        )
    {
        return Some(format!("{dir}/{name}"));
    }
    None
}

pub fn exec_user(user: &str) -> bool {
    user.is_empty()
        || (user.matches(':').count() <= 1
            && user.split(':').all(|part| {
                !part.is_empty()
                    && !part.starts_with('-')
                    && part.len() <= 128
                    && part
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
            }))
}

#[derive(Deserialize)]
pub struct RemoteQuery {
    #[serde(default)]
    pub user: String,
    #[serde(default)]
    pub binding: String,
    pub kind: String,
    #[serde(default)]
    pub container: String,
    #[serde(default = "default_shell")]
    pub shell: String,
    pub cols: u16,
    pub rows: u16,
}

impl RemoteQuery {
    pub fn validate(&self) -> anyhow::Result<()> {
        anyhow::ensure!(
            matches!(self.kind.as_str(), "host" | "container"),
            "invalid terminal target"
        );
        if self.kind == "container" {
            anyhow::ensure!(
                valid_name(&self.container)
                    && allowed_shell(&self.shell).is_some()
                    && exec_user(&self.user),
                "invalid container target"
            );
        } else {
            anyhow::ensure!(
                self.container.is_empty() && self.user.is_empty(),
                "unexpected container"
            );
        }
        Ok(())
    }
}

#[derive(Deserialize)]
struct ResizeFrame {
    #[serde(rename = "type")]
    kind: String,
    pub cols: u16,
    pub rows: u16,
}

fn resize(master: &File, cols: u16, rows: u16) -> io::Result<()> {
    let size = libc::winsize {
        ws_col: cols.clamp(20, 500),
        ws_row: rows.clamp(5, 250),
        ws_xpixel: 0,
        ws_ypixel: 0,
    };
    // SAFETY: master stays open and size lives through this synchronous ioctl.
    if unsafe { libc::ioctl(master.as_raw_fd(), libc::TIOCSWINSZ, &size) } < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

fn spawn_exec(
    target: &Target,
    cols: u16,
    rows: u16,
) -> io::Result<(tokio::process::Child, AsyncFd<File>)> {
    use std::os::unix::fs::OpenOptionsExt;
    let master = File::options()
        .read(true)
        .write(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NOCTTY | libc::O_NONBLOCK | libc::O_CLOEXEC)
        .open(std::fs::canonicalize("/dev/ptmx")?)?;
    let fd = master.as_raw_fd();
    // SAFETY: this is our newly opened PTY. The slave remains blocking and belongs
    // only to the child. Keep the close-on-exec flag on both original descriptors.
    let slave = unsafe {
        if libc::grantpt(fd) < 0 || libc::unlockpt(fd) < 0 {
            return Err(io::Error::last_os_error());
        }
        let mut num: libc::c_uint = 0;
        if libc::ioctl(fd, libc::TIOCGPTN, &mut num) < 0 {
            return Err(io::Error::last_os_error());
        }
        File::options()
            .read(true)
            .write(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NOCTTY | libc::O_CLOEXEC)
            .open(format!("/dev/pts/{num}"))?
    };
    resize(&master, cols, rows)?;
    // SAFETY: `master` is an owned non-blocking File whose fd remains open and valid
    // for the entire lifetime of the returned `AsyncFd`.
    let master = unsafe { AsyncFd::register(master)? };
    let mut cmd = match target {
        Target::Ssh(client) => client.command(true)?,
        Target::Container(name, shell, user) => {
            if !valid_name(name) || allowed_shell(shell).is_none() || !exec_user(user) {
                return Err(io::ErrorKind::InvalidInput.into());
            }
            let mut cmd = Command::new("docker");
            cmd.args(["exec", "-it", "-e", "TERM=xterm-256color"]);
            if !user.is_empty() {
                cmd.arg("--user").arg(user);
            }
            cmd.arg("--").arg(name).arg(shell);
            cmd
        }
        Target::Host(root) => {
            let mut cmd = Command::new(if std::path::Path::new("/bin/bash").is_file() {
                "/bin/bash"
            } else {
                "/bin/sh"
            });
            cmd.arg("-i").current_dir(root);
            cmd
        }
    };
    cmd.env("TERM", "xterm-256color")
        .kill_on_drop(true)
        .stdin(Stdio::from(slave.try_clone()?))
        .stdout(Stdio::from(slave.try_clone()?))
        .stderr(Stdio::from(slave));
    // SAFETY: only syscall wrappers run between fork and exec. Stdio is already
    // attached to the slave, so the Docker CLI receives terminal resize signals.
    unsafe {
        cmd.pre_exec(|| {
            if libc::setsid() < 0 || libc::ioctl(0, libc::TIOCSCTTY, 0) < 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    Ok((cmd.spawn()?, master))
}

async fn write_input(master: &AsyncFd<File>, mut data: &[u8]) -> io::Result<()> {
    while !data.is_empty() {
        let mut ready = master.writable().await?;
        match ready.try_io(|inner| inner.get_ref().write(data)) {
            Err(_) => continue,
            Ok(Ok(0)) => return Err(io::ErrorKind::WriteZero.into()),
            Ok(n) => data = &data[n?..],
        }
    }
    Ok(())
}

pub enum Target {
    Ssh(ssh::Client),
    Host(PathBuf),
    Container(String, String, String),
}

pub async fn serve(
    socket: WebSocket,
    target: Target,
    cols: u16,
    rows: u16,
    authorized: impl Fn() -> bool + Send,
) {
    if !authorized() {
        return;
    }
    let (mut ws_tx, mut ws_rx) = socket.split();
    let (mut child, master) = match spawn_exec(&target, cols, rows) {
        Ok(pair) => pair,
        Err(e) => {
            tracing::warn!("terminal launch failed: {e}");
            let _ = ws_tx
                .send(Message::Text("Cannot open the terminal.\r\n".into()))
                .await;
            return;
        }
    };
    let mut auth_check = tokio::time::interval(Duration::from_secs(5));
    let mut heartbeat = tokio::time::interval(Duration::from_secs(25));
    heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    auth_check.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut last_input = tokio::time::Instant::now();
    let mut buf = [0u8; 16384];
    let timeout = Duration::from_secs(10);
    loop {
        tokio::select! {
            _=auth_check.tick()=>{
                if !authorized() || last_input.elapsed()>Duration::from_secs(1800){break;}
            }
            _=heartbeat.tick()=>{
                if !matches!(tokio::time::timeout(timeout,ws_tx.send(Message::Ping(Default::default()))).await,Ok(Ok(()))){break;}
            }
            ready=master.readable()=>{
                let Ok(mut guard)=ready else {break;};
                let n=match guard.try_io(|io|io.get_ref().read(&mut buf)){
                    Err(_)=>continue,
                    Ok(Ok(0))|Ok(Err(_))=>break,
                    Ok(Ok(n))=>n,
                };
                drop(guard);
                let msg=Message::Binary(buf[..n].to_vec().into());
                if !matches!(tokio::time::timeout(timeout,ws_tx.send(msg)).await,Ok(Ok(()))){break;}
            }
            msg=ws_rx.next()=>{
                let bytes=match msg{
                    Some(Ok(Message::Text(text)))=>{
                        if let Ok(frame)=serde_json::from_str::<ResizeFrame>(&text) && frame.kind=="resize" {
                            if resize(master.get_ref(),frame.cols,frame.rows).is_err(){break;}
                            continue;
                        }
                        text.as_bytes().to_vec()
                    }
                    Some(Ok(Message::Binary(bytes)))=>bytes.to_vec(),
                    Some(Ok(Message::Close(_)))|Some(Err(_))|None=>break,
                    _=>continue,
                };
                last_input=tokio::time::Instant::now();
                if !matches!(tokio::time::timeout(timeout,write_input(&master,&bytes)).await,Ok(Ok(()))){break;}
            }
        }
    }
    drop(master);
    let _ = child.kill().await;
}
