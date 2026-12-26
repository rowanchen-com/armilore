//! Native software deep management facade: profile loading, transactional config/tune
//! writes with rollback, and error log truncation.

mod metrics;
mod paths;
mod php;
mod tune;

pub use metrics::LoadMetric;
pub(crate) use metrics::usage;
pub(crate) use paths::configuration_files;
pub use php::PhpExtensionItem;
pub(crate) use php::verify_php_modules;

use crate::catalog::{WorkbenchTuneField, supports_deep_management};
use crate::state::AppState;
use anyhow::{Result, bail, ensure};
use serde::Serialize;
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
pub struct NativeAppProfile {
    pub app_id: String,
    pub version: String,
    pub supported: bool,
    pub editable: bool,
    pub config_path: String,
    pub config_content: String,
    pub secondary_config_path: String,
    pub secondary_config_content: String,
    pub tune: BTreeMap<String, String>,
    pub tune_fields: Vec<WorkbenchTuneField>,
    pub load: Vec<LoadMetric>,
    pub error_log_path: String,
    pub error_log: String,
    pub extensions: Vec<PhpExtensionItem>,
    pub installed_versions: Vec<String>,
}

pub(crate) async fn runtime_logs(
    state: &AppState,
    install: i64,
    file: bool,
) -> Result<serde_json::Value> {
    use anyhow::Context;
    use tokio::io::AsyncReadExt;

    let (package, name, deployment, version): (String, String, String, String) =
        state.db.with_conn(|db| {
            Ok(db.query_row(
                "SELECT package,name,deployment,version FROM app_installs WHERE id=?1",
                [install],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )?)
        })?;
    if file {
        let spec = paths::native_spec(state, &package, &version, Some(install))?;
        ensure!(
            spec.is_some() || supports_deep_management(&package),
            "no file log available"
        );
        paths::validate_version(&package, &version)?;
        let (_, _, path) = paths::resolve_paths(state, &package, &version, spec.as_ref());
        let text = paths::read_tail(&path, 256 * 1024)
            .with_context(|| format!("{}: cannot read log", path.display()))?;
        return Ok(serde_json::json!({"source":paths::clean_path(&path),"text":text}));
    }
    if deployment == "container" {
        let project = format!("armilore-{name}");
        let text = crate::docker::app_logs(&project).await?;
        return Ok(serde_json::json!({"text":text,"source":project}));
    }

    let units = state
        .catalog
        .service_units(&package, install, &deployment, &version)?;
    ensure!(
        !units.is_empty() && units.len() <= 32,
        "no service unit for this instance"
    );
    let mut cmd = tokio::process::Command::new("journalctl");
    cmd.args(["--quiet", "--no-pager", "--output=short-iso", "--lines=250"]);
    for unit in &units {
        ensure!(
            unit.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_@.".contains(&b))
                && !unit.is_empty(),
            "invalid service unit"
        );
        let name = unit.strip_suffix(".service").unwrap_or(unit);
        cmd.arg(format!("--unit={name}.service"));
    }
    let bytes = tokio::time::timeout(std::time::Duration::from_secs(8), async {
        let mut child = cmd
            .kill_on_drop(true)
            .stdout(std::process::Stdio::piped())
            .spawn()?;
        let mut bytes = Vec::new();
        const LIMIT: u64 = 512 * 1024;
        child
            .stdout
            .take()
            .context("missing journal output")?
            .take(LIMIT)
            .read_to_end(&mut bytes)
            .await?;
        if bytes.len() == LIMIT as usize {
            bytes.extend_from_slice(b"\n[truncated]");
        } else {
            ensure!(
                child.wait().await?.success(),
                "cannot read the system journal"
            );
        }
        Ok::<_, anyhow::Error>(bytes)
    })
    .await
    .context("journal read timed out")??;
    Ok(serde_json::json!({"source":units.join(", "), "text":String::from_utf8_lossy(&bytes)}))
}

