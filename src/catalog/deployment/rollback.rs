//! A deployment rollback exchanges the installed recipe and the complete Compose
//! project. A tag or an old .env file alone cannot identify a deployment.
use super::{Configuration, ContainerAdvancedConfig};
use crate::{
    catalog::{InstalledAppConfig, instances::snapshots, probe},
    state::AppState,
};
use anyhow::{Context, Result, ensure};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

#[derive(Serialize)]
pub(crate) struct Plan {
    #[serde(skip)]
    pub runner: std::path::PathBuf,
    pub revision: String,
    version: String,
    pub tag: String,
    pub container: String,
    pub image_id: String,
    needs_migration: bool,
    local: bool,
    downloadable: bool,
    supports_stopped: bool,
    pub(in crate::catalog) backup_record: Option<i64>,
}

struct Archive {
    revision: String,
    tag: String,
    container: String,
    image_id: String,
    downloadable: bool,
}

fn archive(state: &AppState, cfg: &InstalledAppConfig) -> Result<Archive> {
    let dir = snapshots::compose_dir(state, cfg)?.join(".armilore-previous");
    ensure!(
        dir.symlink_metadata()?.is_dir(),
        "invalid rollback directory"
    );
    let mut hash = Sha256::new();
    let mut read = |name: &str, limit: u64, required: bool| -> Result<String> {
        let path = dir.join(name);
        hash.update(name);
        if !required && !path.try_exists()? && !path.is_symlink() {
            hash.update([0]);
            return Ok(String::new());
        }
        let body = snapshots::read_file(&path, limit)?;
        hash.update([1]);
        hash.update((body.len() as u64).to_be_bytes());
        hash.update(&body);
        Ok(String::from_utf8(body)?)
    };
    let image = read("image.id", 128, true)?;
    let image_id = image.trim();
    let valid_digest = |s: &str| {
        s.strip_prefix("sha256:")
            .is_some_and(|v| v.len() == 64 && v.bytes().all(|b| b.is_ascii_hexdigit()))
    };
    ensure!(valid_digest(image_id), "invalid rollback image ID");
    let reference = read("image.digest", 1024, false)?;
    ensure!(
        reference.is_empty()
            || reference
                .trim()
                .split_once('@')
                .is_some_and(|(_, value)| valid_digest(value)),
        "invalid rollback digest"
    );
    ensure!(
        !read("docker-compose.yml", snapshots::MAX_FILE, true)?
            .trim()
            .is_empty(),
        "empty rollback template"
    );
    let env = read(".env", snapshots::MAX_FILE, true)?;
    let mut tags = env
        .lines()
        .filter_map(|line| line.strip_prefix("APP_IMAGE_TAG="));
    let tag = tags.next().context("missing rollback image tag")?;
    ensure!(
        !tag.is_empty() && tags.next().is_none(),
        "ambiguous rollback tag"
    );
    let overrides = read("docker-compose.override.yml", snapshots::MAX_FILE, false)?;
    let container = overrides
        .lines()
        .find_map(|line| line.trim().strip_prefix("container_name:"))
        .map(|name| {
            let name = name.trim();
            name.strip_prefix('"')
                .and_then(|value| value.strip_suffix('"'))
                .unwrap_or(name)
                .to_owned()
        })
        .unwrap_or_else(|| format!("armilore-{}", cfg.instance_name));
    Ok(Archive {
        revision: hex::encode(hash.finalize()),
        tag: tag.to_owned(),
        container,
        image_id: image_id.to_owned(),
        downloadable: !reference.is_empty(),
    })
}

pub(in crate::catalog) fn receipt(state: &AppState, cfg: &InstalledAppConfig) -> Result<String> {
    Ok(archive(state, cfg)?.revision)
}

