//! Docker containers, read-only: `docker ps -a`. Reports `available: false` when Docker is
//! missing or fails.

use crate::http::error::{ApiResult, ok_value};
use crate::http::extract::AdminUser;
use serde_json::json;
use tokio::process::Command;

pub async fn list_containers(_: AdminUser) -> ApiResult {
    let output = Command::new("docker")
        .args(["ps", "-a", "--format", "{{json .}}"])
        .output()
        .await;
    match output {
        Ok(out) if out.status.success() => {
            let stdout = String::from_utf8_lossy(&out.stdout);
            let containers: Vec<serde_json::Value> = stdout
                .lines()
                .filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
                .collect();
            ok_value(json!({ "available": true, "containers": containers }))
        }
        _ => ok_value(json!({ "available": false, "containers": [] })),
    }
}
