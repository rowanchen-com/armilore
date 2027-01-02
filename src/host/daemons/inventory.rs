//! Read process metadata from service definitions, then collect live status in batches.
use crate::host::{
    daemons,
    projects::{self, Project},
};
use crate::state::AppState;
use anyhow::Result;
use serde_json::{Value, json};

pub(crate) async fn list(state: &AppState) -> Result<Vec<Value>> {
    let mut links = projects::inventory_links(state)?;
    let inventory = daemons::inventory()?;
    let mut stats = super::status::inspect(&inventory.values().cloned().collect::<Vec<_>>()).await;
    let mut items: Vec<Value> = Vec::new();
    for (rest, fname) in inventory {
        let raw = daemons::definition_text(&rest)?;
        let extract = |k: &str| {
            raw.lines()
                .find_map(|l| l.strip_prefix(k))
                .unwrap_or("")
                .trim()
                .to_string()
        };
        let project = Project::read(&raw)?;
        let sites = project
            .as_ref()
            .and_then(|item| links.remove(&item.id))
            .unwrap_or_default();
        let status = stats
            .remove(&fname)
            .unwrap_or_else(|| super::status::Status {
                state: "unknown",
                ..Default::default()
            });
        let memory_limit_mb = ["MemoryMax=", "MemoryLimit="].into_iter().find_map(|key| {
            let value = extract(key);
            if let Some(mb) = value.strip_suffix('M') {
                mb.parse::<u64>().ok()
            } else if let Some(gb) = value.strip_suffix('G') {
                gb.parse::<u64>().ok()?.checked_mul(1024)
            } else {
                value
                    .parse::<u64>()
                    .ok()
                    .map(|bytes| bytes.div_ceil(1 << 20))
            }
        });
        items.push(json!({
            "name": rest,
            "unit": fname,
            "revision": crate::auth::sha256_hex(&raw),
            "description": extract("Description="),
            "exec_start": extract("ExecStart="),
            "runtime": extract(super::definition::RUNTIME_COMMENT),
            "memory_limit_mb": memory_limit_mb,
            "restart_max": extract("StartLimitBurst=").parse::<u32>().ok(),
            "working_dir": extract("WorkingDirectory="),
            "user": extract("User="),
            "project": project,
            "websites": sites,
            "status":status.state, "status_error":status.error,
            "pid":status.pid, "memory_current_mb":status.memory_mb,
            "restarts":status.restarts, "enabled":status.enabled
        }));
    }
    Ok(items)
}
