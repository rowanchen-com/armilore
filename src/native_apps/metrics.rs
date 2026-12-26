//! Live process metrics collection for deep-managed native software.

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct LoadMetric {
    pub name: String,
    pub value: String,
}

pub(super) fn collect_load(app_id: &str, process_names: &[String]) -> Vec<LoadMetric> {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};
    let mut sys = System::new();
    sys.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing().with_memory(),
    );
    let mut count = 0;
    let mut rss = 0u64;
    for proc in sys.processes().values() {
        let name = proc.name().to_string_lossy();
        let matched = if !process_names.is_empty() {
            process_names.iter().any(|pat| {
                if let Some(prefix) = pat.strip_suffix('*') {
                    name.starts_with(prefix)
                } else {
                    name == pat.as_str()
                }
            })
        } else {
            match app_id {
                "nginx" => name == "nginx",
                "php" => name.starts_with("php-fpm"),
                "mysql" => name == "mysqld",
                "mariadb" => name == "mariadbd",
                "postgresql" => name == "postgres",
                "redis" => name == "redis-server",
                _ => false,
            }
        };
        if matched {
            count += 1;
            rss = rss.saturating_add(proc.memory());
        }
    }
    vec![
        LoadMetric {
            name: "Processes".into(),
            value: count.to_string(),
        },
        LoadMetric {
            name: "Σ RSS".into(),
            value: format!("{:.1} MiB", rss as f64 / 1048576.0),
        },
    ]
}
