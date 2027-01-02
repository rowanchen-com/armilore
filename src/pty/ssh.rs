//! Per-session OpenSSH configuration. No ambient identities or trust-on-first-use.
use crate::files::Staging;
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    io::{self, Write},
    os::{fd::AsRawFd, unix::fs::OpenOptionsExt},
    path::Path,
    process::Stdio,
    time::Duration,
};
use tokio::process::Command;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Profile {
    pub name: String,
    pub group: String,
    pub host: String,
    pub port: u16,
    pub user: String,
    pub host_key: String,
    pub method: String,
    pub secret: String,
}

impl Profile {
    pub fn validate(&self) -> Result<()> {
        let label = |s: &str| s.chars().count() <= 80 && !s.chars().any(char::is_control);
        ensure!(
            label(&self.name) && !self.name.trim().is_empty() && label(&self.group),
            "invalid SSH host label"
        );
        ensure!(
            self.port > 0
                && self.host.len() <= 253
                && (self.host.parse::<std::net::IpAddr>().is_ok()
                    || self.host.split('.').all(|s| !s.is_empty()
                        && s.len() <= 63
                        && !s.starts_with('-')
                        && !s.ends_with('-')
                        && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))),
            "invalid SSH address"
        );
        ensure!(
            !self.user.is_empty() && !self.user.contains(':') && super::exec_user(&self.user),
            "invalid SSH user"
        );
        let mut fields = self.host_key.split_whitespace();
        ensure!(
            self.host_key.len() <= 8192
                && !self.host_key.contains(['\n', '\r', '\0'])
                && matches!(
                    fields.next(),
                    Some(
                        "ssh-ed25519"
                            | "ssh-rsa"
                            | "ecdsa-sha2-nistp256"
                            | "ecdsa-sha2-nistp384"
                            | "ecdsa-sha2-nistp521"
                    )
                )
                && fields.next().is_some_and(|s| s.len() >= 40
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b))),
            "provide a verified SSH host public key"
        );
        ensure!(
            match self.method.as_str() {
                "password" =>
                    !self.secret.is_empty()
                        && self.secret.len() <= 1024
                        && !self.secret.contains(['\0', '\r', '\n']),
                "key" =>
                    self.secret.len() <= 32768
                        && self.secret.starts_with("-----BEGIN ")
                        && self.secret.contains("PRIVATE KEY-----")
                        && !self.secret.contains('\0'),
                _ => false,
            },
            "invalid SSH credential"
        );
        Ok(())
    }
}

pub struct Client {
    stage: Staging,
    host: String,
    port: u16,
    user: String,
    password: Option<io::PipeReader>,
}
impl Client {
    pub(crate) fn prepare(parent: &Path, p: Profile) -> Result<Self> {
        p.validate()?;
        let stage = Staging::new(parent)?;
        let write = |name: &str, text: &str| -> io::Result<()> {
            let mut file = std::fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .mode(0o600)
                .custom_flags(libc::O_NOFOLLOW)
                .open(stage.path().join(name))?;
            writeln!(file, "{text}")
        };
        write(
            "known_hosts",
            &format!(
                "armilore-host {}",
                p.host_key
                    .split_whitespace()
                    .take(2)
                    .collect::<Vec<_>>()
                    .join(" ")
            ),
        )?;
        let password = if p.method == "key" {
            write("identity", &p.secret.replace("\r\n", "\n").trim_end())?;
            None
        } else {
            let (reader, mut writer) = io::pipe()?;
            writeln!(writer, "{}", p.secret)?;
            Some(reader)
        };
        Ok(Self {
            stage,
            host: p.host,
            port: p.port,
            user: p.user,
            password,
        })
    }
    pub(super) fn command(&self, interactive: bool) -> io::Result<Command> {
        let mut cmd = if let Some(reader) = &self.password {
            let fd = reader.as_raw_fd();
            let mut cmd = Command::new("sshpass");
            cmd.arg("-d").arg(fd.to_string()).arg("ssh").args([
                "-oPreferredAuthentications=password",
                "-oNumberOfPasswordPrompts=1",
            ]);
            // SAFETY: this client retains the dedicated password pipe until the child exits.
            unsafe {
                cmd.pre_exec(move || {
                    if libc::fcntl(fd, libc::F_SETFD, 0) < 0 {
                        Err(io::Error::last_os_error())
                    } else {
                        Ok(())
                    }
                });
            }
            cmd
        } else {
            let mut cmd = Command::new("ssh");
            cmd.args([
                "-oBatchMode=yes",
                "-oIdentitiesOnly=yes",
                "-oIdentityAgent=none",
                "-i",
                "identity",
            ]);
            cmd
        };
        cmd.current_dir(self.stage.path())
            .env_remove("SSH_AUTH_SOCK")
            .args([
                "-F",
                "/dev/null",
                "-oConnectTimeout=10",
                "-oStrictHostKeyChecking=yes",
                "-oHostKeyAlias=armilore-host",
                "-oUserKnownHostsFile=known_hosts",
                "-oGlobalKnownHostsFile=/dev/null",
                "-oUpdateHostKeys=no",
                "-oClearAllForwardings=yes",
                "-oEscapeChar=none",
                "-oServerAliveInterval=30",
                if interactive { "-tt" } else { "-T" },
            ])
            .arg("-p")
            .arg(self.port.to_string())
            .arg("-l")
            .arg(&self.user)
            .arg("--")
            .arg(&self.host)
            .kill_on_drop(true);
        if !interactive {
            cmd.arg("true");
        }
        Ok(cmd)
    }
    pub(crate) async fn check(&self) -> Result<()> {
        let mut cmd = self.command(false)?;
        cmd.stdin(Stdio::null())
            .stderr(Stdio::null())
            .stdout(Stdio::null());
        ensure!(
            tokio::time::timeout(Duration::from_secs(15), cmd.status())
                .await??
                .success(),
            "SSH connection failed"
        );
        Ok(())
    }
}
