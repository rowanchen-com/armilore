use crate::docker::{hex_id, image as valid_image, valid_name};
use serde_json::{Value, json};

// Read the full persisted report before the generic task API clips its text tail.
// Lines which are not explicit result records (including cancelled items) are not retryable.
pub(crate) fn batch_results(output: &str, status: &str) -> Value {
    let mut updates = serde_json::Map::new();
    let mut failed = Vec::new();
    let mut succeeded = 0;
    let mut pending = Vec::new();
    let mut unverified = None;
    for line in output.lines() {
        if let Some(row) = line.strip_prefix("[plan] ") {
            let mut parts = row.split_whitespace();
            if let (Some(id), Some(name), Some(image)) = (parts.next(), parts.next(), parts.next())
                && hex_id(id)
                && valid_name(name)
                && valid_image(image)
            {
                let order = updates.len();
                updates.insert(
                    id.to_owned(),
                    json!({"name":name, "image":image,"order":order}),
                );
            }
        } else if let Some(id) = line.strip_prefix("[working] ").filter(|id| hex_id(id)) {
            if status == "running" {
                if let Some(item) = updates.get_mut(id) {
                    item["state"] = json!("working");
                }
            } else {
                unverified = Some(json!({"id":id,"reason":""}));
            }
        } else if let Some((state, id)) = line
            .strip_prefix("[finished] ")
            .map(|v| ("finished", v))
            .or_else(|| line.strip_prefix("[restored] ").map(|v| ("restored", v)))
        {
            if let Some(item) = updates.get_mut(id) {
                item["state"] = json!(state);
            }
        } else if let Some((state, row)) = line
            .strip_prefix("[changed] ")
            .map(|v| ("changed", v))
            .or_else(|| line.strip_prefix("[current] ").map(|v| ("current", v)))
        {
            if let Some((id, image_id)) = row.split_once(' ')
                && let Some(item) = updates.get_mut(id)
            {
                item["state"] = json!(state);
                item["image_id"] = json!(image_id);
            }
        } else if line.strip_prefix("[ok] ").is_some_and(hex_id) {
            succeeded += 1;
        } else if let Some(id) = line.strip_prefix("[queued] ").filter(|v| hex_id(v)) {
            if status == "running" {
                if let Some(item) = updates.get_mut(id) {
                    item["state"] = json!("queued");
                }
            } else {
                pending.push(id);
            }
        } else if let Some((id, failed_id)) = line
            .strip_prefix("[skipped] ")
            .and_then(|s| s.split_once(' '))
            && hex_id(failed_id)
            && let Some(item) = updates.get_mut(id)
        {
            item["blocked_by"] = json!(failed_id);
            pending.push(id);
        } else if let Some(id) = line.strip_prefix("[pending] ").filter(|v| hex_id(v)) {
            pending.push(id);
        } else if let Some((id, reason)) = line
            .strip_prefix("[unverified] ")
            .and_then(|s| s.split_once(": "))
            && hex_id(id)
        {
            unverified = Some(json!({"id":id,"reason":reason}));
        } else if let Some((id, error)) = line
            .strip_prefix("[failed] ")
            .and_then(|s| s.split_once(' '))
            && hex_id(id)
        {
            failed.push(json!({"id":id,"error":error}));
        }
    }
    json!({"succeeded":succeeded,"failed":failed,"pending":pending,"unverified":unverified,"updates":updates})
}
