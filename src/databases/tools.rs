//! Find client tools from installed database packages, without changing the service PATH.
use super::Connection;
use crate::state::AppState;
use std::path::{Path, PathBuf};

fn trusted(path: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    path.ancestors().all(|part| {
        part.symlink_metadata().is_ok_and(|m| {
            m.uid() == 0
                && m.mode() & 0o022 == 0
                && if part == path {
                    m.is_file() && m.mode() & 0o111 != 0
                } else {
                    m.is_dir()
                }
        })
    })
}

fn resolve(dir: &Path, tool: &str) -> Option<PathBuf> {
    // A distribution may link a compatibility name to a sibling executable.
    let path = dir.join(tool).canonicalize().ok()?;
    (path.parent() == Some(dir) && trusted(&path)).then_some(path)
}

pub(super) fn command(dir: Option<&Path>, tool: &str) -> std::process::Command {
    let bin = dir
        .and_then(|d| resolve(d, tool))
        .unwrap_or_else(|| PathBuf::from(tool));
    std::process::Command::new(bin)
}

pub(super) fn client_dir(state: &AppState, connection: &Connection) -> Option<PathBuf> {
    let (client, capability) = match connection.engine.as_str() {
        "mysql" => ("mysql", "database.sql"),
        "postgres" => ("psql", "database.sql"),
        _ => return None,
    };
    let local = super::bindings::loopback(&connection.host);
    if !local
        && std::env::var_os("PATH")
            .is_some_and(|paths| std::env::split_paths(&paths).any(|d| d.join(client).is_file()))
    {
        return None;
    }

    // Never hold the SQLite mutex while resolving a retained package.
    let installs = state
        .db
        .with_conn(|c| {
            let mut query = c.prepare(
                "SELECT id, package, CASE WHEN json_valid(params_json)
                    THEN CAST(json_extract(params_json,'$.port') AS INTEGER) END
             FROM app_installs
             WHERE deployment='standalone' ORDER BY id",
            )?;
            let rows = query.query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<i64>>(2)?,
                ))
            })?;
            Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
        })
        .ok()?;

    let mut found = Vec::new();
    for (id, package, port) in installs {
        if !crate::catalog::valid_app_id(&package) {
            continue;
        }
        let root = state.layout.server_dir.join(&package);
        let Some(dir) = [root.join("bin"), root.join("runtime/bin")]
            .into_iter()
            .find(|d| resolve(d, client).is_some())
        else {
            continue;
        };
        if !state
            .catalog
            .installed_package(&package, "standalone", id)
            .is_ok_and(|pkg| pkg.capabilities.iter().any(|v| v == capability))
        {
            continue;
        }
        found.push((dir, port));
    }
    if found.len() > 1 && local {
        found.retain(|(_, port)| *port == Some(connection.port));
    }
    (found.len() == 1).then(|| found.remove(0).0)
}
