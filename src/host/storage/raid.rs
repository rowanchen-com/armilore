use serde::Serialize;
use std::{fs, io, path::Path};

#[derive(Serialize)]
pub(super) struct Array {
    name: String,
    state: String,
    level: Option<String>,
    disks: Option<u32>,
    degraded: Option<u32>,
    members: Vec<String>,
    action: Option<String>,
    progress: Option<f64>,
}

fn sync_percent(value: &str) -> Option<f64> {
    let (done, total) = value.split_once('/')?;
    let total = total.trim().parse::<u64>().ok()?;
    let done = done.trim().parse::<u64>().ok()?;
    if total == 0 || done > total {
        return None;
    }
    Some(done as f64 * 100.0 / total as f64)
}

fn array(block: &Path) -> Option<Array> {
    let md = block.join("md");
    let attribute = |name: &str| {
        crate::ops::reader::text(md.join(name))
            .ok()
            .map(|s| s.trim().to_owned())
    };
    let state = attribute("array_state")?;
    let mut members: Vec<_> = fs::read_dir(block.join("slaves"))
        .ok()
        .into_iter()
        .flatten()
        .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
        .collect();
    members.sort_unstable();
    let action = attribute("sync_action").filter(|s| s != "idle");
    let progress = action
        .as_ref()
        .and_then(|_| sync_percent(&attribute("sync_completed")?));
    Some(Array {
        name: block.file_name()?.to_str()?.to_owned(),
        state,
        level: attribute("level"),
        disks: attribute("raid_disks").and_then(|s| s.parse().ok()),
        degraded: attribute("degraded").and_then(|s| s.parse().ok()),
        members,
        action,
        progress,
    })
}

pub(super) fn arrays() -> io::Result<Vec<Array>> {
    let mut arrays = Vec::new();
    for block in fs::read_dir("/sys/block")? {
        let block = block?;
        if block.file_name().as_encoded_bytes().starts_with(b"md")
            && let Some(info) = array(&block.path())
        {
            arrays.push(info);
        }
    }
    arrays.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(arrays)
}
