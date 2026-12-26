//! Host operations toolbox: SSH hardening & authorized_keys, Swap management,
//! Hostname/Timezone/DNS/Sysctl tuning, and Armilore-managed systemd daemon supervisor.

use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use anyhow::{Context, Result, bail, ensure};
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path as FsPath, PathBuf};
use std::time::Duration;
use tokio::process::Command;

async fn run_host(bin: &str, args: &[&str]) -> Result<(bool, String)> {
    let out = tokio::time::timeout(
        Duration::from_secs(12),
        Command::new(bin).args(args).kill_on_drop(true).output(),
    )
    .await
    .map_err(|_| anyhow::anyhow!("{bin} timed out"))?
    .map_err(|e| anyhow::anyhow!("{bin}: {e}"))?;
    let text = format!(
        "{}\n{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    )
    .trim()
    .to_string();
    Ok((out.status.success(), text))
}

// ---------------------------------------------------------------------------
// 1. SSH Hardening & Authorized Keys
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SshConfigView {
    pub editable: bool,
    pub port: u16,
    pub permit_root_login: String,
    pub password_auth: bool,
    pub pubkey_auth: bool,
    pub max_auth_tries: u16,
    pub authorized_keys: Vec<String>,
}

fn parse_sshd_config(raw: &str) -> (u16, String, bool, bool, u16) {
    let mut port = 22u16;
    let mut root = "yes".to_string();
    let mut pass = true;
    let mut pubkey = true;
    let mut tries = 6u16;
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let Some(k) = parts.next() else { continue };
        let Some(v) = parts.next() else { continue };
        match k.to_ascii_lowercase().as_str() {
            "port" => {
                if let Ok(p) = v.parse::<u16>() {
                    port = p;
                }
            }
            "permitrootlogin" => root = v.to_ascii_lowercase(),
            "passwordauthentication" => pass = v.eq_ignore_ascii_case("yes"),
            "pubkeyauthentication" => pubkey = v.eq_ignore_ascii_case("yes"),
            "maxauthtries" => {
                if let Ok(t) = v.parse::<u16>() {
                    tries = t;
                }
            }
            _ => {}
        }
    }
    (port, root, pass, pubkey, tries)
}

fn authorized_keys_path() -> PathBuf {
    if let Ok(home) = std::env::var("HOME") {
        PathBuf::from(home).join(".ssh/authorized_keys")
    } else {
        PathBuf::from("/root/.ssh/authorized_keys")
    }
}

pub async fn get_ssh_toolbox(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let raw = if state.full_host_access {
        match run_host("sshd", &["-T"]).await {
            Ok((true, effective)) => effective,
            _ => fs::read_to_string("/etc/ssh/sshd_config").unwrap_or_default(),
        }
    } else {
        String::new()
    };
    let (port, permit_root_login, password_auth, pubkey_auth, max_auth_tries) =
        parse_sshd_config(&raw);
    let keys: Vec<String> = if state.full_host_access {
        fs::read_to_string(authorized_keys_path())
            .unwrap_or_default()
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty() && !l.starts_with('#'))
            .map(str::to_string)
            .collect()
    } else {
        Vec::new()
    };
    ok_json(SshConfigView {
        editable: state.full_host_access,
        port,
        permit_root_login,
        password_auth,
        pubkey_auth,
        max_auth_tries,
        authorized_keys: keys,
    })
}

#[derive(Deserialize)]
pub struct SaveSshConfigRequest {
    port: u16,
    permit_root_login: String,
    password_auth: bool,
    pubkey_auth: bool,
    max_auth_tries: u16,
}

pub async fn save_ssh_config(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SaveSshConfigRequest>,
) -> ApiResult {
    crate::http::handlers::finish_change(async move {
    if !state.full_host_access {
        return Err(ApiError::forbidden(
            "SSH configuration requires Linux host access",
        ));
    }
    if req.port == 0 {
        return Err(ApiError::bad_request("SSH port must be 1-65535"));
    }
    let root_policy = req.permit_root_login.trim().to_ascii_lowercase();
    if !matches!(
        root_policy.as_str(),
        "yes" | "no" | "prohibit-password" | "without-password"
    ) {
        return Err(ApiError::bad_request("invalid PermitRootLogin policy"));
    }
    if !req.password_auth && !req.pubkey_auth {
        return Err(ApiError::bad_request(
            "keep at least one SSH authentication method enabled",
        ));
    }
    let tries = req.max_auth_tries.clamp(1, 20);
    let ip = client_ip(&headers);
    crate::ops::run_audited(
        &state.db,
        "system",
        "system",
        "save",
        &format!("sshd:port={}", req.port),
        &user.username,
        &ip,
        || async {
            let main_cfg = FsPath::new("/etc/ssh/sshd_config");
            let dropin = FsPath::new("/etc/ssh/sshd_config.d/99-armilore.conf");
            if let Some(parent) = dropin.parent() {
                fs::create_dir_all(parent)?;
            }
            let body = format!(
                "# Managed by Armilore\nPort {}\nPermitRootLogin {root_policy}\nPasswordAuthentication {}\nPubkeyAuthentication {}\nMaxAuthTries {tries}\n",
                req.port,
                if req.password_auth { "yes" } else { "no" },
                if req.pubkey_auth { "yes" } else { "no" },
            );
            let updated_main = if main_cfg.is_file() {
                let raw = fs::read_to_string(main_cfg)?;
                ensure_sshd_include_directive(&raw)
            } else {
                None
            };
            let mut backup = if updated_main.is_some() {
                crate::ops::FileBackup::capture_optional(&[main_cfg, dropin])?
            } else {
                crate::ops::FileBackup::capture_optional(&[dropin])?
            };
            let result=async {
                if let Some(ref main)=updated_main{
                    backup.apply_writes(&[(main_cfg,main.as_bytes()),(dropin,body.as_bytes())])?;
                } else {backup.apply_writes(&[(dropin,body.as_bytes())])?;}
                let (ok,out)=run_host("sshd",&["-t"]).await?;
                ensure!(ok,"sshd rejected configuration: {out}");
                let (ok,effective)=run_host("sshd",&["-T"]).await?;
                ensure!(ok,"cannot read effective sshd settings: {effective}");
                let (port,root,pass,pk,max)=parse_sshd_config(&effective);
                let normalize=|s:&str|s.replace("without-password","prohibit-password");
                ensure!(port==req.port && normalize(&root)==normalize(&root_policy) && pass==req.password_auth &&
                     pk==req.pubkey_auth && max==tries,"another sshd directive overrides these settings");
                reload_ssh().await
            }.await;
            if let Err(e)=result {
                backup.rollback().map_err(|rb| anyhow::anyhow!("{e}; rollback failed: {rb}"))?;
                return Err(e);
            }
            Ok(())
        },
    )
    .await
    .map_err(|e| ApiError::bad_request(e.to_string()))?;

    ok_value(json!({ "saved": true }))
    }).await
}