pub async fn load_profile(
    state: &AppState,
    install_id: Option<i64>,
    app_id: &str,
    version: &str,
) -> Result<NativeAppProfile> {
    let spec = paths::native_spec(state, app_id, version, install_id)?;
    if spec.is_none() && !supports_deep_management(app_id) {
        return Ok(NativeAppProfile {
            app_id: app_id.to_string(),
            version: version.to_string(),
            supported: false,
            editable: false,
            config_path: String::new(),
            config_content: String::new(),
            secondary_config_path: String::new(),
            secondary_config_content: String::new(),
            tune: BTreeMap::new(),
            tune_fields: vec![],
            load: vec![],
            error_log_path: String::new(),
            error_log: String::new(),
            extensions: vec![],
            installed_versions: vec![],
        });
    }

    paths::validate_version(app_id, version)?;
    let (primary, secondary, log_path) =
        paths::resolve_paths(state, app_id, version, spec.as_ref());

    let config_content = fs::read_to_string(&primary).unwrap_or_default();
    let secondary_config_content = secondary
        .as_ref()
        .and_then(|p| fs::read_to_string(p).ok())
        .unwrap_or_default();
    let error_log = if state.full_host_access {
        paths::read_tail(&log_path, 32 * 1024).unwrap_or_default()
    } else {
        String::new()
    };

    let tune = tune::extract_tune(
        app_id,
        &config_content,
        &secondary_config_content,
        spec.as_ref(),
    );
    let tune_fields = spec
        .as_ref()
        .map(|wb| wb.tune_fields.clone())
        .unwrap_or_default();
    let process_names = spec
        .as_ref()
        .map(|wb| wb.process_names.clone())
        .unwrap_or_default();
    // Name matching cannot disambiguate installations. Instance views use the live usage endpoint.
    let load = if state.full_host_access && install_id.is_none() {
        let name = app_id.to_string();
        tokio::task::spawn_blocking(move || metrics::collect_load(&name, &process_names)).await?
    } else {
        vec![]
    };
    let (extensions, installed_versions) = if app_id == "php" && state.full_host_access {
        php::collect_php_runtime(&state.layout.root, &primary, version).await?
    } else {
        (Vec::new(), Vec::new())
    };

    Ok(NativeAppProfile {
        app_id: app_id.to_string(),
        version: version.to_string(),
        supported: true,
        editable: state.full_host_access
            && primary.symlink_metadata().is_ok_and(|m| m.is_file())
            && secondary
                .as_ref()
                .is_none_or(|p| p.symlink_metadata().is_ok_and(|m| m.is_file())),
        config_path: paths::clean_path(&primary),
        config_content,
        secondary_config_path: secondary
            .as_ref()
            .map(|p| paths::clean_path(p))
            .unwrap_or_default(),
        secondary_config_content,
        tune,
        tune_fields,
        load,
        error_log_path: paths::clean_path(&log_path),
        error_log,
        extensions,
        installed_versions,
    })
}

pub async fn save_raw_config(
    state: &AppState,
    install_id: Option<i64>,
    app_id: &str,
    version: &str,
    target: &str,
    content: &str,
) -> Result<()> {
    let spec = paths::native_spec(state, app_id, version, install_id)?;
    ensure!(
        spec.is_some() || supports_deep_management(app_id),
        "unsupported native app"
    );
    paths::validate_version(app_id, version)?;
    ensure!(content.len() <= 2 * 1024 * 1024, "config file is too large");
    ensure!(
        state.full_host_access,
        "configuration changes require a Linux host"
    );
    let lock_key = if app_id == "nginx" {
        "website".to_string()
    } else {
        format!("app:{app_id}")
    };
    let _lock = crate::ops::lock_resource(&lock_key).await;
    let (primary, secondary, _) = paths::resolve_paths(state, app_id, version, spec.as_ref());

    let path = if target == "secondary" {
        secondary.ok_or_else(|| anyhow::anyhow!("no secondary configuration file"))?
    } else {
        primary
    };
    ensure!(
        matches!(target, "primary" | "secondary" | ""),
        "invalid configuration target"
    );
    write_with_rollback(state, app_id, version, &[(&path, content)]).await
}

