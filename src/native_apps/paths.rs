//! Configuration and log file path resolution for deep-managed native software.

use crate::catalog::{WorkbenchSpec, supports_deep_management};
use crate::state::AppState;
use anyhow::{Result, bail, ensure};
use std::fs;
use std::path::{Path, PathBuf};

pub(super) fn expand_template_path(raw: &str, root_str: &str, version: &str) -> PathBuf {
    let trimmed_root = root_str.trim_end_matches('/');
    PathBuf::from(
        raw.replace("${ARMILORE_ROOT}", trimmed_root)
            .replace("${VERSION}", version),
    )
}

fn resolve_declared_path(
    primary_tpl: &str,
    fallbacks: &[String],
    root_str: &str,
    version: &str,
    dev: bool,
) -> PathBuf {
    let primary = expand_template_path(primary_tpl, root_str, version);
    if !dev && !primary.exists() {
        for fb in fallbacks {
            let candidate = expand_template_path(fb, root_str, version);
            if candidate.exists() {
                return candidate;
            }
        }
    }
    primary
}

/// Resolve existing managed or system configuration files from the app's declarative
/// `workbench:` spec in `armilore-appstore`, falling back to built-in paths when offline.
pub(super) fn resolve_paths(
    state: &AppState,
    app_id: &str,
    version: &str,
    spec: Option<&WorkbenchSpec>,
) -> (PathBuf, Option<PathBuf>, PathBuf) {
    let server_dir = state.layout.server_dir.clone();
    let root_str = state.layout.root.to_string_lossy().replace('\\', "/");
    let dev = state.dev_mode || cfg!(windows);
    let eff_ver = version;

    if let Some(wb) = spec
        && !wb.config_path.is_empty()
    {
        let mut conf = resolve_declared_path(
            &wb.config_path,
            &wb.config_fallbacks,
            &root_str,
            eff_ver,
            dev,
        );
        let secondary = if !wb.secondary_config_path.is_empty() {
            Some(resolve_declared_path(
                &wb.secondary_config_path,
                &wb.secondary_config_fallbacks,
                &root_str,
                eff_ver,
                dev,
            ))
        } else {
            None
        };
        let mut log = if !wb.log_path.is_empty() {
            resolve_declared_path(&wb.log_path, &wb.log_fallbacks, &root_str, eff_ver, dev)
        } else {
            server_dir.join(app_id).join("error.log")
        };

        if app_id == "postgresql"
            && !wb.config_path.contains("${ARMILORE_ROOT}")
            && !dev
            && !conf.exists()
            && let Some((pg_conf, pg_log)) = discover_single_pg_cluster()
        {
            conf = pg_conf;
            log = pg_log;
        }
        return (conf, secondary, log);
    }

    match app_id {
        "nginx" => {
            let standalone = server_dir.join("nginx/conf/nginx.conf");
            let system = PathBuf::from("/etc/nginx/nginx.conf");
            let conf = if !dev && !standalone.exists() && system.exists() {
                system
            } else {
                standalone
            };
            let log = if !dev && conf == Path::new("/etc/nginx/nginx.conf") {
                PathBuf::from("/var/log/nginx/error.log")
            } else {
                server_dir.join("nginx/logs/error.log")
            };
            (conf, None, log)
        }
        "php" => {
            let dir = server_dir.join("php").join(eff_ver);
            let ini = dir.join("etc/php.ini");
            let fpm = dir.join("etc/php-fpm.d/www.conf");
            let log = dir.join("logs/php-fpm.log");
            (ini, Some(fpm), log)
        }
        "mysql" | "mariadb" => {
            let standalone = server_dir.join(app_id).join("my.cnf");
            let sys_candidates = [
                PathBuf::from("/etc/mysql/mysql.conf.d/mysqld.cnf"),
                PathBuf::from("/etc/mysql/mariadb.conf.d/50-server.cnf"),
                PathBuf::from("/etc/mysql/my.cnf"),
                PathBuf::from("/etc/my.cnf"),
            ];
            let conf = if !dev {
                sys_candidates
                    .into_iter()
                    .find(|p| p.exists())
                    .unwrap_or(standalone)
            } else {
                standalone
            };
            let log = server_dir.join(app_id).join("slow.log");
            (conf, None, log)
        }
        "postgresql" => {
            let conf = server_dir.join("postgresql/postgresql.conf");
            if !dev
                && !conf.exists()
                && let Some((pg_conf, pg_log)) = discover_single_pg_cluster()
            {
                return (pg_conf, None, pg_log);
            }
            let log = server_dir.join("postgresql/postgresql.log");
            (conf, None, log)
        }
        "redis" => {
            let standalone = server_dir.join("redis/redis.conf");
            let system = PathBuf::from("/etc/redis/redis.conf");
            let conf = if !dev && !standalone.exists() && system.exists() {
                system
            } else {
                standalone
            };
            let log = server_dir.join("redis/redis.log");
            (conf, None, log)
        }
        _ => (
            server_dir.join(app_id).join("app.conf"),
            None,
            server_dir.join(app_id).join("error.log"),
        ),
    }
}