async fn reload_ssh() -> Result<()> {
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
    if !state.full_host_access {
        return Err(ApiError::forbidden("SSH keys require Linux host access"));
    }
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
    let mut existing = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(ApiError::internal(e.to_string())),
    };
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
    if !state.full_host_access {
        return Err(ApiError::forbidden("SSH keys require Linux host access"));
    }
    let _guard = crate::ops::lock_resource("system").await;
    let path = authorized_keys_path();
    let existing = fs::read_to_string(&path).map_err(|e| ApiError::internal(e.to_string()))?;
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
    #[cfg(unix)]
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

async fn swap_command(bin: &str, args: &[&str]) -> Result<()> {
    let (ok, out) = run_host(bin, args).await?;
    ensure!(ok, "{bin} failed: {out}");
    Ok(())
}

async fn reload_mount_units() -> Result<()> {
    if FsPath::new("/run/systemd/system").is_dir() {
        checked_host("systemctl", &["daemon-reload"]).await?;
    }
    Ok(())
}

async fn allocate_swap(path: &str, size: u32) -> Result<()> {
    // Some filesystems do not implement fallocate. Write real blocks on those hosts.
    if matches!(
        run_host("fallocate", &["-l", &format!("{size}M"), path]).await,
        Ok((true, _))
    ) {
        return Ok(());
    }
    let path = path.to_string();
    tokio::task::spawn_blocking(move || -> Result<()> {
        use std::io::Write;
        let mut options = fs::OpenOptions::new();
        options.write(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW);
        }
        let mut file = options.open(path)?;
        let block = vec![0u8; 1024 * 1024];
        for _ in 0..size {
            file.write_all(&block)?;
        }
        file.sync_all()?;
        Ok(())
    })
    .await?
}

async fn replace_swap(size: u32) -> Result<()> {
    let path = FsPath::new("/swapfile");
    let fstab = FsPath::new("/etc/fstab");
    let raw = fs::read_to_string(fstab)?;
    ensure!(fstab.symlink_metadata()?.is_file(), "invalid fstab");
    let active = fs::read_to_string("/proc/swaps")?
        .lines()
        .any(|line| line.split_whitespace().next() == Some("/swapfile"));
    ensure!(!path.is_symlink(), "unexpected swap path");
    let exists = path.try_exists()?;
    if exists {
        ensure!(path.symlink_metadata()?.is_file(), "unexpected swap path");
        let registered = raw.lines().any(|line| {
            let mut words = line.split_whitespace();
            words.next() == Some("/swapfile") && words.nth(1) == Some("swap")
        });
        ensure!(
            active || registered,
            "refusing to replace an unmanaged file"
        );
    }
    let id = uuid::Uuid::new_v4().simple().to_string();
    let temp = format!("/.armilore-swap-{id}");
    let previous = format!("{temp}.previous");
    let mut staged = false;
    let mut moved = false;
    let mut installed = false;
    let mut stopped = false;
    let updated = update_fstab_swap_entry(&raw, size > 0);
    let mut wrote = false;
    let result = async {
        if size > 0 {
            let mut opts = fs::OpenOptions::new();
            opts.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            opts.open(&temp)?;
            staged = true;
            allocate_swap(&temp, size).await?;
            swap_command("mkswap", &[&temp]).await?;
        }
        ensure!(
            fs::read_to_string(fstab)? == raw,
            "fstab changed during allocation"
        );
        if active {
            swap_command("swapoff", &["/swapfile"]).await?;
            stopped = true;
        }
        if exists {
            fs::rename(path, &previous)?;
            moved = true;
        }
        if size > 0 {
            fs::rename(&temp, path)?;
            staged = false;
            installed = true;
            swap_command("swapon", &["/swapfile"]).await?;
        }
        ensure!(
            fs::read_to_string(fstab)? == raw,
            "fstab changed during swap update"
        );
        crate::ops::write_atomic(fstab, updated.as_bytes())?;
        wrote = true;
        reload_mount_units().await
    }
    .await;
    if let Err(e) = result {
        if staged {
            let _ = fs::remove_file(&temp);
        }
        let rollback = async {
            if installed {
                if fs::read_to_string("/proc/swaps")?
                    .lines()
                    .any(|line| line.split_whitespace().next() == Some("/swapfile"))
                {
                    swap_command("swapoff", &["/swapfile"]).await?;
                }
                fs::remove_file(path)?;
            }
            if moved {
                fs::rename(&previous, path)?;
            }
            if stopped {
                swap_command("swapon", &["/swapfile"]).await?;
            }
            if wrote {
                ensure!(
                    fs::read_to_string(fstab)? == updated,
                    "fstab changed during rollback"
                );
                crate::ops::write_atomic(fstab, raw.as_bytes())?;
                reload_mount_units().await?;
            }
            Ok::<_, anyhow::Error>(())
        }
        .await;
        if let Err(rb) = rollback {
            bail!("{e}; swap recovery failed: {rb}, previous path: {previous}");
        }
        return Err(e);
    }
    if moved {
        fs::remove_file(previous)?;
    }
    Ok(())
}

fn update_fstab_swap_entry(raw: &str, enable: bool) -> String {
    let mut lines: Vec<String> = raw
        .lines()
        .filter(|l| {
            let trimmed = l.trim();
            let mut words = trimmed.split_whitespace();
            !(words.next() == Some("/swapfile") && words.nth(1) == Some("swap"))
        })
        .map(str::to_string)
        .collect();
    if enable {
        lines.push("/swapfile none swap sw 0 0".into());
    }
    if lines.is_empty() {
        String::new()
    } else {
        format!("{}\n", lines.join("\n"))
    }
}

// ---------------------------------------------------------------------------
// 1b. General /etc/fstab Mount Management (with atomic rollback)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FstabRecord {
    pub device: String,
    pub mount_point: String,
    pub fs_type: String,
    pub options: String,
    pub dump: String,
    pub pass: String,
}

fn is_protected_mount(mount_point: &str) -> bool {
    let path = FsPath::new(mount_point.trim());
    path == FsPath::new("/")
        || ["/boot", "/usr", "/etc", "/proc", "/sys", "/dev"]
            .iter()
            .any(|root| path.starts_with(root))
        || path == FsPath::new("/var")
}

fn validate_fstab_token(raw: &str, label: &str) -> Result<String> {
    let val = raw.trim();
    ensure!(
        !val.is_empty()
            && !val.starts_with('-')
            && val.len() <= 256
            && !val
                .chars()
                .any(|c| c.is_whitespace() || c.is_control() || c == '#'),
        "invalid fstab {label}"
    );
    Ok(val.to_string())
}

fn normalize_mount_point(fs_type: &str, raw: &str) -> Result<String> {
    if fs_type == "swap" {
        return Ok("none".into());
    }
    let val = validate_fstab_token(raw, "mount_point")?;
    ensure!(val.starts_with('/'), "mount_point must be an absolute path");
    ensure!(
        !val.contains('\\') && !val.split('/').any(|p| matches!(p, "." | "..")),
        "invalid mount point"
    );
    let cleaned = FsPath::new(&val).components().collect::<PathBuf>();
    ensure!(
        !cleaned.ancestors().any(|p| p.is_symlink()),
        "mount point contains a symbolic link"
    );
    Ok(cleaned.display().to_string())
}

