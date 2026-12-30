use super::{clean_path_str, resolve};
use crate::state::AppState;
use anyhow::{Result, ensure};
use jiff::Timestamp;
use rusqlite::params;
use serde_json::{Value, json};
use std::path::Path;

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
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })
}

pub fn add_favorite(state: &AppState, label: &str, raw_path: &str) -> Result<i64> {
    let resolved = resolve(state, raw_path, false)?;
    ensure!(resolved.is_dir(), "favorite must be a directory");
    let path_str = clean_path_str(&resolved);
    let clean_label = if label.trim().is_empty() {
        resolved
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| path_str.clone())
    } else {
        let label = label.trim();
        ensure!(
            label.chars().count() <= 64 && !label.chars().any(char::is_control),
            "invalid favorite label"
        );
        label.to_owned()
    };
    let now = Timestamp::now().as_second();
    state.db.with_conn(|c| {
        Ok(c.query_row(
            "INSERT INTO file_favorites (label, path, created_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(path) DO UPDATE SET label=excluded.label RETURNING id",
            params![clean_label, path_str, now],
            |row| row.get(0),
        )?)
    })
}

/// Follow successful moves, including bookmarks nested below a moved directory.
/// A bookmark failure must not cause the caller to retry a completed filesystem move.
pub(super) fn relocated(state: &AppState, source: &Path, target: &Path) {
    let source = clean_path_str(source);
    let target = clean_path_str(target);
    let result = state.db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        let favorites = {
            let mut stmt = tx.prepare("SELECT id, label, path FROM file_favorites")?;
            let rows = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        for (id, mut label, old) in favorites {
            let old = Path::new(&old);
            let Ok(suffix) = old.strip_prefix(&source) else {
                continue;
            };
            let path = if suffix.as_os_str().is_empty() {
                if old.file_name().is_some_and(|name| name == label.as_str())
                    && let Some(name) = Path::new(&target).file_name()
                {
                    label = name.to_string_lossy().into_owned();
                }
                target.clone()
            } else {
                clean_path_str(&Path::new(&target).join(suffix))
            };
            if tx.execute(
                "UPDATE OR IGNORE file_favorites SET path=?1, label=?2 WHERE id=?3",
                params![path, label, id],
            )? == 0
            {
                // A previously pinned destination already covers the same path.
                tx.execute("DELETE FROM file_favorites WHERE id=?1", [id])?;
            }
        }
        tx.commit()?;
        Ok(())
    });
    if let Err(error) = result {
        tracing::warn!("could not update directory favorites: {error:#}");
    }
}

pub fn delete_favorite(state: &AppState, id: i64) -> Result<()> {
    state
        .db
        .with_conn(|c| Ok(c.execute("DELETE FROM file_favorites WHERE id = ?1", [id])?))?;
    Ok(())
}
