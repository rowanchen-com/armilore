use crate::host::run_host;
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use anyhow::{Context, Result, bail, ensure};
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::fs;
use std::path::{Path as FsPath, PathBuf};

#[derive(Serialize)]
struct SshConfigView {
    #[serde(flatten)]
    settings: SshSettings,
    authorized_keys: Vec<String>,
}

#[derive(Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct SshSettings {
    port: u16,
    #[serde(default)]
    listen_address: String,
    #[serde(default)]
    use_dns: bool,
    permit_root_login: String,
    password_auth: bool,
    pubkey_auth: bool,
    max_auth_tries: u16,
}

impl SshSettings {
    async fn effective() -> Result<Self> {
        let (ok, raw) = run_host("sshd", &["-T"]).await?;
        ensure!(ok, "cannot read effective sshd settings: {raw}");
        let field = |key: &str| -> Result<&str> {
            raw.lines()
                .find_map(|line| {
                    let mut parts = line.split_whitespace();
                    if parts.next()?.eq_ignore_ascii_case(key) {
                        parts.next()
                    } else {
                        None
                    }
                })
                .with_context(|| format!("missing sshd setting: {key}"))
        };
        let enabled = |key: &str| match field(key)? {
            "yes" => Ok(true),
            "no" => Ok(false),
            other => bail!("unexpected {key} value: {other}"),
        };
        let root = match field("permitrootlogin")? {
            "without-password" => "prohibit-password",
            policy => policy,
        };
        Ok(Self {
            port: field("port")?.parse()?,
            listen_address: {
                let mut addresses = raw
                    .lines()
                    .filter_map(|s| s.strip_prefix("listenaddress "))
                    .filter_map(|v| {
                        v.split_whitespace()
                            .next()?
                            .parse::<std::net::SocketAddr>()
                            .ok()
                    })
                    .map(|v| v.ip())
                    .collect::<Vec<_>>();
                addresses.sort_unstable();
                addresses.dedup();
                if addresses.len() == 2 && addresses.iter().all(|ip| ip.is_unspecified()) {
                    String::new()
                } else {
                    addresses
                        .iter()
                        .map(ToString::to_string)
                        .collect::<Vec<_>>()
                        .join(",")
                }
            },
            use_dns: enabled("usedns")?,
            permit_root_login: root.to_owned(),
            password_auth: enabled("passwordauthentication")?,
            pubkey_auth: enabled("pubkeyauthentication")?,
            max_auth_tries: field("maxauthtries")?.parse()?,
        })
    }

    async fn apply(&self) -> Result<()> {
        let current = Self::effective().await?;
        if self.port != current.port {
            crate::firewall::exposure::ssh_allowed(self.port).await?;
            ensure!(
                !crate::host::ports::listening_tcp_ports().contains(&self.port),
                "requested SSH port is in use"
            );
        }
        let main = FsPath::new("/etc/ssh/sshd_config");
        let dropin = FsPath::new("/etc/ssh/sshd_config.d/99-armilore.conf");
        let updated = ensure_sshd_include_directive(&crate::host::read_config(main)?);
        let mut body = format!(
            "# Managed by Armilore\nPort {}\nPermitRootLogin {}\nPasswordAuthentication {}\nPubkeyAuthentication {}\nMaxAuthTries {}\n",
            self.port,
            self.permit_root_login,
            if self.password_auth { "yes" } else { "no" },
            if self.pubkey_auth { "yes" } else { "no" },
            self.max_auth_tries,
        );
        body.push_str(if self.use_dns {
            "UseDNS yes\n"
        } else {
            "UseDNS no\n"
        });
        if !self.listen_address.is_empty() {
            ensure!(self.listen_address.len() <= 1024, "too many SSH listeners");
            for address in self.listen_address.split(',') {
                let ip = address.parse::<std::net::IpAddr>()?;
                body.push_str(&format!("ListenAddress {ip}\n"));
            }
        }
        fs::create_dir_all("/etc/ssh/sshd_config.d")?;
        ensure!(
            FsPath::new("/etc/ssh/sshd_config.d")
                .symlink_metadata()?
                .is_dir(),
            "invalid sshd config directory"
        );
        let mut writes = vec![(dropin, body.as_bytes())];
        if let Some(text) = &updated {
            writes.push((main, text.as_bytes()));
        }
        let paths: Vec<_> = writes.iter().map(|(path, _)| *path).collect();
        let mut backup = crate::ops::FileBackup::capture_optional(&paths)?;
        let result = async {
            backup.apply_writes(&writes)?;
            let (ok, out) = run_host("sshd", &["-t"]).await?;
            ensure!(ok, "sshd rejected configuration: {out}");
            ensure!(
                Self::effective().await? == *self,
                "another sshd directive overrides these settings"
            );
            reload_ssh().await
        }
        .await;
        if let Err(e) = result {
            backup
                .rollback()
                .map_err(|rb| anyhow::anyhow!("{e}; rollback failed: {rb}"))?;
            let _ = reload_ssh().await;
            return Err(e);
        }
        Ok(())
    }
}

fn authorized_keys_path() -> PathBuf {
    if let Ok(home) = std::env::var("HOME") {
        PathBuf::from(home).join(".ssh/authorized_keys")
    } else {
        PathBuf::from("/root/.ssh/authorized_keys")
    }
}

