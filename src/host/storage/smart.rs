use anyhow::{Result, ensure};
use serde_json::{Value, json};
use std::path::Path;
use std::time::Duration;
use tokio::process::Command;

pub(crate) async fn inspect(device: &str) -> Result<Value> {
    let path = Path::new(device.trim());
    ensure!(
        path.is_absolute()
            && path.starts_with("/dev")
            && !path
                .components()
                .any(|part| part == std::path::Component::ParentDir),
        "SMART inspection requires a device under /dev"
    );
    let path = path.canonicalize().unwrap_or_else(|_| path.to_owned());
    ensure!(path.starts_with("/dev"), "invalid device path");
    let output = tokio::time::timeout(
        Duration::from_secs(12),
        Command::new("smartctl")
            .args(["-j", "-n", "standby", "-a"])
            .arg(&path)
            .env("LC_ALL", "C")
            .kill_on_drop(true)
            .output(),
    )
    .await;
    let output = match output {
        Ok(Ok(output)) => output,
        Ok(Err(error)) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(json!({"available": false, "message": "smartctl is not installed"}));
        }
        Ok(Err(error)) => return Ok(json!({"available": false, "message": error.to_string()})),
        Err(_) => return Ok(json!({"available": false, "message": "smartctl timed out"})),
    };
    let data = serde_json::from_slice::<Value>(&output.stdout).ok();
    let message = String::from_utf8_lossy(&output.stderr).trim().to_owned();
    let passed = data.as_ref().and_then(|value| {
        value
            .get("smart_status")
            .and_then(|status| status.get("passed"))
            .and_then(Value::as_bool)
    });
    Ok(json!({
        "available": true,
        "device": path,
        "passed": passed,
        "message": (!message.is_empty()).then_some(message),
        "data": data,
    }))
}
