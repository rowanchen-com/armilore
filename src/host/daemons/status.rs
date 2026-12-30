//! A single systemd snapshot for the process list, readiness checks and alert rules.
use crate::host::run_host_timeout;
use std::collections::BTreeMap;

#[derive(Default)]
pub(crate) struct Status {
    pub state: &'static str,
    pub error: Option<String>,
    pub pid: Option<u32>,
    pub group: String,
    pub current: bool,
    pub memory_mb: Option<u64>,
    pub restarts: Option<u64>,
    pub enabled: Option<bool>,
}

impl Status {
    pub fn running(&self) -> Option<bool> {
        match self.state {
            "running" => Some(true),
            "failed" | "stopped" => Some(false),
            _ => None,
        }
    }
}

pub(crate) async fn inspect(units: &[String]) -> BTreeMap<String, Status> {
    let mut stats = BTreeMap::new();
    for chunk in units.chunks(64) {
        let mut args = vec![
            "show",
            "--no-pager",
            "--all",
            "--property=Id,LoadState,ActiveState,MainPID,MemoryCurrent,NRestarts,UnitFileState,ControlGroup,FragmentPath,NeedDaemonReload",
            "--",
        ];
        args.extend(chunk.iter().map(String::as_str));
        let output = match run_host_timeout("systemctl", &args, 5).await {
            Ok((true, output)) => output,
            result => {
                let message = match result {
                    Ok((_, reason)) => reason,
                    Err(err) => err.to_string(),
                };
                for unit in chunk {
                    stats.insert(
                        unit.clone(),
                        Status {
                            state: "unknown",
                            error: Some(message.clone()),
                            ..Status::default()
                        },
                    );
                }
                continue;
            }
        };
        for block in output.split("\n\n") {
            let fields: BTreeMap<_, _> = block.lines().filter_map(|s| s.split_once('=')).collect();
            let field = |key: &str| fields.get(key).copied().unwrap_or_default();
            let id = field("Id");
            if id.is_empty() || !chunk.iter().any(|unit| unit == id) {
                continue;
            }
            let state = match (field("LoadState"), field("ActiveState")) {
                ("loaded", "active") => "running",
                (_, "failed") => "failed",
                (_, "activating" | "deactivating" | "reloading") => "transitioning",
                ("loaded", "inactive") => "stopped",
                _ => "unknown",
            };
            stats.insert(
                id.to_owned(),
                Status {
                    state,
                    error: (field("LoadState") != "loaded").then(|| field("LoadState").to_owned()),
                    pid: field("MainPID").parse().ok().filter(|p| *p > 0),
                    memory_mb: field("MemoryCurrent")
                        .parse::<u64>()
                        .ok()
                        .filter(|m| *m != u64::MAX)
                        .map(|v| v.div_ceil(1 << 20)),
                    restarts: field("NRestarts").parse().ok(),
                    group: field("ControlGroup").to_owned(),
                    current: field("FragmentPath") == format!("/etc/systemd/system/{id}")
                        && field("NeedDaemonReload") == "no",
                    enabled: match field("UnitFileState") {
                        "enabled" | "enabled-runtime" => Some(true),
                        "disabled" => Some(false),
                        _ => None,
                    },
                },
            );
        }
    }
    stats
}
