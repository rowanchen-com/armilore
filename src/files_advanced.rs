//! Advanced file manager capabilities: multi-select batch operations, recursive filename
//! & UTF-8 content grep search, directory size accounting, SSRF-guarded remote URL fetch,
//! recursive chmod/chown, and workspace path favorites.

use crate::files::{self, EditRequest, MAX_UPLOAD_BYTES, parse_octal_mode};
use crate::net_http::{self, HttpRequest};
use crate::state::AppState;
use anyhow::{Context, Result, ensure};
use jiff::Timestamp;
use rusqlite::params;
use serde_json::{Value, json};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

const MAX_SEARCH_WALK: usize = 8_000;
const MAX_GREP_FILE_BYTES: u64 = 1024 * 1024;
const MAX_SIZE_WALK: usize = 30_000;

fn clean_path_str(path: &Path) -> String {
    let raw = path.to_string_lossy();
    raw.strip_prefix(r"\\?\")
        .map(str::to_owned)
        .unwrap_or_else(|| raw.into_owned())
}

/// Multi-select batch `delete`, `move`, or `copy` over workspace-confined paths.
pub fn batch_operate(
    state: &AppState,
    action: &str,
    paths: &[String],
    target_dir: &str,
) -> Result<Value> {
    ensure!(
        !paths.is_empty() && paths.len() <= 200,
        "select 1 to 200 items"
    );
    ensure!(
        matches!(action, "delete" | "copy" | "move"),
        "batch action must be delete, copy, or move"
    );
    let mut processed = 0usize;
    let mut failures: Vec<Value> = Vec::new();
    let dst_dir = if matches!(action, "copy" | "move") {
        let resolved = files::resolve(state, target_dir, false)?;
        ensure!(resolved.is_dir(), "target must be an existing directory");
        Some(resolved)
    } else {
        None
    };

    for raw in paths {
        let outcome: Result<()> = (|| {
            let src = files::resolve(state, raw, false)?;
            let target = if let Some(ref dir) = dst_dir {
                let fname = src.file_name().context("invalid entry name")?;
                clean_path_str(&dir.join(fname))
            } else {
                String::new()
            };
            let req = EditRequest {
                action: action.to_string(),
                path: clean_path_str(&src),
                target,
                content: String::new(),
                revision: String::new(),
                mode: String::new(),
                format: String::new(),
                confirm: true,
            };
            files::edit(state, &req)?;
            Ok(())
        })();
        match outcome {
            Ok(()) => processed += 1,
            Err(err) => failures.push(json!({
                "path": raw,
                "error": err.to_string(),
            })),
        }
    }
    Ok(json!({
        "action": action,
        "total": paths.len(),
        "processed": processed,
        "failed": failures.len(),
        "failures": failures,
    }))
}

/// Bounded recursive filename and optional UTF-8 content search (grep).
pub fn search_workspace(
    state: &AppState,
    dir_raw: &str,
    query: &str,
    search_content: bool,
    show_hidden: bool,
    max_results: usize,
) -> Result<Value> {
    let needle = query.trim().to_lowercase();
    ensure!(
        !needle.is_empty() && needle.len() <= 128,
        "search query must be 1-128 chars"
    );
    let start_dir = files::resolve(state, dir_raw, false)?;
    ensure!(start_dir.is_dir(), "search root must be a directory");
    let recovery = state.layout.recovery_dir.canonicalize().ok();
    let cap = max_results.clamp(1, 200);

    let mut stack = vec![start_dir];
    let mut walked = 0usize;
    let mut hits = Vec::new();
    let mut truncated = false;

    while let Some(dir) = stack.pop() {
        if hits.len() >= cap || walked >= MAX_SEARCH_WALK {
            truncated = true;
            break;
        }
        let Ok(rd) = fs::read_dir(&dir) else { continue };
        for entry in rd.flatten() {
            walked += 1;
            if walked > MAX_SEARCH_WALK || hits.len() >= cap {
                truncated = true;
                break;
            }
            if !show_hidden && entry.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            let path = entry.path();
            if recovery.as_ref().is_some_and(|r| path.starts_with(r)) {
                continue;
            }
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if meta.is_dir() {
                if name.to_lowercase().contains(&needle) {
                    hits.push(json!({
                        "path": clean_path_str(&path),
                        "name": name,
                        "is_dir": true,
                        "match_type": "name",
                        "line": 0,
                        "snippet": ""
                    }));
                }
                stack.push(path);
            } else if meta.is_file() {
                if name.to_lowercase().contains(&needle) {
                    hits.push(json!({
                        "path": clean_path_str(&path),
                        "name": name,
                        "is_dir": false,
                        "match_type": "name",
                        "line": 0,
                        "snippet": ""
                    }));
                    continue;
                }
                if search_content && meta.len() <= MAX_GREP_FILE_BYTES {
                    let mut buf = Vec::new();
                    if fs::File::open(&path)
                        .and_then(|f| f.take(MAX_GREP_FILE_BYTES).read_to_end(&mut buf))
                        .is_ok()
                        && !buf.contains(&0)
                        && let Ok(text) = std::str::from_utf8(&buf)
                    {
                        for (idx, line) in text.lines().enumerate() {
                            if line.to_lowercase().contains(&needle) {
                                hits.push(json!({
                                    "path": clean_path_str(&path),
                                    "name": name,
                                    "is_dir": false,
                                    "match_type": "content",
                                    "line": idx + 1,
                                    "snippet": line.trim().chars().take(200).collect::<String>()
                                }));
                                break;
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(json!({
        "query": query.trim(),
        "count": hits.len(),
        "truncated": truncated,
        "items": hits
    }))
}

/// Computes bounded recursive directory size, file count, and subdirectory count.
pub fn directory_size(state: &AppState, raw: &str) -> Result<Value> {
    let target = files::resolve(state, raw, false)?;
    let recovery = state.layout.recovery_dir.canonicalize().ok();
    let mut stack: Vec<PathBuf> = vec![target.clone()];
    let mut total_bytes = 0u64;
    let mut file_count = 0usize;
    let mut dir_count = 0usize;
    let mut truncated = false;

    while let Some(cur) = stack.pop() {
        if file_count + dir_count >= MAX_SIZE_WALK {
            truncated = true;
            break;
        }
        let Ok(meta) = fs::symlink_metadata(&cur) else {
            truncated = true;
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_file() {
            total_bytes = total_bytes.saturating_add(meta.len());
            file_count += 1;
        } else if meta.is_dir() {
            dir_count += 1;
            if let Ok(rd) = fs::read_dir(&cur) {
                for child in rd {
                    let Ok(child) = child else {
                        truncated = true;
                        continue;
                    };
                    if stack.len() + file_count + dir_count >= MAX_SIZE_WALK {
                        truncated = true;
                        break;
                    }
                    let cp = child.path();
                    if recovery.as_ref().is_some_and(|r| cp.starts_with(r)) {
                        continue;
                    }
                    stack.push(cp);
                }
            } else {
                truncated = true;
            }
        }
    }

    Ok(json!({
        "path": clean_path_str(&target),
        "bytes": total_bytes,
        "files": file_count,
        "dirs": dir_count,
        "truncated": truncated
    }))
}

/// Downloads a remote HTTP/HTTPS URL directly into a workspace directory with SSRF blocking.
pub async fn fetch_remote_url(
    state: &AppState,
    dir_raw: &str,
    url: &str,
    filename: &str,
) -> Result<Value> {
    let trimmed_url = url.trim();
    ensure!(
        trimmed_url.starts_with("https://") || trimmed_url.starts_with("http://"),
        "URL must start with http:// or https://"
    );
    let derived = if filename.trim().is_empty() {
        trimmed_url
            .split('?')
            .next()
            .unwrap_or("")
            .rsplit('/')
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or("download.bin")
    } else {
        filename.trim()
    };
    let mut req = HttpRequest::new("GET", trimmed_url);
    req.timeout_secs = 90;
    req.max_response_bytes = MAX_UPLOAD_BYTES;
    req.block_private_ips = true;
    let staged = files::prepare_upload(state, dir_raw, derived, true)?;
    net_http::download_limited(&req, &staged.tmp).await?;
    let st = state.clone();
    tokio::task::spawn_blocking(move || staged.commit(&st)).await?
}

/// Applies octal chmod and/or Unix `chown` (optionally recursive, never following symlinks).
pub fn apply_ownership(
    state: &AppState,
    raw_path: &str,
    mode: &str,
    owner: &str,
    group: &str,
    recursive: bool,
) -> Result<Value> {
    let target = files::resolve(state, raw_path, false)?;
    let parsed_mode = if mode.trim().is_empty() {
        None
    } else {
        Some(parse_octal_mode(mode)?)
    };
    let clean_owner = owner.trim();
    let clean_group = group.trim();
    for part in [clean_owner, clean_group] {
        if !part.is_empty() {
            ensure!(
                part.len() <= 64
                    && part
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.')),
                "invalid owner or group name: {part}"
            );
        }
    }
    ensure!(
        parsed_mode.is_some() || !clean_owner.is_empty() || !clean_group.is_empty(),
        "specify mode, owner, or group"
    );

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Some(bits) = parsed_mode {
            let mut stack = vec![target.clone()];
            let mut count = 0usize;
            while let Some(p) = stack.pop() {
                count += 1;
                ensure!(count <= MAX_SIZE_WALK, "recursive limit exceeded");
                let meta = fs::symlink_metadata(&p)?;
                if meta.file_type().is_symlink() {
                    continue;
                }
                fs::set_permissions(&p, fs::Permissions::from_mode(bits))?;
                if recursive && meta.is_dir() {
                    for c in fs::read_dir(&p)? {
                        stack.push(c?.path());
                    }
                }
            }
        }
        if !clean_owner.is_empty() || !clean_group.is_empty() {
            let spec = if !clean_owner.is_empty() && !clean_group.is_empty() {
                format!("{clean_owner}:{clean_group}")
            } else if !clean_owner.is_empty() {
                clean_owner.to_string()
            } else {
                format!(":{clean_group}")
            };
            let mut cmd = std::process::Command::new("chown");
            if recursive {
                cmd.arg("-R").arg("-h");
            } else {
                cmd.arg("-h");
            }
            let out = cmd.arg(&spec).arg(&target).output()?;
            ensure!(
                out.status.success(),
                "chown failed: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            );
        }
    }
    #[cfg(not(unix))]
    {
        let _ = (parsed_mode, recursive, &target);
        anyhow::bail!("chmod/chown is supported on Linux hosts only");
    }

    #[allow(unreachable_code)]
    Ok(json!({ "ok": true, "path": clean_path_str(&target) }))
}

pub fn list_favorites(state: &AppState) -> Result<Vec<Value>> {
    state.db.with_conn(|c| {
        let mut stmt =
            c.prepare("SELECT id, label, path, created_at FROM file_favorites ORDER BY id DESC")?;
        let rows = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "label": r.get::<_, String>(1)?,
                "path": r.get::<_, String>(2)?,
                "created_at": r.get::<_, i64>(3)?
            }))
        })?;
        Ok(rows.flatten().collect())
    })
}

pub fn add_favorite(state: &AppState, label: &str, raw_path: &str) -> Result<i64> {
    let resolved = files::resolve(state, raw_path, false)?;
    let path_str = clean_path_str(&resolved);
    let clean_label = if label.trim().is_empty() {
        resolved
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| path_str.clone())
    } else {
        label.trim().chars().take(64).collect()
    };
    let now = Timestamp::now().as_second();
    state.db.with_conn(|c| {
        c.execute(
            "INSERT OR REPLACE INTO file_favorites (label, path, created_at) VALUES (?1, ?2, ?3)",
            params![clean_label, path_str, now],
        )?;
        Ok(c.last_insert_rowid())
    })
}

pub fn delete_favorite(state: &AppState, id: i64) -> Result<()> {
    state
        .db
        .with_conn(|c| Ok(c.execute("DELETE FROM file_favorites WHERE id = ?1", [id])?))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::CatalogService;
    use crate::config::{Layout, PanelConfig};
    use crate::db::Database;
    use crate::telemetry::TelemetryService;
    use std::sync::{Arc, RwLock};

    #[tokio::test]
    async fn search_dir_size_and_batch_delete_work_safely() {
        let root =
            std::env::temp_dir().join(format!("armilore-fsadv-{}", uuid::Uuid::new_v4().simple()));
        let layout = Layout::new(&root);
        layout.ensure_dirs().unwrap();
        let db = Database::open(&layout.db_path()).unwrap();
        let state = AppState {
            layout: layout.clone(),
            config: Arc::new(RwLock::new(PanelConfig::default())),
            db: db.clone(),
            telemetry: TelemetryService::new(db.clone()).expect("telemetry initialization"),
            catalog: CatalogService::new(root.join("apps"), root.clone(), db),
            dev_mode: true,
            tls_active: false,
            full_host_access: false,
        };

        let work = root.join("sites").join("demo");
        fs::create_dir_all(&work).unwrap();
        let f1 = work.join("nginx.conf");
        let f2 = work.join("app.env");
        fs::write(&f1, "server_name armilore.test;\n").unwrap();
        fs::write(&f2, "APP_KEY=needle_secret_value\n").unwrap();

        let hit = search_workspace(
            &state,
            &work.to_string_lossy(),
            "needle_secret",
            true,
            false,
            50,
        )
        .unwrap();
        assert_eq!(hit["count"], 1);
        assert_eq!(hit["items"][0]["match_type"], "content");

        let sz = directory_size(&state, &work.to_string_lossy()).unwrap();
        assert!(sz["bytes"].as_u64().unwrap() > 40);
        assert_eq!(sz["files"], 2);

        let fav_id = add_favorite(&state, "Demo Site", &work.to_string_lossy()).unwrap();
        assert_eq!(list_favorites(&state).unwrap().len(), 1);
        delete_favorite(&state, fav_id).unwrap();
        assert_eq!(list_favorites(&state).unwrap().len(), 0);

        let batch = batch_operate(
            &state,
            "delete",
            &[
                f1.to_string_lossy().into_owned(),
                f2.to_string_lossy().into_owned(),
            ],
            "",
        )
        .unwrap();
        assert_eq!(batch["processed"], 2);
        assert!(!f1.exists() && !f2.exists());

        let _ = fs::remove_dir_all(&root);
    }
}