fn parse_fstab_entries(raw: &str) -> Vec<FstabRecord> {
    let mut out = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let cols: Vec<&str> = trimmed.split_whitespace().collect();
        if cols.len() < 4 {
            continue;
        }
        out.push(FstabRecord {
            device: cols[0].to_string(),
            mount_point: cols[1].to_string(),
            fs_type: cols[2].to_string(),
            options: cols[3].to_string(),
            dump: cols.get(4).copied().unwrap_or("0").to_string(),
            pass: cols.get(5).copied().unwrap_or("0").to_string(),
        });
    }
    out
}

fn format_fstab_line(rec: &FstabRecord) -> String {
    format!(
        "{}\t{}\t{}\t{}\t{}\t{}",
        rec.device, rec.mount_point, rec.fs_type, rec.options, rec.dump, rec.pass
    )
}

fn edit_fstab_content(
    raw: &str,
    match_key: Option<(&str, &str)>,
    replacement: Option<&FstabRecord>,
) -> String {
    let mut out = Vec::new();
    let mut replaced = false;
    for line in raw.lines() {
        let trimmed = line.trim();
        if !trimmed.is_empty() && !trimmed.starts_with('#') {
            let cols: Vec<&str> = trimmed.split_whitespace().collect();
            if cols.len() >= 4
                && let Some((old_dev, old_mp)) = match_key
                && cols[0] == old_dev
                && cols[1] == old_mp
                && !replaced
            {
                replaced = true;
                if let Some(rec) = replacement {
                    out.push(format_fstab_line(rec));
                }
                continue;
            }
        }
        out.push(line.to_string());
    }
    if !replaced && let Some(rec) = replacement {
        out.push(format_fstab_line(rec));
    }
    if out.is_empty() {
        String::new()
    } else {
        format!("{}\n", out.join("\n"))
    }
}

fn read_mounted_targets() -> std::collections::HashSet<String> {
    let mut mounted = std::collections::HashSet::new();
    if let Ok(raw) = fs::read_to_string("/proc/mounts") {
        for line in raw.lines() {
            let mut cols = line.split_whitespace();
            let _dev = cols.next();
            if let Some(mp) = cols.next() {
                mounted.insert(mp.to_string());
            }
        }
    }
    if let Ok(raw) = fs::read_to_string("/proc/swaps") {
        for line in raw.lines().skip(1) {
            if let Some(dev) = line.split_whitespace().next() {
                mounted.insert(dev.to_string());
            }
        }
    }
    mounted
}

async fn run_host_timeout(bin: &str, args: &[&str], secs: u64) -> Result<(bool, String)> {
    let out = tokio::time::timeout(
        Duration::from_secs(secs),
        Command::new(bin).args(args).kill_on_drop(true).output(),
    )
    .await
    .map_err(|_| anyhow::anyhow!("{bin} timed out after {secs}s"))?
    .map_err(|e| anyhow::anyhow!("{bin}: {e}"))?;
    let text = format!(
        "{}\n{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    )
    .trim()
    .to_string();
    Ok((out.status.success(), text))
}

pub async fn list_fstab(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let mut revision = String::new();
    let entries = if state.full_host_access {
        let raw =
            fs::read_to_string("/etc/fstab").map_err(|e| ApiError::internal(e.to_string()))?;
        revision = crate::auth::sha256_hex(&raw);
        let mounted_set = read_mounted_targets();
        parse_fstab_entries(&raw)
            .into_iter()
            .map(|rec| {
                let is_mounted = if rec.fs_type == "swap" {
                    mount_identity(&rec).is_ok_and(|key| mounted_set.contains(&key))
                } else {
                    mounted_set.contains(&rec.mount_point)
                };
                json!({
                    "device": rec.device,
                    "mount_point": rec.mount_point,
                    "fs_type": rec.fs_type,
                    "options": rec.options,
                    "dump": rec.dump,
                    "pass": rec.pass,
                    "mounted": is_mounted,
                    "protected": is_protected_mount(&rec.mount_point),
                })
            })
            .collect::<Vec<_>>()
    } else {
        Vec::new()
    };
    ok_value(json!({
        "editable": state.full_host_access,
        "revision":revision,
        "entries": entries,
    }))
}

#[derive(Deserialize)]
pub struct SaveFstabRequest {
    revision: String,
    #[serde(default)]
    old_device: Option<String>,
    #[serde(default)]
    old_mount_point: Option<String>,
    device: String,
    mount_point: String,
    fs_type: String,
    #[serde(default)]
    options: String,
    #[serde(default)]
    dump: String,
    #[serde(default)]
    pass: String,
}

fn mount_identity(entry: &FstabRecord) -> Result<String> {
    if entry.fs_type != "swap" {
        return normalize_mount_point(&entry.fs_type, &entry.mount_point);
    }
    let raw = validate_fstab_token(&entry.device, "swap device")?;
    let path = if raw.starts_with('/') {
        PathBuf::from(raw)
    } else {
        let (tag, id) = raw
            .split_once('=')
            .context("use a swap path or disk identifier")?;
        ensure!(
            !id.contains('/') && !matches!(id, "" | "." | ".."),
            "invalid swap identifier"
        );
        let folder = match tag {
            "UUID" => "by-uuid",
            "LABEL" => "by-label",
            "PARTUUID" => "by-partuuid",
            "PARTLABEL" => "by-partlabel",
            _ => bail!("unsupported swap identifier"),
        };
        FsPath::new("/dev/disk").join(folder).join(id)
    };
    ensure!(
        !path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir)),
        "invalid swap path"
    );
    Ok(path.canonicalize().unwrap_or(path).display().to_string())
}

fn active_entry(entry: &FstabRecord) -> Result<bool> {
    let key = mount_identity(entry)?;
    let swap = entry.fs_type == "swap";
    let contents = fs::read_to_string(if swap { "/proc/swaps" } else { "/proc/mounts" })?;
    Ok(contents
        .lines()
        .any(|line| line.split_whitespace().nth(if swap { 0 } else { 1 }) == Some(key.as_str())))
}

async fn deactivate_entry(entry: &FstabRecord) -> Result<()> {
    if !active_entry(entry)? {
        return Ok(());
    }
    let key = mount_identity(entry)?;
    if entry.fs_type != "swap" {
        let (matches, _) = run_host(
            "findmnt",
            &["--source", &entry.device, "--mountpoint", &key],
        )
        .await?;
        ensure!(matches, "mounted device differs from fstab at {key}");
    }
    let tool = if entry.fs_type == "swap" {
        "swapoff"
    } else {
        "umount"
    };
    let (ok, out) = run_host_timeout(tool, &["--", &key], 60).await?;
    ensure!(ok && !active_entry(entry)?, "{tool} {key}: {out}");
    Ok(())
}

async fn activate_entry(entry: &FstabRecord) -> Result<()> {
    let key = mount_identity(entry)?;
    let (ok, out) = if entry.fs_type == "swap" {
        let opts = entry
            .options
            .split(',')
            .filter(|o| *o == "discard" || o.starts_with("discard=") || o.starts_with("pri="))
            .collect::<Vec<_>>()
            .join(",");
        if opts.is_empty() {
            run_host_timeout("swapon", &["--", &key], 60).await?
        } else {
            run_host_timeout("swapon", &["-o", &opts, "--", &key], 60).await?
        }
    } else {
        fs::create_dir_all(&key)?;
        run_host_timeout("mount", &["--", &key], 60).await?
    };
    ensure!(
        ok && active_entry(entry)?,
        "could not activate {key}: {out}"
    );
    Ok(())
}