fn plan(state: &AppState, id: i64) -> Result<Option<Plan>> {
    let cfg = snapshots::config(state, id)?;
    let Some(raw) = state.db.get_setting(&format!("previous_config:{id}"))? else {
        return Ok(None);
    };
    let saved: Configuration = serde_json::from_str(&raw)?;
    let Some(receipt) = saved.archive_revision else {
        return Ok(None);
    };
    let bundle = saved
        .bundle
        .context("missing previous application recipe")?;
    let runner = state
        .catalog
        .verified_dir(&cfg.id, &bundle)
        .context("previous application recipe unavailable")?;
    let previous = archive(state, &cfg)?;
    ensure!(
        previous.revision == receipt,
        "previous deployment files changed"
    );
    let params: BTreeMap<String, String> = serde_json::from_str(&saved.params_json)?;
    let advanced: ContainerAdvancedConfig = serde_json::from_str(&saved.advanced_json)?;
    let name = super::container::name(&cfg.instance_name, &advanced);
    ensure!(
        name == previous.container && params.get("tag") == Some(&previous.tag),
        "previous deployment does not match the saved installation"
    );
    let recovery = crate::catalog::CatalogService::checked_manifest(&cfg.id, &runner)?;
    advanced.runtime_overlay(
        state,
        &recovery.raw.capabilities,
        &cfg.instance_name,
        &params,
    )?;
    ensure!(
        recovery.raw.deployment == cfg.deployment,
        "rollback deployment does not match the instance"
    );
    if crate::catalog::web::is_server(&recovery.raw.capabilities) {
        crate::catalog::web::check_settings(state, Some(id), &params, &advanced)?;
    }
    // A pre-TCP FastCGI bundle restores host networking without knowing
    // about the second pool. Use the verified dual-pool runner for the
    // transition. The receipt still restores the original bundle and image.
    let has_tcp = |m: &crate::catalog::CachedManifest| {
        m.raw
            .actions
            .iter()
            .any(|a| a.id == "install" && a.fields.iter().any(|f| f.key == "fpm_port"))
    };
    let runner =
        if crate::catalog::fastcgi::valid_socket(&cfg.fastcgi_socket) && !has_tcp(&recovery) {
            let current = state.catalog.management_dir(&cfg.id, id)?;
            let active = crate::catalog::CatalogService::checked_manifest(&cfg.id, &current)?;
            if has_tcp(&active) { current } else { runner }
        } else {
            runner
        };
    let scope = &recovery.raw.lifecycle;
    let active_tag = cfg.params.get("tag").unwrap_or(&cfg.version);
    let needs_migration = !scope.permits_upgrade(active_tag, &previous.tag);
    let supports_stopped = recovery
        .raw
        .capabilities
        .iter()
        .any(|cap| cap == "container.upgrade_backup");
    let backup_record = if let Some(record) = saved.backup_record {
        let available = state.db.with_conn(|conn| Ok(conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM backup_records WHERE id=?1 AND scope='app' AND install_id=?2
             AND target_name=?3 AND app_version=?4 AND status='success'
             AND json_extract(CASE WHEN json_valid(app_settings) THEN app_settings END,'$.upgrade.image_id')=?5
             AND json_extract(CASE WHEN json_valid(app_settings) THEN app_settings END,'$.upgrade.tag')=?6)",
            rusqlite::params![record,id,cfg.instance_name,saved.version,previous.image_id,previous.tag], |r| r.get::<_, bool>(0))?))?;
        available.then_some(record)
    } else {
        None
    };
    let active = snapshots::compose_view(state, &cfg)?;
    let revision = hex::encode(Sha256::digest(serde_json::to_vec(&(
        active.revision,
        cfg.web_ui,
        backup_record,
        raw,
    ))?));
    Ok(Some(Plan {
        runner,
        revision,
        version: saved.version,
        tag: previous.tag,
        container: name,
        image_id: previous.image_id,
        needs_migration,
        local: false,
        downloadable: previous.downloadable,
        supports_stopped,
        backup_record,
    }))
}

pub(crate) async fn review(state: &AppState, id: i64) -> Result<Option<Plan>> {
    let copy = state.clone();
    let Some(mut plan) = tokio::task::spawn_blocking(move || plan(&copy, id)).await?? else {
        return Ok(None);
    };
    if !plan.needs_migration {
        plan.local = probe::has_image(&plan.image_id).await;
    }
    Ok(Some(plan))
}

pub(crate) async fn verify(
    state: &AppState,
    id: i64,
    revision: &str,
    keep_stopped: bool,
) -> Result<Plan> {
    let plan = review(state, id)
        .await?
        .context("no verified previous deployment")?;
    ensure!(
        plan.revision == revision,
        "deployment changed, review the rollback target again"
    );
    ensure!(
        !keep_stopped || plan.supports_stopped,
        "this recovery recipe cannot leave the application stopped"
    );
    ensure!(
        !plan.needs_migration,
        "previous deployment requires separate data migration"
    );
    ensure!(
        plan.local || plan.downloadable,
        "previous image unavailable"
    );
    Ok(plan)
}