pub async fn save_tune(
    state: &AppState,
    install_id: Option<i64>,
    app_id: &str,
    version: &str,
    values: &BTreeMap<String, String>,
) -> Result<()> {
    let spec = paths::native_spec(state, app_id, version, install_id)?;
    ensure!(
        spec.is_some() || supports_deep_management(app_id),
        "unsupported native app"
    );
    paths::validate_version(app_id, version)?;
    ensure!(
        state.full_host_access,
        "configuration changes require a Linux host"
    );
    let lock_key = if app_id == "nginx" {
        "website".to_string()
    } else {
        format!("app:{app_id}")
    };
    let _lock = crate::ops::lock_resource(&lock_key).await;
    let (primary, secondary, _) = paths::resolve_paths(state, app_id, version, spec.as_ref());

    let primary_text = fs::read_to_string(&primary)?;
    let secondary_text = secondary
        .as_ref()
        .map(fs::read_to_string)
        .transpose()?
        .unwrap_or_default();
    ensure!(
        values.values().all(|s| !s.contains(['\r', '\n', '\0'])),
        "invalid multiline configuration value"
    );

    let (next_primary, next_secondary) = tune::apply_tune_changes(
        app_id,
        &primary_text,
        &secondary_text,
        values,
        spec.as_ref(),
    )?;

    let mut writes = vec![(primary.as_path(), next_primary.as_str())];
    if let Some(ref sec) = secondary {
        writes.push((sec.as_path(), next_secondary.as_str()));
    }
    write_with_rollback(state, app_id, version, &writes).await
}

pub fn clear_error_log(
    state: &AppState,
    install_id: Option<i64>,
    app_id: &str,
    version: &str,
) -> Result<()> {
    let spec = paths::native_spec(state, app_id, version, install_id)?;
    ensure!(
        spec.is_some() || supports_deep_management(app_id),
        "unsupported native app"
    );
    paths::validate_version(app_id, version)?;
    let (_, _, log_path) = paths::resolve_paths(state, app_id, version, spec.as_ref());
    ensure!(
        state.full_host_access && log_path.symlink_metadata()?.is_file(),
        "no regular log file to clear"
    );
    fs::OpenOptions::new()
        .write(true)
        .truncate(true)
        .open(&log_path)?;
    Ok(())
}

async fn write_with_rollback(
    state: &AppState,
    app: &str,
    version: &str,
    writes: &[(&Path, &str)],
) -> Result<()> {
    for &(_, content) in writes {
        ensure!(
            !content.trim().is_empty(),
            "refusing to clear configuration"
        );
    }
    let paths: Vec<&Path> = writes.iter().map(|(p, _)| *p).collect();
    let mut backup = crate::ops::FileBackup::capture_existing(&paths)?;
    let byte_writes: Vec<(&Path, &[u8])> = writes.iter().map(|(p, s)| (*p, s.as_bytes())).collect();
    let result = async {
        backup.apply_writes(&byte_writes)?;
        if app == "nginx" {
            crate::sites::apply::reload_editor_config(&state.layout.root, writes[0].0)
                .await
                .map_err(anyhow::Error::msg)?;
        } else if app == "php" {
            ensure!(!version.is_empty(), "select a PHP version");
            let base = state.layout.root.join("server/php").join(version);
            let mut command = if writes[0].0.starts_with("/etc/php") {
                let deb_bin = format!("/usr/sbin/php-fpm{version}");
                if Path::new(&deb_bin).is_file() {
                    tokio::process::Command::new(deb_bin)
                } else {
                    tokio::process::Command::new("/usr/sbin/php-fpm")
                }
            } else {
                let mut cmd = tokio::process::Command::new(base.join("sbin/php-fpm"));
                cmd.env("PHP_INI_SCAN_DIR", base.join("etc/conf.d"))
                    .arg("-y")
                    .arg(base.join("etc/php-fpm.conf"))
                    .arg("-c")
                    .arg(base.join("etc/php.ini"));
                cmd
            };
            let output = tokio::time::timeout(
                std::time::Duration::from_secs(15),
                command.arg("-t").kill_on_drop(true).output(),
            )
            .await??;
            ensure!(
                output.status.success(),
                "PHP-FPM configuration check failed: {}",
                String::from_utf8_lossy(&output.stderr)
                    .chars()
                    .take(2000)
                    .collect::<String>()
            );
        }
        Ok::<(), anyhow::Error>(())
    }
    .await;
    if let Err(err) = result {
        if let Err(rb_err) = backup.rollback() {
            bail!("{err}; {rb_err}");
        }
        return Err(err);
    }
    Ok(())
}