async fn apply_fstab(
    original: &str,
    updated: &str,
    old: Option<&FstabRecord>,
    next: Option<&FstabRecord>,
    unmount: bool,
) -> Result<()> {
    let path = FsPath::new("/etc/fstab");
    let was_active = old.map(active_entry).transpose()?.unwrap_or(false);
    let mut should_remount = false;
    if let Some(new) = next
        && active_entry(new)?
    {
        let prior = old
            .filter(|_| was_active)
            .context("target already in use by another mount")?;
        ensure!(
            mount_identity(prior)? == mount_identity(new)?,
            "target is already active"
        );
        should_remount =
            new.fs_type != "swap" && prior.device == new.device && prior.fs_type == new.fs_type;
        if should_remount {
            ensure!(
                run_host(
                    "findmnt",
                    &["--source", &new.device, "--mountpoint", &new.mount_point]
                )
                .await?
                .0,
                "mount source changed"
            );
        }
    }
    ensure!(
        fs::read_to_string(path)? == original,
        "fstab changed before save"
    );
    if original == updated {
        return Ok(());
    }
    let mut wrote = false;
    let mut activated = false;
    let mut remount_attempted = false;
    let result: Result<()> = async {
        if was_active
            && unmount
            && !should_remount
            && let Some(entry) = old
        {
            deactivate_entry(entry).await?;
        }
        ensure!(
            fs::read_to_string(path)? == original,
            "fstab changed during update"
        );
        crate::ops::write_atomic(path, updated.as_bytes())?;
        wrote = true;
        reload_mount_units().await?;
        if let Some(entry) = next {
            if should_remount {
                remount_attempted = true;
                let (ok, out) =
                    run_host_timeout("mount", &["-o", "remount", "--", &entry.mount_point], 60)
                        .await?;
                ensure!(ok && active_entry(entry)?, "remount failed: {out}");
            } else if !entry.options.split(',').any(|o| o == "noauto") {
                ensure!(!active_entry(entry)?, "target was activated externally");
                activated = true;
                activate_entry(entry).await?;
            }
        }
        Ok(())
    }
    .await;
    if let Err(cause) = result {
        let mut failures = Vec::new();
        if activated
            && let Some(entry) = next
            && let Err(e) = deactivate_entry(entry).await
        {
            failures.push(e.to_string());
        }
        if wrote {
            if !fs::read_to_string(path).is_ok_and(|s| s == updated) {
                failures.push("fstab was modified externally".into());
            } else if let Err(e) = crate::ops::write_atomic(path, original.as_bytes()) {
                failures.push(e.to_string());
            } else if let Err(e) = reload_mount_units().await {
                failures.push(format!("systemd reload failed: {e}"));
            }
        }
        if was_active
            && let Some(entry) = old
            && failures.is_empty()
        {
            if remount_attempted {
                if !matches!(
                    run_host_timeout("mount", &["-o", "remount", "--", &entry.mount_point], 60)
                        .await,
                    Ok((true, _))
                ) {
                    failures.push("previous mount options could not be restored".into());
                }
            } else if !active_entry(entry)?
                && let Err(e) = activate_entry(entry).await
            {
                failures.push(e.to_string());
            }
        }
        if !failures.is_empty() {
            bail!("{cause}; rollback incomplete: {}", failures.join(", "));
        }
        return Err(cause);
    }
    Ok(())
}

pub async fn save_fstab(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SaveFstabRequest>,
) -> ApiResult {
    crate::http::handlers::finish_change(async move {
        if !state.full_host_access {
            return Err(ApiError::forbidden(
                "fstab management requires Linux host access",
            ));
        }
        let ip = client_ip(&headers);
        let target_label = req.mount_point.trim().to_string();
        let res = crate::ops::run_audited(
            &state.db,
            "system",
            "system",
            "save_fstab",
            &target_label,
            &user.username,
            &ip,
            || async {
                let device = validate_fstab_token(&req.device, "device")?;
                let fs_type = validate_fstab_token(&req.fs_type, "fs_type")?;
                ensure!(
                    fs_type
                        .bytes()
                        .all(|v| v.is_ascii_alphanumeric() || b"._-".contains(&v)),
                    "invalid filesystem type"
                );
                let mount_point = normalize_mount_point(&fs_type, &req.mount_point)?;
                let options = if req.options.trim().is_empty() {
                    "defaults".to_string()
                } else {
                    validate_fstab_token(&req.options, "options")?
                };
                let dump = if req.dump.trim().is_empty() {
                    "0".to_string()
                } else {
                    let d = req.dump.trim();
                    ensure!(matches!(d, "0" | "1"), "dump must be 0 or 1");
                    d.to_string()
                };
                let pass = if req.pass.trim().is_empty() {
                    if fs_type.starts_with("ext") {
                        "2".to_string()
                    } else {
                        "0".to_string()
                    }
                } else {
                    let p = req.pass.trim();
                    ensure!(matches!(p, "0" | "1" | "2"), "pass must be 0, 1, or 2");
                    p.to_string()
                };

                if fs_type == "swap" {
                    ensure!(
                        dump == "0" && pass == "0",
                        "swap requires dump=0 and pass=0"
                    );
                }
                let old_key = match (req.old_device.as_deref(), req.old_mount_point.as_deref()) {
                    (Some(d), Some(m)) if !d.trim().is_empty() && !m.trim().is_empty() => {
                        Some((d.trim().to_string(), m.trim().to_string()))
                    }
                    _ => None,
                };
                if let Some((_, ref old_mp)) = old_key {
                    ensure!(
                        !is_protected_mount(old_mp),
                        "refusing to modify protected system mount point: {old_mp}"
                    );
                }
                ensure!(
                    !is_protected_mount(&mount_point),
                    "refusing to modify protected system mount point: {mount_point}"
                );

                let fstab = FsPath::new("/etc/fstab");
                ensure!(fstab.symlink_metadata()?.is_file(), "invalid /etc/fstab");
                let original = fs::read_to_string(fstab)?;
                let existing = parse_fstab_entries(&original);
                ensure!(
                    crate::auth::sha256_hex(&original) == req.revision,
                    "fstab has changed; refresh before saving"
                );
                let old = if let Some((d, m)) = &old_key {
                    let mut matches = existing
                        .iter()
                        .filter(|e| e.device == *d && e.mount_point == *m);
                    let row = matches.next().context("original entry no longer exists")?;
                    ensure!(matches.next().is_none(), "ambiguous duplicate entries");
                    Some(row)
                } else {
                    None
                };
                ensure!(
                    old.is_some() || (req.old_device.is_none() && req.old_mount_point.is_none()),
                    "incomplete mount identity"
                );
                if fs_type != "swap" {
                    let duplicate = existing.iter().any(|item| {
                        let is_same_old = old_key
                            .as_ref()
                            .is_some_and(|(d, m)| item.device == *d && item.mount_point == *m);
                        !is_same_old && FsPath::new(&item.mount_point) == FsPath::new(&mount_point)
                    });
                    ensure!(
                        !duplicate,
                        "mount point {mount_point} already exists in /etc/fstab"
                    );
                }

                let new_rec = FstabRecord {
                    device: device.clone(),
                    mount_point: mount_point.clone(),
                    fs_type: fs_type.clone(),
                    options: options.clone(),
                    dump,
                    pass,
                };
                if fs_type == "swap" {
                    let key = mount_identity(&new_rec)?;
                    for item in existing
                        .iter()
                        .filter(|item| item.fs_type == "swap" && Some(*item) != old)
                    {
                        ensure!(
                            mount_identity(item)? != key,
                            "swap device already configured"
                        );
                    }
                }
                let updated = edit_fstab_content(
                    &original,
                    old_key.as_ref().map(|(d, m)| (d.as_str(), m.as_str())),
                    Some(&new_rec),
                );
                apply_fstab(&original, &updated, old, Some(&new_rec), true).await?;
                Ok(json!({ "saved": true, "entry": new_rec }))
            },
        )
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
        ok_value(res)
    })
    .await
}

