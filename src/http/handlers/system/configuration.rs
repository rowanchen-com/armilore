//! Fixed configuration files only. Pin a revision, validate before reload,
//! and retain the original file and permissions through a failed reload.
use super::*;
use crate::{
    auth::sha256_hex,
    host::{checked_host, read_config, run_host},
    http::extract::AdminSession,
    ops::{self, FileBackup},
};
use anyhow::{Result, bail, ensure};
use axum::Json;
use std::net::IpAddr;
use std::path::Path;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Edit {
    kind: String,
    revision: Option<String>,
    text: Option<String>,
}

pub(super) async fn handle(
    State(state): State<AppState>,
    AdminSession(user): AdminSession,
    headers: HeaderMap,
    Json(req): Json<Edit>,
) -> ApiResult {
    let ip = client_ip(&headers);
    let (path, lock) = match req.kind.as_str() {
        "sshd" => ("/etc/ssh/sshd_config", "system"),
        "jail" => ("/etc/fail2ban/jail.local", "firewall"),
        "hosts" => ("/etc/hosts", "system"),
        "dns" => ("/etc/resolv.conf", "system"),
        _ => return Err(ApiError::bad_request("unsupported system file")),
    };
    crate::http::handlers::finish_change(async move {
        let data = ops::run_audited(
            &state.db,
            lock,
            ops::Audit {
                scope: "system",
                target: path,
                action: if req.text.is_some() { "update" } else { "read" },
                actor: &user.username,
                ip: &ip,
            },
            || async {
                let path = Path::new(path);
                ensure!(
                    !path.is_symlink(),
                    "managed symlinks must be edited with their system manager"
                );
                let old = read_config(path)?;
                let text = if let Some(source) = req.text {
                    ensure!(
                        req.revision.as_deref() == Some(sha256_hex(&old).as_str()),
                        "file changed; reload before saving"
                    );
                    let source = source.replace("\r\n", "\n");
                    ensure!(
                        source.len() <= 524288 && !source.contains(['\0', '\r']),
                        "invalid file"
                    );
                    validate(&req.kind, &source)?;
                    if req.kind == "jail" {
                        crate::firewall::safety::ensure_idle(&state)?
                    }
                    let previous = if req.kind == "sshd" {
                        let (ok, settings) = run_host("sshd", &["-T"]).await?;
                        if ok { settings } else { String::new() }
                    } else {
                        String::new()
                    };
                    let mut before = FileBackup::capture_optional(&[path])?;
                    ensure!(read_config(path)? == old, "file changed");
                    before.apply_writes(&[(path, source.as_bytes())])?;
                    if let Err(e) = activate(&req.kind, &previous).await {
                        before.rollback()?;
                        if req.kind == "sshd" {
                            let _ = super::ssh::reload_ssh().await;
                        }
                        if req.kind == "jail" {
                            let _ = run_host("fail2ban-client", &["reload"]).await;
                        }
                        return Err(e);
                    }
                    source
                } else {
                    old
                };
                Ok(json!({"text":text,"revision":sha256_hex(&text)}))
            },
        )
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
        let mut res = ok_value(data)?;
        res.headers_mut().insert(
            "cache-control",
            axum::http::HeaderValue::from_static("no-store"),
        );
        Ok(res)
    })
    .await
}

fn validate(kind: &str, text: &str) -> Result<()> {
    if !matches!(kind, "dns" | "hosts") {
        return Ok(());
    }
    let mut found = false;
    for line in text.lines() {
        let mut fields = line.split('#').next().unwrap_or("").split_whitespace();
        let Some(first) = fields.next() else { continue };
        if kind == "dns" {
            match first {
                "nameserver" => {
                    ensure!(
                        fields.next().is_some_and(|s| s
                            .split('%')
                            .next()
                            .is_some_and(|ip| ip.parse::<IpAddr>().is_ok()))
                            && fields.next().is_none(),
                        "invalid nameserver"
                    );
                    found = true;
                }
                "options" | "search" | "domain" | "sortlist" => {}
                _ => bail!("unsupported resolver setting"),
            }
        } else {
            let ip = first.parse::<IpAddr>()?;
            let names = fields.collect::<Vec<_>>();
            ensure!(
                !names.is_empty()
                    && names.iter().all(|s| s.len() <= 253
                        && s.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))),
                "invalid hosts entry"
            );
            found |= ip.is_loopback() && names.contains(&"localhost");
        }
    }
    ensure!(found, "keep a nameserver or localhost entry");
    Ok(())
}

async fn activate(kind: &str, previous: &str) -> Result<()> {
    match kind {
        "sshd" => {
            checked_host("sshd", &["-t"]).await?;
            let (ok, text) = run_host("sshd", &["-T"]).await?;
            ensure!(
                ok && (text.lines().any(|line| line == "passwordauthentication yes"
                    || line == "pubkeyauthentication yes")),
                "keep an SSH authentication method enabled"
            );
            for port in text
                .lines()
                .filter(|line| !previous.lines().any(|old| old == *line))
                .filter_map(|line| line.strip_prefix("port "))
            {
                crate::firewall::exposure::ssh_allowed(port.parse()?).await?;
            }
            super::ssh::reload_ssh().await?;
        }
        "jail" => {
            checked_host("fail2ban-client", &["-t"]).await?;
            if run_host("systemctl", &["is-active", "--quiet", "fail2ban"])
                .await?
                .0
            {
                checked_host("fail2ban-client", &["reload"]).await?
            }
        }
        _ => {}
    }
    Ok(())
}