fn discover_single_pg_cluster() -> Option<(PathBuf, PathBuf)> {
    let mut configs = Vec::new();
    if let Ok(versions) = fs::read_dir("/etc/postgresql") {
        for v in versions.flatten() {
            if let Ok(clusters) = fs::read_dir(v.path()) {
                for cluster in clusters.flatten() {
                    let file = cluster.path().join("postgresql.conf");
                    if file.is_file() {
                        let log = format!(
                            "postgresql-{}-{}.log",
                            v.file_name().to_string_lossy(),
                            cluster.file_name().to_string_lossy()
                        );
                        configs.push((file, PathBuf::from("/var/log/postgresql").join(log)));
                    }
                }
            }
        }
    }
    if configs.len() == 1 {
        Some(configs.remove(0))
    } else {
        None
    }
}

pub(super) fn validate_version(app_id: &str, version: &str) -> Result<()> {
    if app_id == "php" {
        ensure!(!version.is_empty(), "select an installed PHP version");
        crate::sites::nginx::php_socket(Path::new("/"), &format!("managed:{version}"))?;
    }
    Ok(())
}

/// Resolve the installation first. The package ID alone cannot distinguish a system
/// PHP from a managed PHP with the same version.
pub(super) fn native_spec(
    state: &AppState,
    app_id: &str,
    version: &str,
    install_id: Option<i64>,
) -> Result<Option<WorkbenchSpec>> {
    validate_version(app_id, version)?;
    let deployment = state.db.with_conn(|c| {
        let mut query = c.prepare(
            "SELECT deployment,adopted FROM app_installs
            WHERE package=?1 AND (?2 IS NULL OR id=?2) AND (?3='' OR version=?3) LIMIT 2",
        )?;
        let mut rows = query.query(rusqlite::params![app_id, install_id, version])?;
        let deployment = if let Some(row) = rows.next()? {
            ensure!(
                !row.get::<_, bool>(1)?,
                "adopted services only support system service controls"
            );
            Some(row.get::<_, String>(0)?)
        } else {
            None
        };
        ensure!(rows.next()?.is_none(), "select an installed instance");
        Ok(deployment)
    })?;
    if install_id.is_some() && deployment.is_none() {
        bail!("installation changed, reopen the workbench");
    }
    let deployment = deployment.as_deref().unwrap_or_default();
    ensure!(
        deployment != "container",
        "use the container configuration editor"
    );
    let mut spec = state
        .catalog
        .workbench_for_deployment(app_id, deployment, install_id)?;
    if deployment == "system" && matches!(app_id, "php" | "nginx") && spec.is_none() {
        let mut wb = WorkbenchSpec::default();
        if app_id == "php" {
            wb.config_path = "/etc/php/${VERSION}/fpm/php.ini".into();
            wb.secondary_config_path = "/etc/php/${VERSION}/fpm/pool.d/www.conf".into();
            wb.log_path = "/var/log/php${VERSION}-fpm.log".into();
        } else {
            wb.config_path = "/etc/nginx/nginx.conf".into();
            wb.log_path = "/var/log/nginx/error.log".into();
        }
        spec = Some(wb);
    }
    Ok(spec)
}

/// Files included in a requested pre-upgrade configuration snapshot.
pub(crate) fn configuration_files(
    state: &AppState,
    id: i64,
    package: &str,
    version: &str,
) -> Result<Vec<PathBuf>> {
    let spec = native_spec(state, package, version, Some(id))?;
    if spec.is_none() && !supports_deep_management(package) {
        return Ok(Vec::new());
    }
    let (primary, secondary, _) = resolve_paths(state, package, version, spec.as_ref());
    Ok(std::iter::once(primary).chain(secondary).collect())
}

pub(super) fn read_tail(path: &Path, max_bytes: usize) -> String {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(mut file) = fs::File::open(path) else {
        return String::new();
    };
    let Ok(meta) = file.metadata() else {
        return String::new();
    };
    if !meta.is_file()
        || file
            .seek(SeekFrom::Start(meta.len().saturating_sub(max_bytes as u64)))
            .is_err()
    {
        return String::new();
    }
    let mut data = Vec::new();
    if file.take(max_bytes as u64).read_to_end(&mut data).is_err() {
        return String::new();
    }
    String::from_utf8_lossy(&data).into_owned()
}

pub(super) fn clean_path(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}