#[derive(Deserialize)]
pub struct DeleteFstabRequest {
    revision: String,
    device: String,
    mount_point: String,
    #[serde(default)]
    unmount: bool,
}

pub async fn delete_fstab(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<DeleteFstabRequest>,
) -> ApiResult {
    crate::http::handlers::finish_change(async move {
        if !state.full_host_access {
            return Err(ApiError::forbidden(
                "fstab management requires Linux host access",
            ));
        }
        let ip = client_ip(&headers);
        let label = req.mount_point.trim().to_string();
        let res = crate::ops::run_audited(
            &state.db,
            "system",
            "system",
            "delete_fstab",
            &label,
            &user.username,
            &ip,
            || async {
                let device = validate_fstab_token(&req.device, "device")?;
                let mount_point = validate_fstab_token(&req.mount_point, "mount_point")?;
                ensure!(
                    !is_protected_mount(&mount_point),
                    "refusing to delete protected system mount point: {mount_point}"
                );
                let fstab = FsPath::new("/etc/fstab");
                ensure!(fstab.symlink_metadata()?.is_file(), "invalid /etc/fstab");
                let original = fs::read_to_string(fstab)?;
                let existing = parse_fstab_entries(&original);
                ensure!(
                    crate::auth::sha256_hex(&original) == req.revision,
                    "fstab changed; refresh before deletion"
                );
                let mut rows = existing
                    .iter()
                    .filter(|e| e.device == device && e.mount_point == mount_point);
                let entry = rows.next().context("fstab entry not found")?;
                ensure!(rows.next().is_none(), "ambiguous duplicate entries");
                let updated = edit_fstab_content(&original, Some((&device, &mount_point)), None);
                apply_fstab(&original, &updated, Some(entry), None, req.unmount).await?;
                Ok(json!({ "deleted": true }))
            },
        )
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
        ok_value(res)
    })
    .await
}

// ---------------------------------------------------------------------------
// 2. Swap & Kernel Sysctl / Hostname / Timezone / DNS
// ---------------------------------------------------------------------------

const ALLOWED_SYSCTL_KEYS: &[&str] = &[
    "vm.swappiness",
    "net.core.somaxconn",
    "net.ipv4.tcp_tw_reuse",
    "net.ipv4.ip_forward",
    "fs.file-max",
];

fn parse_zoneinfo_path(path: &str) -> Option<String> {
    let (_, tz) = path.rsplit_once("zoneinfo/")?;
    let trimmed = tz.trim().trim_matches('/');
    if !trimmed.is_empty()
        && trimmed.len() <= 64
        && trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'_' | b'-' | b'+'))
    {
        Some(trimmed.to_string())
    } else {
        None
    }
}

/// Reads the host timezone across modern Linux distros: prefers `/etc/localtime` symlink
/// (standard on Debian 13, OpenCloudOS 9, Alibaba Cloud Linux 3, Rocky/Alma 9) and falls
/// back to legacy `/etc/timezone` (Debian 11/12, Ubuntu).
fn read_host_timezone() -> String {
    if let Ok(link) =
        fs::canonicalize("/etc/localtime").or_else(|_| fs::read_link("/etc/localtime"))
        && let Some(tz) = parse_zoneinfo_path(&link.to_string_lossy())
    {
        return tz;
    }
    fs::read_to_string("/etc/timezone")
        .unwrap_or_default()
        .trim()
        .to_string()
}

async fn checked_host(bin: &str, args: &[&str]) -> Result<()> {
    let (ok, out) = run_host(bin, args).await?;
    ensure!(ok, "{bin} {}: {out}", args[0]);
    Ok(())
}

pub async fn sync_host_time(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    crate::http::handlers::finish_change(async move {
        if !state.full_host_access {
            return Err(ApiError::forbidden("Time sync requires Linux host access"));
        }
        let ip = client_ip(&headers);
        crate::ops::run_audited(
            &state.db,
            "system",
            "system",
            "sync_time",
            "host",
            &user.username,
            &ip,
            sync_network_clock,
        )
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
        ok_value(
            json!({"unix": jiff::Timestamp::now().as_second(), "timezone":read_host_timezone()}),
        )
    })
    .await
}

