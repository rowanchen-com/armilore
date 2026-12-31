//! Resolve references against the local inventory, never a client-provided filesystem path.
use super::{apply, document_root, nginx};
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::AdminUser;
use crate::state::AppState;
use anyhow::{Context, Result, ensure};
use axum::extract::{Path, State};
use serde_json::{Value, json};
use std::{fs, path::PathBuf};

fn parent_site(state: &AppState, id: i64) -> Result<(apply::Site, PathBuf)> {
    let parent = apply::fetch_site(state, id)?.context("parent website not found")?;
    ensure!(
        matches!(parent.site_type.as_str(), "static" | "php")
            && parent.spec["subsite_parent_id"].is_null(),
        "select a top-level static or PHP website"
    );
    let root = document_root(state, &parent.primary_domain, &parent.spec)?;
    ensure!(
        root.is_dir() && root.canonicalize()? == root,
        "parent directory is missing or linked"
    );
    Ok((parent, root))
}

fn child_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.'))
}

pub(super) async fn directories(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    _: AdminUser,
) -> ApiResult {
    let names = tokio::task::spawn_blocking(move || -> Result<Vec<String>> {
        let (_, root) = parent_site(&state, id)?;
        let mut names = Vec::new();
        for entry in fs::read_dir(root)? {
            let entry = entry?;
            if let Ok(name) = entry.file_name().into_string()
                && child_name(&name)
                && entry.file_type()?.is_dir()
            {
                names.push(name);
            }
        }
        names.sort_unstable();
        Ok(names)
    })
    .await
    .map_err(|e| ApiError::bad_request(e.to_string()))?
    .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(json!(names))
}

pub(super) fn resolve_subsite(
    state: &AppState,
    previous: Option<&apply::Site>,
    kind: &mut String,
    spec: &mut Value,
) -> Result<()> {
    if spec["subsite_parent_id"].is_null() {
        ensure!(
            spec["subsite_directory"].is_null(),
            "select a parent website"
        );
        return Ok(());
    }
    let id = spec["subsite_parent_id"]
        .as_i64()
        .context("invalid parent website")?;
    ensure!(
        previous.is_none_or(|old| old.id != id),
        "a website cannot be its own parent"
    );
    ensure!(
        matches!(kind.as_str(), "static" | "php"),
        "invalid subsite type"
    );
    let (parent, root) = parent_site(state, id)?;
    let directory = spec["subsite_directory"]
        .as_str()
        .filter(|name| child_name(name))
        .context("select an existing subdirectory")?;
    let path = root.join(directory);
    ensure!(
        path.is_dir() && !path.is_symlink(),
        "selected subdirectory is missing or linked"
    );
    spec["root"] = json!(path);
    if previous.is_none_or(|old| old.spec["subsite_parent_id"] != spec["subsite_parent_id"]) {
        *kind = parent.site_type;
        if kind.as_str() == "php" {
            spec["php"] = parent.spec["php"].clone();
            // Dedicated pools belong to a single website.
            spec["fastcgi_pool"] = json!("");
        }
    }
    Ok(())
}

pub(super) async fn check_deployment(
    state: &AppState,
    previous: Option<&apply::Site>,
    kind: &str,
    spec: &Value,
) -> Result<()> {
    ensure!(
        kind == "proxy" && spec["project"].is_null(),
        "select one website target"
    );
    let key = spec["deployment_target_key"]
        .as_str()
        .context("invalid application selection")?;
    if previous.is_some_and(|old| {
        old.spec["deployment_target_key"] == key && old.spec["proxy_pass"] == spec["proxy_pass"]
    }) {
        return Ok(());
    }
    let catalog = state.catalog.clone();
    let apps = crate::catalog::read_checkout(move || catalog.list_installed_instances()).await??;
    let app = apps
        .into_iter()
        .find(|app| format!("app:{}:{}", app.install_id, app.port) == key)
        .context("application changed; refresh and select it again")?;
    let port = app.port.parse::<u16>()?;
    let ui = nginx::normalize_upstream(&app.web_ui)
        .ok()
        .and_then(|s| url::Url::parse(&s).ok());
    ensure!(
        port != 0
            && app.service_status == "running"
            && app.group != "database"
            && (ui.is_some() || app.kind == "container")
            && !app.capabilities.iter().any(|c| matches!(
                c.as_str(),
                "web.nginx" | "web.openresty" | "runtime.fastcgi"
            )),
        "select a running web application"
    );
    let scheme = ui
        .as_ref()
        .filter(|url| {
            matches!(url.host_str(), Some("127.0.0.1" | "localhost"))
                && url.port_or_known_default() == Some(port)
        })
        .map_or(if port == 443 { "https" } else { "http" }, |url| {
            url.scheme()
        });
    ensure!(
        spec["proxy_pass"].as_str() == Some(format!("{scheme}://127.0.0.1:{port}").as_str()),
        "application endpoint changed; refresh and select it again"
    );
    Ok(())
}
