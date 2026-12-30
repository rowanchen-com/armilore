//! Omitted fields preserve the daemon's native values (including fractional
//! quotas). Zero explicitly removes a limit and is only valid for recreation.
use crate::docker::Action;
use anyhow::{Result, ensure};
use serde_json::{Value, json};

const MIB: i64 = 1024 * 1024;

fn number(host: &Value, key: &str) -> i64 {
    host[key].as_i64().unwrap_or_default().max(0)
}

pub(super) fn preview(host: &Value) -> Value {
    let nano = number(host, "NanoCpus");
    let quota = number(host, "CpuQuota");
    let period = number(host, "CpuPeriod");
    let cpus = if nano > 0 {
        nano as f64 / 1_000_000_000.0
    } else {
        quota as f64 / if period > 0 { period as f64 } else { 100_000.0 }
    };
    json!({
        "cpus":cpus,"cpu_shares":number(host,"CpuShares"),"pids":number(host,"PidsLimit"),
        "memory":number(host,"Memory") as f64/MIB as f64,
        "memory_reservation":number(host,"MemoryReservation") as f64/MIB as f64
    })
}

pub(super) fn changed(req: &Action) -> bool {
    req.cpus.is_some()
        || req.cpu_shares.is_some()
        || req.pids.is_some()
        || req.memory.is_some()
        || req.memory_reservation.is_some()
}

pub(super) fn validate(req: &Action) -> Result<()> {
    // Use the same ranges as the create/update forms for every positive value.
    Action {
        cpus: req.cpus.filter(|n| *n != 0.0),
        cpu_shares: req.cpu_shares.filter(|n| *n != 0),
        pids: req.pids.filter(|n| *n != 0),
        memory: req.memory.filter(|n| *n != 0),
        memory_reservation: req.memory_reservation.filter(|n| *n != 0),
        ..Action::default()
    }
    .limits(&mut Vec::new())
}

pub(super) fn apply(req: &Action, host: &mut Value) -> Result<()> {
    if let Some(cpus) = req.cpus {
        host["NanoCpus"] = json!((cpus * 1_000_000_000.0).round() as i64);
        host["CpuQuota"] = json!(0);
        host["CpuPeriod"] = json!(0);
    }
    if let Some(shares) = req.cpu_shares {
        host["CpuShares"] = json!(shares);
    }
    if let Some(pids) = req.pids {
        host["PidsLimit"] = if pids == 0 { Value::Null } else { json!(pids) };
    }
    if let Some(memory) = req.memory {
        let previous = number(host, "Memory");
        let combined = host["MemorySwap"].as_i64().unwrap_or_default();
        let cap = i64::from(memory) * MIB;
        // MemorySwap is RAM plus swap. Retain the extra bytes, including
        // explicitly disabled swap; a new cap uses an equal allowance for swap.
        let next = match (cap, combined) {
            (0, _) => 0,
            (_, -1) => -1,
            (_, 0) => cap * 2,
            _ => cap.saturating_add((combined - previous).max(0)),
        };
        host["Memory"] = json!(cap);
        host["MemorySwap"] = json!(next);
        if cap == 0 {
            host["OomKillDisable"] = json!(false);
        }
    }
    if let Some(reservation) = req.memory_reservation {
        host["MemoryReservation"] = json!(i64::from(reservation) * MIB);
    }
    if req.memory.is_some() || req.memory_reservation.is_some() {
        let cap = number(host, "Memory");
        ensure!(
            cap == 0 || number(host, "MemoryReservation") <= cap,
            "memory reservation exceeds the limit"
        );
    }
    Ok(())
}