// Let the host clock service operate on absolute time, independent of the panel timezone.
async fn sync_network_clock() -> Result<()> {
    if matches!(run_host("chronyc", &["tracking"]).await, Ok((true, _))) {
        checked_host("chronyc", &["makestep"]).await?;
        checked_host("chronyc", &["waitsync", "8", "0.5", "0", "1"]).await?;
        return Ok(());
    }
    let (ok, enabled) = run_host("timedatectl", &["show", "--property=NTP", "--value"]).await?;
    ensure!(ok, "timedatectl: {enabled}");
    if enabled.trim() != "yes" {
        checked_host("timedatectl", &["set-ntp", "true"]).await?;
    }
    for _ in 0..10 {
        let (ok, out) = run_host(
            "timedatectl",
            &["show", "--property=NTPSynchronized", "--value"],
        )
        .await?;
        ensure!(ok, "timedatectl: {out}");
        if out.trim() == "yes" {
            return Ok(());
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    bail!("NTP is enabled but synchronization has not been confirmed. Check the host time service.")
}

pub async fn get_host_toolbox(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let snap = state.telemetry.snapshot();
    let mut sysctl_vals = BTreeMap::new();
    let mut dns_servers = Vec::new();
    let mut timezone = String::new();
    if state.full_host_access {
        for key in ALLOWED_SYSCTL_KEYS {
            let proc_path = format!("/proc/sys/{}", key.replace('.', "/"));
            if let Ok(v) = fs::read_to_string(&proc_path) {
                sysctl_vals.insert((*key).to_string(), v.trim().to_string());
            }
        }
        if let Ok(resolv) = fs::read_to_string("/etc/resolv.conf") {
            for line in resolv.lines() {
                if let Some(ns) = line.trim().strip_prefix("nameserver ") {
                    dns_servers.push(ns.trim().to_string());
                }
            }
        }
        timezone = read_host_timezone();
    }
    ok_value(json!({
        "editable": state.full_host_access,
        "hostname": snap.host.hostname,
        "timezone": timezone,
        "dns": dns_servers,
        "swap_total": snap.swap.total,
        "swap_used": snap.swap.used,
        "sysctl": sysctl_vals
    }))
}

#[derive(Deserialize)]
pub struct SaveSysctlRequest {
    #[serde(default)]
    hostname: Option<String>,
    #[serde(default)]
    timezone: Option<String>,
    #[serde(default)]
    sysctl: BTreeMap<String, String>,
}

pub async fn save_host_toolbox(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SaveSysctlRequest>,
) -> ApiResult {
    if !state.full_host_access {
        return Err(ApiError::forbidden(
            "Host tuning requires Linux host access",
        ));
    }
    let ip = client_ip(&headers);
    crate::ops::run_audited(
        &state.db,
        "system",
        "system",
        "save",
        "host_toolbox",
        &user.username,
        &ip,
        || async {
            if let Some(host) = req
                .hostname
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                ensure!(
                    host.len() <= 63
                        && host
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.')),
                    "invalid hostname"
                );
                let (ok, out) = run_host("hostnamectl", &["set-hostname", host]).await?;
                ensure!(ok, "hostnamectl failed: {out}");
            }
            if let Some(tz) = req
                .timezone
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                ensure!(
                    tz.len() <= 64
                        && tz
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric()
                                || matches!(b, b'/' | b'_' | b'-' | b'+')),
                    "invalid timezone"
                );
                let (ok, out) = run_host("timedatectl", &["set-timezone", tz]).await?;
                ensure!(ok, "timedatectl failed: {out}");
            }
            let mut persist_lines = vec!["# Managed by Armilore".to_string()];
            for (k, v) in &req.sysctl {
                ensure!(
                    ALLOWED_SYSCTL_KEYS.contains(&k.as_str()),
                    "disallowed sysctl key: {k}"
                );
                let val = v.trim();
                ensure!(
                    !val.is_empty() && val.len() <= 16 && val.bytes().all(|b| b.is_ascii_digit()),
                    "invalid numeric sysctl value for {k}"
                );
                if k == "net.ipv4.ip_forward" && val != "1" {
                    ensure!(
                        !state.db.with_conn(|c| Ok(c.query_row(
                            "SELECT EXISTS(SELECT 1 FROM firewall_forwards WHERE marker<>'')",
                            [],
                            |r| r.get::<_, bool>(0)
                        )?))?,
                        "remove managed forwarding rules before disabling IPv4 forwarding"
                    );
                }
                let (ok, out) = run_host("sysctl", &["-w", &format!("{k}={val}")]).await?;
                ensure!(ok, "sysctl {k} failed: {out}");
                persist_lines.push(format!("{k} = {val}"));
            }
            if persist_lines.len() > 1 {
                let conf = FsPath::new("/etc/sysctl.d/99-armilore.conf");
                if let Some(parent) = conf.parent() {
                    let _ = fs::create_dir_all(parent);
                }
                crate::ops::write_atomic(conf, (persist_lines.join("\n") + "\n").as_bytes())?;
                if req
                    .sysctl
                    .get("net.ipv4.ip_forward")
                    .is_some_and(|v| v.trim() == "0")
                {
                    let managed = FsPath::new("/etc/sysctl.d/99-armilore_forward.conf");
                    if managed.is_file()
                        && fs::read_to_string(managed)?
                            .starts_with("# Managed by Armilore NAT forwarding")
                    {
                        fs::remove_file(managed)?;
                    }
                }
            }
            Ok(())
        },
    )
    .await
    .map_err(|e| ApiError::bad_request(e.to_string()))?;

    ok_value(json!({ "saved": true }))
}

#[derive(Deserialize)]
pub struct ConfigureSwapRequest {
    size_mb: u32,
}

pub async fn configure_swap(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<ConfigureSwapRequest>,
) -> ApiResult {
    crate::http::handlers::finish_change(async move {
        if !state.full_host_access {
            return Err(ApiError::forbidden(
                "Swap management requires Linux host access",
            ));
        }
        if req.size_mb > 65536 {
            return Err(ApiError::bad_request("swap size must be 0 to 65536 MiB"));
        }
        let ip = client_ip(&headers);
        crate::ops::run_audited(
            &state.db,
            "system",
            "system",
            "save",
            &format!("swap:{}MB", req.size_mb),
            &user.username,
            &ip,
            || async { replace_swap(req.size_mb).await },
        )
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;

        ok_value(json!({ "size_mb": req.size_mb }))
    })
    .await
}

// ---------------------------------------------------------------------------
// 3. Armilore-managed Systemd Process Supervisor (`/etc/systemd/system/armilore-svc-*.service`)
// ---------------------------------------------------------------------------

const SVC_PREFIX: &str = "armilore-svc-";

fn valid_daemon_name(raw: &str) -> Result<String> {
    let s = raw.trim().to_ascii_lowercase();
    ensure!(
        !s.is_empty()
            && s.len() <= 48
            && s.as_bytes()[0].is_ascii_alphanumeric()
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')),
        "daemon name must be 1-48 chars [a-z0-9-_]"
    );
    Ok(s)
}

pub async fn list_daemons(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let mut items: Vec<Value> = Vec::new();
    let dir = if state.full_host_access {
        PathBuf::from("/etc/systemd/system")
    } else {
        state.layout.root.join("panel/conf/daemons")
    };
    if let Ok(rd) = fs::read_dir(&dir) {
        for entry in rd.flatten() {
            let fname = entry.file_name().to_string_lossy().into_owned();
            let Some(rest) = fname
                .strip_prefix(SVC_PREFIX)
                .and_then(|s| s.strip_suffix(".service"))
            else {
                continue;
            };
            if !entry.file_type().is_ok_and(|t| t.is_file()) || valid_daemon_name(rest).is_err() {
                continue;
            }
            let raw =
                fs::read_to_string(entry.path()).map_err(|e| ApiError::internal(e.to_string()))?;
            let extract = |k: &str| {
                raw.lines()
                    .find_map(|l| l.strip_prefix(k))
                    .unwrap_or("")
                    .trim()
                    .to_string()
            };
            let status = if state.full_host_access {
                match run_host("systemctl", &["is-active", &fname]).await {
                    Ok((true, s)) if s.trim() == "active" => "running",
                    _ => "stopped",
                }
            } else {
                "stopped"
            };
            let memory_limit_mb = ["MemoryMax=", "MemoryLimit="].into_iter().find_map(|key| {
                let value = extract(key);
                if let Some(mb) = value.strip_suffix('M') {
                    mb.parse::<u64>().ok()
                } else if let Some(gb) = value.strip_suffix('G') {
                    gb.parse::<u64>().ok()?.checked_mul(1024)
                } else {
                    value
                        .parse::<u64>()
                        .ok()
                        .map(|bytes| bytes.div_ceil(1 << 20))
                }
            });
            items.push(json!({
                "name": rest,
                "unit": fname,
                "revision": crate::auth::sha256_hex(&raw),
                "description": extract("Description="),
                "exec_start": extract("ExecStart="),
                "memory_limit_mb": memory_limit_mb,
                "restart_max": extract("StartLimitBurst=").parse::<u32>().ok(),
                "working_dir": extract("WorkingDirectory="),
                "user": extract("User="),
                "status": status
            }));
        }
    }
    ok_json(items)
}