pub async fn get_ssh_toolbox(_: AdminUser) -> ApiResult {
    let settings = SshSettings::effective().await?;
    let path = authorized_keys_path();
    let content = if path.parent().is_some_and(|p| p.exists()) {
        crate::host::read_config(&path)?
    } else {
        String::new()
    };
    let authorized_keys = content
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .map(str::to_owned)
        .collect();
    ok_json(SshConfigView {
        settings,
        authorized_keys,
    })
}

pub async fn save_ssh_config(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SshSettings>,
) -> ApiResult {
    if req.port == 0 || !(1..=20).contains(&req.max_auth_tries) {
        return Err(ApiError::bad_request(
            "SSH port must be 1-65535 and MaxAuthTries must be 1-20",
        ));
    }
    if !matches!(
        req.permit_root_login.as_str(),
        "yes" | "no" | "prohibit-password" | "forced-commands-only"
    ) {
        return Err(ApiError::bad_request("invalid PermitRootLogin policy"));
    }
    if !req.password_auth && !req.pubkey_auth {
        return Err(ApiError::bad_request(
            "keep at least one SSH authentication method enabled",
        ));
    }
    let ip = client_ip(&headers);
    crate::http::handlers::finish_change(async move {
        crate::ops::run_audited(
            &state.db,
            "system",
            crate::ops::Audit {
                scope: "system",
                action: "save",
                target: &format!("sshd:port={}", req.port),
                actor: &user.username,
                ip: &ip,
            },
            || req.apply(),
        )
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
        ok_value(json!({ "saved": true }))
    })
    .await
}

pub(super) async fn reload_ssh() -> Result<()> {
    for unit in ["sshd", "ssh"] {
        if run_host("systemctl", &["is-active", "--quiet", unit])
            .await?
            .0
        {
            let (ok, out) = run_host("systemctl", &["reload", unit]).await?;
            ensure!(ok, "cannot reload {unit}: {out}");
            return Ok(());
        }
    }
    bail!("no active SSH service to reload")
}

#[derive(Deserialize)]
pub struct SshKeyRequest {
    key: String,
}

pub async fn add_ssh_key(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SshKeyRequest>,
) -> ApiResult {
    let key = req.key.trim();
    if key.len() < 32
        || key.len() > 8192
        || key.contains(['\n', '\r', '\0'])
        || !["ssh-ed25519 ", "ssh-rsa ", "ecdsa-sha2-"]
            .iter()
            .any(|p| key.starts_with(p))
    {
        return Err(ApiError::bad_request(
            "valid OpenSSH public key (ssh-ed25519 / ssh-rsa / ecdsa) required",
        ));
    }
    let _guard = crate::ops::lock_resource("system").await;
    let path = authorized_keys_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| ApiError::internal(e.to_string()))?;
    }
    let mut existing = crate::host::read_config(&path)?;
    if !existing.lines().any(|l| l.trim() == key) {
        if !existing.is_empty() && !existing.ends_with('\n') {
            existing.push('\n');
        }
        existing.push_str(key);
        existing.push('\n');
        crate::ops::write_atomic(&path, existing.as_bytes())
            .map_err(|e| ApiError::internal(e.to_string()))?;
    }
    state.db.log_operation(
        "system",
        "create",
        "ssh:authorized_key",
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "added": true }))
}

pub async fn delete_ssh_key(
    State(state): State<AppState>,
    Path((_entrance, index)): Path<(String, usize)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SshKeyRequest>,
) -> ApiResult {
    let _guard = crate::ops::lock_resource("system").await;
    let path = authorized_keys_path();
    let existing = crate::host::read_config(&path)?;
    let mut lines: Vec<_> = existing.split_inclusive('\n').collect();
    let (pos, line) = lines
        .iter()
        .enumerate()
        .filter(|(_, line)| !line.trim().is_empty() && !line.trim().starts_with('#'))
        .nth(index)
        .ok_or_else(|| ApiError::not_found("SSH key no longer exists"))?;
    if line.trim() != req.key.trim() {
        return Err(ApiError::bad_request(
            "SSH keys changed; refresh before deleting",
        ));
    }
    lines.remove(pos);
    let next = lines.concat();
    crate::ops::write_atomic(&path, next.as_bytes())
        .map_err(|e| ApiError::internal(e.to_string()))?;
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    }
    state.db.log_operation(
        "system",
        "delete",
        &format!("ssh:authorized_key#{index}"),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "deleted": index }))
}

fn ensure_sshd_include_directive(raw: &str) -> Option<String> {
    let has_include = raw
        .lines()
        .map(|l| l.split('#').next().unwrap_or_default().trim())
        .take_while(|l| {
            !l.split_whitespace()
                .next()
                .is_some_and(|key| key.eq_ignore_ascii_case("match"))
        })
        .any(|line| {
            let mut fields = line.split_whitespace();
            fields
                .next()
                .is_some_and(|key| key.eq_ignore_ascii_case("include"))
                && fields.any(|v| {
                    matches!(
                        v,
                        "/etc/ssh/sshd_config.d/*.conf" | "/etc/ssh/sshd_config.d/99-armilore.conf"
                    )
                })
        });
    if has_include {
        None
    } else {
        Some(format!("Include /etc/ssh/sshd_config.d/*.conf\n{raw}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sshd_include_is_idempotent() {
        let base = "Port 22\nPermitRootLogin yes\n";
        let added = ensure_sshd_include_directive(base).unwrap();
        assert!(added.starts_with("Include /etc/ssh/sshd_config.d/*.conf\n"));
        assert!(ensure_sshd_include_directive(&added).is_none());
    }
}
