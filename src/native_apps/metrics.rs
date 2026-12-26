//! Live process metrics collection for deep-managed native software.

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct LoadMetric {
    pub name: String,
    pub value: String,
}

pub(super) fn collect_load(app_id: &str, process_names: &[String]) -> Vec<LoadMetric> {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};
    let Ok(mut sys) = System::new() else {
        return Vec::new();
    };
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

use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    time::{Duration, Instant},
};

pub(crate) async fn usage(
    state: crate::state::AppState,
    package: String,
    install: i64,
) -> Result<Value> {
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
    let _slot = SLOTS.try_acquire().context("resource sampling busy")?;
    let units = tokio::task::spawn_blocking(move || {
        let (deployment, version): (String, String) = state.db.with_conn(|c| {
            Ok(c.query_row(
                "SELECT deployment,version FROM app_installs WHERE id=?1 AND package=?2",
                rusqlite::params![install, package],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?)
        })?;
        ensure!(deployment != "container", "use Docker stats for containers");
        state
            .catalog
            .service_units(&package, install, &deployment, &version)
    })
    .await??;
    ensure!(
        !units.is_empty()
            && units.len() <= 32
            && units.iter().all(|s| !s.is_empty()
                && s.len() <= 255
                && s.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-_@.".contains(&c))),
        "no monitorable service unit"
    );
    // Resolve aliases such as mysql.service -> mariadb.service. A stopped unit has no cgroup.
    let output = tokio::time::timeout(
        Duration::from_secs(4),
        tokio::process::Command::new("systemctl")
            .args([
                "show",
                "--no-pager",
                "-p",
                "LoadState",
                "-p",
                "ControlGroup",
                "--",
            ])
            .args(&units)
            .kill_on_drop(true)
            .output(),
    )
    .await??;
    let info = String::from_utf8(output.stdout)?;
    ensure!(
        info.lines().any(|l| l == "LoadState=loaded"),
        "service unit unavailable"
    );
    let groups: Vec<_> = info
        .split("\n\n")
        .filter(|block| block.lines().any(|l| l == "LoadState=loaded"))
        .flat_map(str::lines)
        .filter_map(|s| s.strip_prefix("ControlGroup="))
        .filter(|s| s.starts_with('/') && s.len() > 1)
        .map(str::to_owned)
        .collect();
    if groups.is_empty() {
        return Ok(json!({"units":units,"processes":[], "cpu":0,"rss":0,"read":0,"write":0}));
    }
    let first_groups = groups.clone();
    let first = tokio::task::spawn_blocking(move || snapshot(&first_groups)).await??;
    tokio::time::sleep(Duration::from_millis(550)).await;
    let second = tokio::task::spawn_blocking(move || snapshot(&groups)).await??;
    let seconds = second
        .time
        .duration_since(first.time)
        .as_secs_f64()
        .max(0.001);
    let ticks = second.total.saturating_sub(first.total);
    ensure!(ticks > 0, "invalid CPU sample interval");
    let mut rows = Vec::new();
    let (mut cpu, mut rss, mut read, mut write) = (0.0, 0u64, 0u64, 0u64);
    let mut io_complete = true;
    let mut cpu_complete = true;
    for (pid, p) in second.procs {
        let prev = first.procs.get(&pid).filter(|old| old.start == p.start);
        let pcpu = prev.map(|old| {
            p.ticks.saturating_sub(old.ticks) as f64 * 100.0 * second.cpus as f64 / ticks as f64
        });
        let io = p.io.zip(prev.and_then(|o| o.io)).map(|((r, w), (pr, pw))| {
            (
                (r.saturating_sub(pr) as f64 / seconds) as u64,
                (w.saturating_sub(pw) as f64 / seconds) as u64,
            )
        });
        cpu_complete &= pcpu.is_some();
        cpu += pcpu.unwrap_or_default();
        rss = rss.saturating_add(p.rss);
        if let Some((r, w)) = io {
            read = read.saturating_add(r);
            write = write.saturating_add(w);
        } else {
            io_complete = false;
        }
        rows.push(json!({"pid":pid,"name":p.name,"cpu":pcpu,"rss":p.rss,"read":io.map(|i|i.0),"write":io.map(|i|i.1)}));
    }
    Ok(
        json!({"units":units,"processes":rows,"cpu":cpu_complete.then_some(cpu),"rss":rss,"read":io_complete.then_some(read),"write":io_complete.then_some(write)}),
    )
}

struct ProcSample {
    name: String,
    start: u64,
    ticks: u64,
    rss: u64,
    io: Option<(u64, u64)>,
}
struct Sample {
    time: Instant,
    total: u64,
    cpus: usize,
    procs: BTreeMap<u32, ProcSample>,
}

fn snapshot(groups: &[String]) -> Result<Sample> {
    let time = Instant::now();
    let stat = fs::read_to_string("/proc/stat")?;
    let cpus = stat
        .lines()
        .filter(|l| {
            l.strip_prefix("cpu")
                .is_some_and(|v| v.starts_with(|c: char| c.is_ascii_digit()))
        })
        .count()
        .max(1);
    // guest and guest_nice are already included in user and nice.
    let total = stat
        .lines()
        .next()
        .context("missing /proc/stat")?
        .split_whitespace()
        .skip(1)
        .take(8)
        .map(str::parse::<u64>)
        .sum::<std::result::Result<u64, _>>()?;
    let mut procs = BTreeMap::new();
    for entry in fs::read_dir("/proc")?.flatten() {
        let Ok(pid) = entry.file_name().to_string_lossy().parse::<u32>() else {
            continue;
        };
        let path = entry.path();
        let Ok(cgroup) = fs::read_to_string(path.join("cgroup")) else {
            continue;
        };
        if !cgroup
            .lines()
            .filter_map(|s| s.splitn(3, ':').nth(2))
            .any(|cg| {
                groups
                    .iter()
                    .any(|g| std::path::Path::new(cg).starts_with(g))
            })
        {
            continue;
        }
        if let Some(p) = process(&path) {
            procs.insert(pid, p);
        }
    }
    Ok(Sample {
        time,
        total,
        cpus,
        procs,
    })
}

fn process(dir: &std::path::Path) -> Option<ProcSample> {
    let stat = fs::read_to_string(dir.join("stat")).ok()?;
    let (head, tail) = stat.rsplit_once(')')?;
    let fields: Vec<_> = tail.split_whitespace().collect();
    let number = |idx: usize| fields.get(idx)?.parse::<u64>().ok();
    let status = fs::read_to_string(dir.join("status")).ok()?;
    let value = |s: &str, key: &str| {
        s.lines()
            .find_map(|l| l.strip_prefix(key))?
            .split_whitespace()
            .next()?
            .parse::<u64>()
            .ok()
    };
    let io = fs::read_to_string(dir.join("io"))
        .ok()
        .and_then(|s| Some((value(&s, "read_bytes:")?, value(&s, "write_bytes:")?)));
    Some(ProcSample {
        name: head.split_once('(')?.1.into(),
        start: number(19)?,
        ticks: number(11)? + number(12)?,
        rss: value(&status, "VmRSS:").unwrap_or_default() * 1024,
        io,
    })
}