#[derive(Deserialize)]
pub struct CreateDaemonRequest {
    name: String,
    #[serde(default)]
    description: String,
    exec_start: String,
    working_dir: String,
    #[serde(default = "default_root_user")]
    user: String,
    #[serde(default)]
    memory_limit_mb: Option<u64>,
    #[serde(default)]
    restart_max: Option<u32>,
}

fn default_root_user() -> String {
    "root".into()
}

fn render_daemon_unit(
    desc: &str,
    run_user: &str,
    workdir: &str,
    exec: &str,
    memory_limit_mb: Option<u64>,
    restart_max: Option<u32>,
) -> String {
    let (unit_extra, svc_extra) = daemon_limit_lines(memory_limit_mb, restart_max);
    format!(
        "[Unit]\nDescription={desc}\nAfter=network-online.target\nWants=network-online.target\n{unit_extra}\n[Service]\nType=simple\nUser={run_user}\nWorkingDirectory={workdir}\nExecStart={exec}\nRestart=on-failure\nRestartSec=5\n{svc_extra}\n[Install]\nWantedBy=multi-user.target\n"
    )
}

fn daemon_limit_lines(memory_limit_mb: Option<u64>, restart_max: Option<u32>) -> (String, String) {
    let mut unit_extra = String::new();
    if let Some(max_restarts) = restart_max.filter(|&v| v > 0) {
        let clamped = max_restarts.min(100);
        // systemd requires StartLimit* directives in [Unit] (not [Service]).
        let window_secs = u64::from(clamped) * 15;
        unit_extra.push_str(&format!(
            "StartLimitIntervalSec={window_secs}\nStartLimitBurst={clamped}\n"
        ));
    }
    let mut svc_extra = String::new();
    if let Some(mb) = memory_limit_mb.filter(|&v| v > 0) {
        let clamped = mb.min(1_048_576);
        // Use cgroup v2 standard MemoryMax instead of deprecated MemoryLimit.
        svc_extra.push_str(&format!("MemoryMax={clamped}M\n"));
    }

    (unit_extra, svc_extra)
}

#[derive(Deserialize)]
pub struct DaemonLimitsRequest {
    revision: String,
    memory_limit_mb: Option<u64>,
    restart_max: Option<u32>,
}

fn patch_service_limits(raw: &str, req: &DaemonLimitsRequest) -> Result<String> {
    ensure!(
        req.memory_limit_mb
            .is_none_or(|n| (1..=1048576).contains(&n))
            && req.restart_max.is_none_or(|n| (1..=100).contains(&n)),
        "invalid service limits"
    );
    let (unit, service) = daemon_limit_lines(req.memory_limit_mb, req.restart_max);
    let mut result = String::new();
    let mut section = "";
    let (mut units, mut services) = (0, 0);
    for line in raw.lines() {
        let s = line.trim();
        ensure!(
            !s.ends_with('\\'),
            "cannot safely edit a unit with line continuations"
        );
        if s.starts_with('[') {
            section = s;
            result.push_str(line);
            result.push('\n');
            match s {
                "[Unit]" => {
                    units += 1;
                    result.push_str(&unit);
                }
                "[Service]" => {
                    services += 1;
                    result.push_str(&service);
                }
                _ => {}
            }
            continue;
        }
        if let Some((key, _)) = s.split_once('=') {
            let key = key.trim();
            if (matches!(section, "[Service]" | "[Unit]")
                && matches!(
                    key,
                    "StartLimitIntervalSec" | "StartLimitBurst" | "StartLimitInterval"
                ))
                || (section == "[Service]" && matches!(key, "MemoryMax" | "MemoryLimit"))
            {
                continue;
            }
        }
        result.push_str(line);
        result.push('\n');
    }
    ensure!(units == 1 && services == 1, "unexpected unit layout");
    Ok(result)
}

async fn apply_unit_limits(name: &str, running: bool) -> Result<()> {
    checked_host("systemctl", &["daemon-reload"]).await?;
    if running {
        checked_host("systemctl", &["restart", name]).await?;
        checked_host("systemctl", &["is-active", name]).await?;
    }
    Ok(())
}

pub async fn save_daemon_limits(
    State(state): State<AppState>,
    Path((_entrance, name)): Path<(String, String)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<DaemonLimitsRequest>,
) -> ApiResult {
    crate::http::handlers::finish_change(async move {
        if !state.full_host_access {
            return Err(ApiError::forbidden("Linux host access required"));
        }
        let clean = valid_daemon_name(&name).map_err(|e| ApiError::bad_request(e.to_string()))?;
        let unit = format!("{SVC_PREFIX}{clean}.service");
        let ip = client_ip(&headers);
        crate::ops::run_audited(
            &state.db,
            "system",
            "system",
            "limits",
            &unit,
            &user.username,
            &ip,
            || async {
                let path = FsPath::new("/etc/systemd/system").join(&unit);
                ensure!(path.symlink_metadata()?.is_file(), "invalid unit");
                let raw = fs::read_to_string(&path)?;
                ensure!(
                    crate::auth::sha256_hex(&raw) == req.revision,
                    "unit changed; reopen before saving"
                );
                let updated = patch_service_limits(&raw, &req)?;
                if updated == raw {
                    return Ok(());
                }
                let (ok, status) = run_host(
                    "systemctl",
                    &["show", "-p", "ActiveState", "--value", &unit],
                )
                .await?;
                ensure!(
                    ok && matches!(status.as_str(), "active" | "failed" | "inactive"),
                    "service is changing state: {status}"
                );
                let running = status == "active";
                ensure!(fs::read_to_string(&path)? == raw, "unit changed");
                crate::ops::write_atomic(&path, updated.as_bytes())?;
                if let Err(cause) = apply_unit_limits(&unit, running).await {
                    let rollback: Result<()> = async {
                        ensure!(
                            fs::read_to_string(&path)? == updated,
                            "unit changed externally"
                        );
                        crate::ops::write_atomic(&path, raw.as_bytes())?;
                        apply_unit_limits(&unit, running).await
                    }
                    .await;
                    if let Err(e) = rollback {
                        bail!("{cause}; rollback incomplete: {e}");
                    }
                    return Err(cause);
                }
                Ok(())
            },
        )
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
        ok_value(json!({"saved":true}))
    })
    .await
}

