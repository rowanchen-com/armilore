use serde_json::{Value, json};
use std::time::Duration;
use tokio::process::Command;

const REPORT_ARGS: &[&str] = &[
    "--reportformat",
    "json",
    "--units",
    "b",
    "--nosuffix",
    "--readonly",
];

async fn report(bin: &str, columns: &str) -> (bool, Vec<Value>, Option<String>) {
    let mut args = REPORT_ARGS.to_vec();
    args.extend(["--options", columns]);
    let result = tokio::time::timeout(
        Duration::from_secs(8),
        Command::new(bin)
            .args(args)
            .env("LC_ALL", "C")
            .kill_on_drop(true)
            .output(),
    )
    .await;
    let output = match result {
        Ok(Ok(output)) => output,
        Ok(Err(error)) if error.kind() == std::io::ErrorKind::NotFound => {
            return (false, Vec::new(), Some("lvm2 is not installed".into()));
        }
        Ok(Err(error)) => return (true, Vec::new(), Some(error.to_string())),
        Err(_) => return (true, Vec::new(), Some(format!("{bin} timed out"))),
    };
    let parsed = serde_json::from_slice::<Value>(&output.stdout).ok();
    let rows = parsed
        .as_ref()
        .and_then(|value| value.get("report"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .flat_map(|value| value.as_object())
        .flat_map(|report| report.values())
        .filter_map(Value::as_array)
        .flatten()
        .cloned()
        .collect();
    (
        true,
        rows,
        (!output.status.success())
            .then(|| String::from_utf8_lossy(&output.stderr).trim().to_owned())
            .filter(|message| !message.is_empty()),
    )
}

pub(crate) async fn inventory() -> Value {
    let (pvs_available, pvs, pvs_error) =
        report("pvs", "pv_name,vg_name,pv_size,pv_free,pv_attr").await;
    let (vgs_available, vgs, vgs_error) =
        report("vgs", "vg_name,vg_size,vg_free,vg_attr,pv_count,lv_count").await;
    let (lvs_available, lvs, lvs_error) =
        report("lvs", "lv_name,vg_name,lv_size,lv_attr,lv_path").await;
    let error = [pvs_error, vgs_error, lvs_error]
        .into_iter()
        .flatten()
        .next();
    json!({
        "available": pvs_available && vgs_available && lvs_available,
        "pvs": pvs,
        "vgs": vgs,
        "lvs": lvs,
        "error": error,
    })
}
