//! Host native service discovery & lossless adoption: detects pre-existing Nginx, PHP,
//! MySQL, MariaDB, PostgreSQL, Redis, Docker, and Caddy installations on Linux hosts and
//! registers them in `app_installs` (`deployment = 'system'`) without disrupting them.

use crate::distro;
use crate::state::AppState;
use anyhow::{Result, ensure};
use jiff::Timestamp;
use rusqlite::params;
use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;
use std::time::Duration;
use tokio::process::Command;

#[derive(Debug, Clone, Serialize)]
pub struct DiscoveredService {
    pub package: String,
    pub display_name: String,
    pub version: String,
    pub binary_path: String,
    pub config_path: String,
    pub systemd_unit: String,
    pub status: String,
    pub adopted: bool,
    pub install_id: Option<i64>,
}

struct ServiceProbe {
    package: &'static str,
    display_name: &'static str,
    binaries: &'static [&'static str],
    version_arg: &'static str,
    configs: &'static [&'static str],
    unit: String,
}

fn find_first_path(candidates: &[&str]) -> Option<String> {
    candidates
        .iter()
        .find(|p| Path::new(p).exists())
        .map(|p| (*p).to_string())
}

async fn probe_version(bin: &str, arg: &str) -> String {
    let out = tokio::time::timeout(
        Duration::from_secs(3),
        Command::new(bin).arg(arg).kill_on_drop(true).output(),
    )
    .await;
    let Ok(Ok(out)) = out else {
        return String::new();
    };
    let text = format!(
        "{} {}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    // Extract first semantic version-like token e.g. `1.26.2` or `8.3.14`
    for tok in text.split(|c: char| !c.is_ascii_digit() && c != '.') {
        let trimmed = tok.trim_matches('.');
        if trimmed.contains('.') && trimmed.chars().next().is_some_and(|c| c.is_ascii_digit()) {
            return trimmed.chars().take(24).collect();
        }
    }
    String::new()
}

async fn probe_unit_status(unit: &str) -> String {
    if unit.is_empty() {
        return "unknown".into();
    }
    let out = tokio::time::timeout(
        Duration::from_secs(3),
        Command::new("systemctl")
            .args(["is-active", unit])
            .kill_on_drop(true)
            .output(),
    )
    .await;
    match out {
        Ok(Ok(o)) if String::from_utf8_lossy(&o.stdout).trim() == "active" => "running".into(),
        Ok(Ok(o))
            if matches!(
                String::from_utf8_lossy(&o.stdout).trim(),
                "inactive" | "failed"
            ) =>
        {
            "stopped".into()
        }
        _ => "unknown".into(),
    }
}

/// Scans the host for existing native services and compares against `app_installs`.
pub async fn scan_host_services(state: &AppState) -> Vec<DiscoveredService> {
    if !state.full_host_access {
        return Vec::new();
    }
    let profile = distro::detect();
    let existing: HashMap<String, i64> = state
        .db
        .with_conn(|c| {
            let mut stmt = c.prepare(
                "SELECT CASE WHEN package='php' THEN package||':'||version ELSE package END, id FROM app_installs WHERE deployment = 'system'",
            )?;
            let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
            Ok(rows.flatten().collect())
        })
        .unwrap_or_default();

    let probes = vec![
        ServiceProbe {
            package: "nginx",
            display_name: "Nginx",
            binaries: &["/usr/sbin/nginx", "/usr/bin/nginx", "/usr/local/sbin/nginx"],
            version_arg: "-v",
            configs: &["/etc/nginx/nginx.conf"],
            unit: "nginx".into(),
        },
        ServiceProbe {
            package: "mysql",
            display_name: "MySQL",
            binaries: &["/usr/sbin/mysqld", "/usr/bin/mysqld"],
            version_arg: "--version",
            configs: &["/etc/mysql/my.cnf", "/etc/my.cnf"],
            unit: profile.mysql_unit.clone(),
        },
        ServiceProbe {
            package: "mariadb",
            display_name: "MariaDB",
            binaries: &["/usr/sbin/mariadbd", "/usr/bin/mariadbd"],
            version_arg: "--version",
            configs: &["/etc/mysql/mariadb.conf.d/50-server.cnf", "/etc/my.cnf"],
            unit: profile.mariadb_unit.clone(),
        },
        ServiceProbe {
            package: "redis",
            display_name: "Redis",
            binaries: &["/usr/bin/redis-server", "/usr/sbin/redis-server"],
            version_arg: "--version",
            configs: &["/etc/redis/redis.conf", "/etc/redis.conf"],
            unit: profile.redis_unit.clone(),
        },
        ServiceProbe {
            package: "docker",
            display_name: "Docker Engine",
            binaries: &["/usr/bin/dockerd", "/usr/sbin/dockerd"],
            version_arg: "--version",
            configs: &["/etc/docker/daemon.json"],
            unit: "docker".into(),
        },
        ServiceProbe {
            package: "caddy",
            display_name: "Caddy",
            binaries: &["/usr/bin/caddy", "/usr/local/bin/caddy"],
            version_arg: "version",
            configs: &["/etc/caddy/Caddyfile"],
            unit: "caddy".into(),
        },
    ];

    let mut discovered = Vec::new();
    // A PostgreSQL client binary alone does not establish a local server.
    let mut pg_bins = Vec::new();
    for base in ["/usr/lib/postgresql", "/usr"] {
        if let Ok(dirs) = std::fs::read_dir(base) {
            for item in dirs.flatten() {
                let label = item.file_name().to_string_lossy().to_string();
                let version = if base == "/usr" {
                    label.strip_prefix("pgsql-").unwrap_or("")
                } else {
                    &label
                };
                if let Ok(major) = version.parse::<u16>() {
                    let path = item.path().join("bin/postgres");
                    if path.is_file() {
                        pg_bins.push((major, path));
                    }
                }
            }
        }
    }
    pg_bins.sort_by_key(|(major, _)| *major);
    if pg_bins.len() <= 1 {
        let path = pg_bins
            .pop()
            .map(|(_, p)| p)
            .unwrap_or_else(|| std::path::PathBuf::from("/usr/bin/postgres"));
        if path.is_file() {
            let unit = profile.postgresql_unit.clone();
            let binary = path.to_string_lossy().to_string();
            let existing_id = existing.get("postgresql").copied();
            discovered.push(DiscoveredService {
                package: "postgresql".into(),
                display_name: "PostgreSQL".into(),
                version: probe_version(&binary, "--version").await,
                binary_path: binary,
                config_path: find_first_path(&[
                    "/etc/postgresql",
                    "/var/lib/pgsql/data/postgresql.conf",
                ])
                .unwrap_or_default(),
                systemd_unit: unit.clone(),
                status: probe_unit_status(&unit).await,
                adopted: existing_id.is_some(),
                install_id: existing_id,
            });
        }
    }
    // Additional native services may declare a system unit and configuration
    // path in their workbench. Never execute a package script during discovery.
    if let Ok(packages) = state.catalog.list_packages() {
        for pkg in packages {
            if matches!(pkg.id.as_str(), "php" | "postgresql")
                || probes.iter().any(|p| p.package == pkg.id)
            {
                continue;
            }
            let Ok(Some(wb)) = state
                .catalog
                .workbench_for_deployment(&pkg.id, "system", None)
            else {
                continue;
            };
            let [unit] = wb.service_units.as_slice() else {
                continue;
            };
            if !valid_unit(unit) {
                continue;
            }
            let Ok(Ok(output)) = tokio::time::timeout(
                Duration::from_secs(3),
                Command::new("systemctl")
                    .args(["show", "--property=LoadState", "--value", "--", unit])
                    .kill_on_drop(true)
                    .output(),
            )
            .await
            else {
                continue;
            };
            if !output.status.success()
                || String::from_utf8_lossy(&output.stdout).trim() != "loaded"
            {
                continue;
            }
            let existing_id = existing.get(&pkg.id).copied();
            let cfg = Path::new(&wb.config_path);
            let config_path = if cfg.is_absolute() && cfg.is_file() {
                wb.config_path.clone()
            } else {
                String::new()
            };
            discovered.push(DiscoveredService {
                package: pkg.id,
                display_name: pkg.name,
                version: String::new(),
                binary_path: String::new(),
                config_path,
                systemd_unit: unit.to_owned(),
                status: probe_unit_status(unit).await,
                adopted: existing_id.is_some(),
                install_id: existing_id,
            });
        }
    }
    // Only FPM binaries count. A CLI version does not identify the service or socket.
    let mut fpms = std::collections::BTreeMap::new();
    if let Ok(entries) = std::fs::read_dir("/usr/sbin") {
        for entry in entries.flatten() {
            let file = entry.file_name();
            let Some(suffix) = file.to_str().and_then(|v| v.strip_prefix("php-fpm")) else {
                continue;
            };
            if !entry.path().is_file()
                || (!suffix.is_empty()
                    && crate::sites::nginx::php_socket(Path::new("/"), &format!("system:{suffix}"))
                        .is_err())
            {
                continue;
            }
            let bin = entry.path().display().to_string();
            let version = if suffix.is_empty() {
                probe_version(&bin, "-v")
                    .await
                    .split('.')
                    .take(2)
                    .collect::<Vec<_>>()
                    .join(".")
            } else {
                suffix.to_owned()
            };
            if crate::sites::nginx::php_socket(Path::new("/"), &format!("system:{version}"))
                .is_err()
            {
                continue;
            }
            if suffix.is_empty() && fpms.contains_key(&version) {
                continue;
            }
            fpms.insert(version, bin);
        }
    }
    for (version, bin) in fpms {
        let unit = profile.php_fpm_unit_pattern.replace("{version}", &version);
        let cfg = format!("/etc/php/{version}/fpm/php.ini");
        let install_id = existing.get(&format!("php:{version}")).copied();
        discovered.push(DiscoveredService {
            package: "php".into(),
            display_name: "PHP-FPM".into(),
            version,
            binary_path: bin,
            config_path: find_first_path(&[&cfg, "/etc/php.ini"]).unwrap_or_default(),
            status: probe_unit_status(&unit).await,
            systemd_unit: unit,
            adopted: install_id.is_some(),
            install_id,
        });
    }
    for p in probes {
        let Some(bin) = find_first_path(p.binaries) else {
            continue;
        };
        let cfg = find_first_path(p.configs).unwrap_or_default();
        let version = probe_version(&bin, p.version_arg).await;
        let status = if state.full_host_access {
            probe_unit_status(&p.unit).await
        } else {
            "unknown".into()
        };
        let install_id = existing.get(p.package).copied();
        discovered.push(DiscoveredService {
            package: p.package.into(),
            display_name: p.display_name.into(),
            version,
            binary_path: bin,
            config_path: cfg,
            systemd_unit: p.unit,
            status,
            adopted: install_id.is_some(),
            install_id,
        });
    }
    discovered
}

pub fn valid_unit(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 200
        && !value.starts_with('-')
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-@".contains(&b))
}

pub async fn verify_service_unit(unit: &str) -> Result<String> {
    ensure!(valid_unit(unit), "invalid system service unit");
    let out = tokio::time::timeout(
        Duration::from_secs(4),
        Command::new("systemctl")
            .args(["show", "--property=Id,LoadState", "--", unit])
            .kill_on_drop(true)
            .output(),
    )
    .await??;
    let text = String::from_utf8_lossy(&out.stdout);
    ensure!(
        out.status.success() && text.lines().any(|s| s == "LoadState=loaded"),
        "systemd service is missing or not loaded"
    );
    let name = text
        .lines()
        .find_map(|s| s.strip_prefix("Id="))
        .unwrap_or("");
    ensure!(
        valid_unit(name) && name.ends_with(".service"),
        "cannot verify systemd service identity"
    );
    Ok(name.to_owned())
}

pub fn adopt_host_service(
    state: &AppState,
    service: &DiscoveredService,
    name: &str,
    bundle: Option<&str>,
) -> Result<i64> {
    let pkg = service.package.clone();
    let version = service.version.as_str();
    let status = service.status.as_str();
    ensure!(
        !service.adopted && valid_unit(&service.systemd_unit),
        "invalid or already adopted system service"
    );
    let instance_name = if name.trim().is_empty() {
        if pkg == "php" {
            format!("php-system-{version}")
        } else {
            format!("{pkg}-system")
        }
    } else {
        name.trim().to_string()
    };
    ensure!(
        instance_name.len() <= 64
            && instance_name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.')),
        "invalid instance name"
    );
    let clean_ver: String = version
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
        .take(32)
        .collect();
    ensure!(
        state.full_host_access && !matches!(instance_name.as_str(), "." | ".."),
        "invalid host adoption"
    );
    if pkg == "php" {
        crate::sites::nginx::php_socket(Path::new("/"), &format!("system:{clean_ver}"))?;
    }
    let norm_status = match status.trim() {
        "running" | "stopped" => status.trim(),
        _ => "unknown",
    };
    let now = Timestamp::now().as_second();

    let id = state.db.with_conn(|conn| {
        let c=conn.unchecked_transaction()?;
        let running:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM tasks WHERE package=?1 AND status='running')",[&pkg],|row|row.get(0))?;
        ensure!(!running,"service has an active operation");
        let duplicate:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM app_installs WHERE adopted=1 AND service_unit=?1)",
            [&service.systemd_unit],|row|row.get(0))?;
        ensure!(!duplicate,"this systemd unit is already managed");
        let already: bool = c.query_row(
            "SELECT EXISTS(SELECT 1 FROM app_installs WHERE package = ?1 AND deployment = 'system' AND (?1<>'php' OR version=?2 OR version=''))",
            params![pkg,clean_ver],
            |r| r.get(0),
        )?;
        ensure!(!already, "system service '{pkg}' is already adopted");
        c.execute(
            "INSERT INTO app_installs (package, name, deployment, version, params_json, advanced_json, compose_yaml, web_ui, service_status, home, sort_order, installed_at, updated_at,last_probed_at,adopted,service_unit,binary_path,config_path,app_name)
             VALUES (?1, ?2, 'system', ?3, '{}', '{}', '', '', ?4, 0, 999, ?5, ?5, ?5,1,?6,?7,?8,?9)",
            params![pkg, instance_name, clean_ver, norm_status, now,service.systemd_unit,service.binary_path,service.config_path,service.display_name],
        )?;
        let id=c.last_insert_rowid();
        if let Some(hash)=bundle{
            c.execute("INSERT INTO settings(key,value,updated_at) VALUES('instance_bundle:'||?1,?2,?3)",params![id,hash,now])?;
        }
        c.commit()?;
        Ok(id)
    })?;
    state.catalog.invalidate_cache();
    Ok(id)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn run_control(
    state: AppState,
    task: i64,
    id: i64,
    package: String,
    name: String,
    unit: String,
    binary: String,
    action: String,
    actor: String,
    ip: String,
    operator: Option<i64>,
) {
    tokio::spawn(async move {
        let _guard = crate::ops::lock_resource(&format!("app:{package}")).await;
        let _docker = if package == "docker" {
            Some(crate::ops::lock_resource("docker").await)
        } else {
            None
        };
        let _site = if matches!(package.as_str(), "php" | "nginx") {
            Some(crate::sites::apply::lock().await)
        } else {
            None
        };
        let result=async{
            let matches=state.db.with_conn(|c|Ok(c.query_row(
                "SELECT EXISTS(SELECT 1 FROM app_installs i WHERE i.id=?1 AND i.package=?2 AND i.name=?3
                    AND i.adopted=1 AND i.service_unit=?4 AND i.deployment='system'
                    AND (?5 IS NULL OR EXISTS(SELECT 1 FROM app_grants g JOIN users u ON g.member_id=u.id
                      WHERE g.install_id=i.id AND u.id=?5 AND u.enabled=1 AND u.role='operator')))",
                params![id,package,name,unit,operator],|r|r.get::<_,bool>(0))?))?;
            ensure!(matches && (binary.is_empty()||Path::new(&binary).is_file()),"adopted service changed or permission revoked");
            ensure!(valid_unit(&unit)&&matches!(action.as_str(),"start"|"stop"|"restart"|"reload"),"unsupported service action");
            ensure!(verify_service_unit(&unit).await?==unit,"service identity changed; detach and scan again");
            let out=tokio::time::timeout(Duration::from_secs(90),Command::new("systemctl")
                .args([action.as_str(),"--",unit.as_str()]).kill_on_drop(true).output()).await??;
            ensure!(out.status.success(),"systemctl failed: {}",String::from_utf8_lossy(&out.stderr).chars().take(800).collect::<String>());
            Ok::<_,anyhow::Error>(())
        }.await;
        let observed = probe_unit_status(&unit).await;
        let expected = if action == "stop" {
            "stopped"
        } else {
            "running"
        };
        let (status, msg) = match result {
            Ok(()) if observed == expected => ("success", format!("{unit}: {observed}")),
            Ok(()) => (
                "failed",
                format!("{unit}: expected {expected}, observed {observed}"),
            ),
            Err(e) => ("failed", e.to_string()),
        };
        let now = Timestamp::now().as_second();
        if let Err(e)=state.db.with_conn(|c|{
            let tx=c.unchecked_transaction()?;
            tx.execute("UPDATE app_installs SET service_status=?1,last_probed_at=?2 WHERE id=?3 AND adopted=1 AND service_unit=?4",params![observed,now,id,unit])?;
            tx.execute("UPDATE tasks SET status=?1,output=?2,finished_at=?3 WHERE id=?4 AND status='running'",params![status,msg,now,task])?;
            tx.commit()?;Ok(())
        }){tracing::error!("adopted service task {task}: {e}");}
        state
            .db
            .log_operation("app", &action, &name, &actor, &ip, status);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovered_service_serializes_exact_frontend_contract() {
        let svc = DiscoveredService {
            package: "nginx".into(),
            display_name: "Nginx".into(),
            version: "1.26.2".into(),
            binary_path: "/usr/sbin/nginx".into(),
            config_path: "/etc/nginx/nginx.conf".into(),
            systemd_unit: "nginx".into(),
            status: "running".into(),
            adopted: false,
            install_id: None,
        };
        let v = serde_json::to_value(&svc).unwrap();
        assert_eq!(v["package"], "nginx");
        assert_eq!(v["systemd_unit"], "nginx");
        assert_eq!(v["status"], "running");
        assert_eq!(v["adopted"], false);
    }
}