pub async fn create_daemon(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<CreateDaemonRequest>,
) -> ApiResult {
    crate::http::handlers::finish_change(async move {
        let name =
            valid_daemon_name(&req.name).map_err(|e| ApiError::bad_request(e.to_string()))?;
        if req.memory_limit_mb.is_some_and(|m| m > 1_048_576)
            || req.restart_max.is_some_and(|n| n > 100)
        {
            return Err(ApiError::bad_request(
                "Memory limit must be 0–1048576 MiB, start limit 0–100",
            ));
        }
        let exec = req.exec_start.trim();
        let workdir = req.working_dir.trim();
        let run_user = req.user.trim();
        if exec.is_empty()
            || exec.len() > 512
            || exec.chars().any(char::is_control)
            || !workdir.starts_with('/')
            || req.description.chars().count() > 120
            || req.description.chars().any(char::is_control)
            || [exec, workdir, run_user, req.description.trim()]
                .iter()
                .any(|v| v.ends_with('\\'))
            || workdir.len() > 256
            || workdir.chars().any(char::is_control)
            || run_user.is_empty()
            || !run_user
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        {
            return Err(ApiError::bad_request(
                "valid ExecStart, WorkingDirectory, and User required",
            ));
        }
        let desc = if req.description.trim().is_empty() {
            format!("Armilore Managed Service: {name}")
        } else {
            req.description.trim().chars().take(120).collect()
        };
        let unit_name = format!("{SVC_PREFIX}{name}.service");
        let unit_text = render_daemon_unit(
            &desc,
            run_user,
            workdir,
            exec,
            req.memory_limit_mb,
            req.restart_max,
        );
        let unit_dir = if state.full_host_access {
            PathBuf::from("/etc/systemd/system")
        } else {
            state.layout.root.join("panel/conf/daemons")
        };
        crate::ops::run_audited(
            &state.db,
            "system",
            "system",
            "create",
            &unit_name,
            &user.username,
            &client_ip(&headers),
            || async {
                fs::create_dir_all(&unit_dir)?;
                let path = unit_dir.join(&unit_name);
                ensure!(
                    !path.try_exists()? && !path.is_symlink(),
                    "unit already exists"
                );
                crate::ops::write_atomic(&path, unit_text.as_bytes())?;
                if state.full_host_access {
                    let start = async {
                        checked_host("systemctl", &["daemon-reload"]).await?;
                        checked_host("systemctl", &["enable", "--now", &unit_name]).await?;
                        checked_host("systemctl", &["is-active", &unit_name]).await
                    }
                    .await;
                    if let Err(e) = start {
                        let rollback: Result<()> = async {
                            checked_host("systemctl", &["disable", "--now", &unit_name]).await?;
                            fs::remove_file(&path)?;
                            checked_host("systemctl", &["daemon-reload"]).await
                        }
                        .await;
                        if let Err(r) = rollback {
                            bail!("{e}; rollback incomplete: {r}");
                        }
                        return Err(e);
                    }
                }
                Ok(())
            },
        )
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
        ok_value(json!({ "unit": unit_name }))
    })
    .await
}

pub async fn control_daemon(
    State(state): State<AppState>,
    Path((_entrance, name, action)): Path<(String, String, String)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    crate::http::handlers::finish_change(async move {
        let clean = valid_daemon_name(&name).map_err(|e| ApiError::bad_request(e.to_string()))?;
        let act = action.trim().to_ascii_lowercase();
        if !matches!(act.as_str(), "start" | "stop" | "restart" | "delete") {
            return Err(ApiError::bad_request(
                "action must be start, stop, restart, or delete",
            ));
        }
        let unit_name = format!("{SVC_PREFIX}{clean}.service");
        let unit_dir = if state.full_host_access {
            PathBuf::from("/etc/systemd/system")
        } else {
            state.layout.root.join("panel/conf/daemons")
        };
        crate::ops::run_audited(
            &state.db,
            "system",
            "system",
            &act,
            &unit_name,
            &user.username,
            &client_ip(&headers),
            || async {
                let path = unit_dir.join(&unit_name);
                ensure!(path.symlink_metadata()?.is_file(), "invalid unit");
                if act == "delete" {
                    if state.full_host_access {
                        checked_host("systemctl", &["disable", "--now", &unit_name]).await?;
                    }
                    fs::remove_file(&path)?;
                    if state.full_host_access {
                        checked_host("systemctl", &["daemon-reload"]).await?;
                    }
                } else {
                    ensure!(state.full_host_access, "Linux host access required");
                    checked_host("systemctl", &[&act, &unit_name]).await?;
                }
                Ok(())
            },
        )
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
        ok_value(json!({ "unit": unit_name, "action": act }))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sshd_include_and_fstab_swap_helpers_are_idempotent() {
        let base = "Port 22\nPermitRootLogin yes\n";
        let added = ensure_sshd_include_directive(base).unwrap();
        assert!(added.starts_with("Include /etc/ssh/sshd_config.d/*.conf\n"));
        assert!(ensure_sshd_include_directive(&added).is_none());

        let fstab = "UUID=abc / ext4 defaults 0 1\n";
        let with_swap = update_fstab_swap_entry(fstab, true);
        assert!(with_swap.contains("/swapfile none swap sw 0 0"));
        let again = update_fstab_swap_entry(&with_swap, true);
        assert_eq!(again.matches("/swapfile").count(), 1);
        let removed = update_fstab_swap_entry(&again, false);
        assert!(!removed.contains("/swapfile"));

        assert_eq!(
            parse_zoneinfo_path("/usr/share/zoneinfo/Asia/Shanghai").as_deref(),
            Some("Asia/Shanghai")
        );
        assert_eq!(
            parse_zoneinfo_path("../usr/share/zoneinfo/Etc/UTC").as_deref(),
            Some("Etc/UTC")
        );
        assert!(parse_zoneinfo_path("/etc/localtime").is_none());

        let fstab_multi = "# Header\nUUID=root / ext4 defaults 0 1\n/swap1 none swap sw 0 0\n/swap2 none swap sw 0 0\n";
        let parsed = parse_fstab_entries(fstab_multi);
        assert_eq!(parsed.len(), 3);
        assert!(is_protected_mount("/"));
        assert!(!is_protected_mount("/mnt/data"));

        let added_fstab = edit_fstab_content(
            fstab_multi,
            None,
            Some(&FstabRecord {
                device: "UUID=data-1".into(),
                mount_point: "/mnt/data".into(),
                fs_type: "ext4".into(),
                options: "defaults,nofail".into(),
                dump: "0".into(),
                pass: "2".into(),
            }),
        );
        assert!(added_fstab.contains("UUID=data-1\t/mnt/data\text4\tdefaults,nofail\t0\t2"));
        // Removing /swap1 must keep /swap2 untouched
        let removed_one_swap = edit_fstab_content(&added_fstab, Some(("/swap1", "none")), None);
        assert!(!removed_one_swap.contains("/swap1"));
        assert!(removed_one_swap.contains("/swap2 none swap sw 0 0"));

        let unit = render_daemon_unit(
            "Demo",
            "www-data",
            "/srv/app",
            "/srv/app/bin",
            Some(512),
            Some(5),
        );
        let unit_pos = unit.find("[Unit]").unwrap();
        let svc_pos = unit.find("[Service]").unwrap();
        let burst_pos = unit.find("StartLimitBurst=5").unwrap();
        let mem_pos = unit.find("MemoryMax=512M").unwrap();
        assert!(burst_pos > unit_pos && burst_pos < svc_pos);
        assert!(mem_pos > svc_pos);
    }
}
