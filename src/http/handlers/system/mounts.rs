use crate::host::mounts::{
    FstabRecord, LiveMounts, MountState, apply_fstab, edit_fstab_content, is_protected_mount,
    mount_identity, normalize_mount_point, parse_fstab_entries, set_active, validate_fstab_token,
};
use crate::host::swap::replace_swap;
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use anyhow::Context;
use anyhow::ensure;
use axum::Json;
use axum::extract::State;
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::json;
use std::path::Path as FsPath;

fn protected(state: &AppState, mount_point: &str) -> bool {
    is_protected_mount(mount_point) || state.layout.root.starts_with(mount_point)
}

fn current_fstab(revision: &str) -> anyhow::Result<String> {
    let fstab = FsPath::new("/etc/fstab");
    ensure!(fstab.symlink_metadata()?.is_file(), "invalid /etc/fstab");
    let original = crate::ops::reader::text(fstab)?;
    ensure!(
        crate::auth::sha256_hex(&original) == revision,
        "fstab has changed; refresh before continuing"
    );
    Ok(original)
}

pub async fn list_fstab(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let raw =
        crate::ops::reader::text("/etc/fstab").map_err(|e| ApiError::internal(e.to_string()))?;
    let revision = crate::auth::sha256_hex(&raw);
    let mounts = LiveMounts::read()?;
    let entries = parse_fstab_entries(&raw)
        .into_iter()
        .map(|rec| {
            let status = mounts.state(&rec);
            json!({
                "device": rec.device,
                "mount_point": rec.mount_point,
                "fs_type": rec.fs_type,
                "options": rec.options,
                "dump": rec.dump,
                "pass": rec.pass,
                "mounted": status == MountState::Active,
                "conflict": status == MountState::Conflict,
                "protected": protected(&state, &rec.mount_point),
            })
        })
        .collect::<Vec<_>>();
    ok_value(json!({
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

pub async fn save_fstab(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SaveFstabRequest>,
) -> ApiResult {
    crate::http::handlers::finish_change(async move {
        let ip = client_ip(&headers);
        let target_label = req.mount_point.trim().to_string();
        let res = crate::ops::run_audited(
            &state.db,
            "system",
            crate::ops::Audit {
                scope: "system",
                action: "save_fstab",
                target: &target_label,
                actor: &user.username,
                ip: &ip,
            },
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
                        !protected(&state, old_mp),
                        "refusing to modify protected system mount point: {old_mp}"
                    );
                }
                ensure!(
                    !protected(&state, &mount_point),
                    "refusing to modify protected system mount point: {mount_point}"
                );

                let original = current_fstab(&req.revision)?;
                let existing = parse_fstab_entries(&original);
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
struct FstabTarget {
    revision: String,
    device: String,
    mount_point: String,
}

#[derive(Deserialize)]
pub struct DeleteFstabRequest {
    #[serde(flatten)]
    target: FstabTarget,
    #[serde(default)]
    unmount: bool,
}

#[derive(Deserialize)]
pub struct SetMountRequest {
    #[serde(flatten)]
    target: FstabTarget,
    active: bool,
}

enum Change {
    SetActive(bool),
    Delete { unmount: bool },
}

pub async fn delete_fstab(
    State(state): State<AppState>,
    user: AdminUser,
    headers: HeaderMap,
    Json(req): Json<DeleteFstabRequest>,
) -> ApiResult {
    change_entry(
        state,
        user,
        headers,
        req.target,
        Change::Delete {
            unmount: req.unmount,
        },
    )
    .await
}

pub async fn set_mount(
    State(state): State<AppState>,
    user: AdminUser,
    headers: HeaderMap,
    Json(req): Json<SetMountRequest>,
) -> ApiResult {
    change_entry(
        state,
        user,
        headers,
        req.target,
        Change::SetActive(req.active),
    )
    .await
}

async fn change_entry(
    state: AppState,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    req: FstabTarget,
    change: Change,
) -> ApiResult {
    crate::http::handlers::finish_change(async move {
        let ip = client_ip(&headers);
        let label = format!("{} -> {}", req.device.trim(), req.mount_point.trim());
        let res = crate::ops::run_audited(
            &state.db,
            "system",
            crate::ops::Audit {
                scope: "system",
                action: match change {
                    Change::SetActive(true) => "mount",
                    Change::SetActive(false) => "unmount",
                    Change::Delete { .. } => "delete_fstab",
                },
                target: &label,
                actor: &user.username,
                ip: &ip,
            },
            || async {
                let device = validate_fstab_token(&req.device, "device")?;
                let mount_point = validate_fstab_token(&req.mount_point, "mount_point")?;
                ensure!(
                    !protected(&state, &mount_point),
                    "refusing to change protected system mount point: {mount_point}"
                );
                let original = current_fstab(&req.revision)?;
                let existing = parse_fstab_entries(&original);
                let mut rows = existing
                    .iter()
                    .filter(|e| e.device == device && e.mount_point == mount_point);
                let entry = rows.next().context("fstab entry not found")?;
                ensure!(rows.next().is_none(), "ambiguous duplicate entries");
                match change {
                    Change::SetActive(active) => {
                        if entry.fs_type != "swap" {
                            ensure!(
                                existing
                                    .iter()
                                    .filter(|e| FsPath::new(&e.mount_point)
                                        == FsPath::new(&mount_point))
                                    .count()
                                    == 1,
                                "multiple fstab entries for {mount_point}"
                            );
                        }
                        set_active(entry, active).await?;
                        Ok(json!({ "active": active }))
                    }
                    Change::Delete { unmount } => {
                        let updated =
                            edit_fstab_content(&original, Some((&device, &mount_point)), None);
                        apply_fstab(&original, &updated, Some(entry), None, unmount).await?;
                        Ok(json!({ "deleted": true }))
                    }
                }
            },
        )
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
        ok_value(res)
    })
    .await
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
        if req.size_mb > 65536 {
            return Err(ApiError::bad_request("swap size must be 0 to 65536 MiB"));
        }
        let ip = client_ip(&headers);
        crate::ops::run_audited(
            &state.db,
            "system",
            crate::ops::Audit {
                scope: "system",
                action: "save",
                target: &format!("swap:{}MB", req.size_mb),
                actor: &user.username,
                ip: &ip,
            },
            || async { replace_swap(req.size_mb).await },
        )
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;

        ok_value(json!({ "size_mb": req.size_mb }))
    })
    .await
}
