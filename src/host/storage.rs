//! Block devices and Linux software RAID on the managed host.

pub(crate) mod lvm;
mod raid;
pub(crate) mod smart;

use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::Duration;
use tokio::process::Command;

#[derive(Deserialize, Serialize)]
pub(crate) struct Inventory {
    #[serde(rename(deserialize = "blockdevices"))]
    devices: Vec<Value>,
    #[serde(skip_deserializing)]
    arrays: Vec<raid::Array>,
    #[serde(skip_deserializing)]
    raid: String,
}

pub(crate) async fn inventory() -> Result<Inventory> {
    const COLUMNS: &str = "NAME,PATH,TYPE,SIZE,FSTYPE,MOUNTPOINTS,UUID,MODEL,\
        RO,LABEL,PARTUUID,PTTYPE,TRAN,FSSIZE,FSUSED,FSAVAIL";
    let output = tokio::time::timeout(
        Duration::from_secs(8),
        Command::new("lsblk")
            .env("LC_ALL", "C")
            .args(["--json", "--bytes", "--output", COLUMNS])
            .kill_on_drop(true)
            .output(),
    )
    .await
    .context("lsblk timed out")??;
    ensure!(
        output.status.success(),
        "lsblk failed: {}",
        String::from_utf8_lossy(&output.stderr).trim()
    );
    let mut inventory: Inventory =
        serde_json::from_slice(&output.stdout).context("invalid lsblk JSON")?;
    inventory.arrays = tokio::task::spawn_blocking(raid::arrays).await??;
    inventory.raid = tokio::task::spawn_blocking(|| crate::ops::reader::text("/proc/mdstat"))
        .await?
        .unwrap_or_default();
    Ok(inventory)
}
