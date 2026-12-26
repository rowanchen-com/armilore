//! Controls for services registered before native-only installations.

use crate::state::AppState;
use anyhow::{Result, ensure};
use jiff::Timestamp;
use rusqlite::params;
use std::path::Path;
use std::time::Duration;
use tokio::process::Command;

async fn probe_unit_status(unit: &str) -> String {
    if unit.is_empty() {
        return "unknown".into();
    }
    let out = tokio::time::timeout(
        Duration::from_secs(3),
        Command::new("systemctl")
            .args(["is-active", unit])
            .kill_on_drop(true)
            .output(),
    )
    .await;
    match out {
        Ok(Ok(o)) if String::from_utf8_lossy(&o.stdout).trim() == "active" => "running".into(),
        Ok(Ok(o))
            if matches!(
                String::from_utf8_lossy(&o.stdout).trim(),
                "inactive" | "failed"
            ) =>
        {
            "stopped".into()
        }
        _ => "unknown".into(),
    }
}

pub fn valid_unit(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 200
        && !value.starts_with('-')
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-@".contains(&b))
}

pub async fn verify_service_unit(unit: &str) -> Result<String> {
    ensure!(valid_unit(unit), "invalid system service unit");
    let out = tokio::time::timeout(
        Duration::from_secs(4),
        Command::new("systemctl")
            .args(["show", "--property=Id,LoadState", "--", unit])
            .kill_on_drop(true)
            .output(),
    )
    .await??;
    let text = String::from_utf8_lossy(&out.stdout);
    ensure!(
        out.status.success() && text.lines().any(|s| s == "LoadState=loaded"),
        "systemd service is missing or not loaded"
    );
    let name = text
        .lines()
        .find_map(|s| s.strip_prefix("Id="))
        .unwrap_or("");
    ensure!(
        valid_unit(name) && name.ends_with(".service"),
        "cannot verify systemd service identity"
    );
    Ok(name.to_owned())
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn run_control(
    state: AppState,
    task: i64,
    id: i64,
    package: String,
    name: String,
    unit: String,
    binary: String,
    action: String,
    actor: String,
    ip: String,
    operator: Option<i64>,
) {
    tokio::spawn(async move {
        let _guard = crate::ops::lock_resource(&format!("app:{package}")).await;
        let _docker = if package == "docker" {
            Some(crate::ops::lock_resource("docker").await)
        } else {
            None
        };
        let _site = if matches!(package.as_str(), "php" | "nginx") {
            Some(crate::sites::apply::lock().await)
        } else {
            None
        };
        let result=async{
            let matches=state.db.with_conn(|c|Ok(c.query_row(
                "SELECT EXISTS(SELECT 1 FROM app_installs i WHERE i.id=?1 AND i.package=?2 AND i.name=?3
                    AND i.adopted=1 AND i.service_unit=?4 AND i.deployment='system'
                    AND (?5 IS NULL OR EXISTS(SELECT 1 FROM app_grants g JOIN users u ON g.member_id=u.id
                      WHERE g.install_id=i.id AND u.id=?5 AND u.enabled=1 AND u.role='operator')))",
                params![id,package,name,unit,operator],|r|r.get::<_,bool>(0))?))?;
            ensure!(matches && (binary.is_empty()||Path::new(&binary).is_file()),"adopted service changed or permission revoked");
            ensure!(valid_unit(&unit)&&matches!(action.as_str(),"start"|"stop"|"restart"|"reload"),"unsupported service action");
            ensure!(verify_service_unit(&unit).await?==unit,"service identity changed; check the systemd unit");
            let out=tokio::time::timeout(Duration::from_secs(90),Command::new("systemctl")
                .args([action.as_str(),"--",unit.as_str()]).kill_on_drop(true).output()).await??;
            ensure!(out.status.success(),"systemctl failed: {}",String::from_utf8_lossy(&out.stderr).chars().take(800).collect::<String>());
            Ok::<_,anyhow::Error>(())
        }.await;
        let observed = probe_unit_status(&unit).await;
        let expected = if action == "stop" {
            "stopped"
        } else {
            "running"
        };
        let (status, msg) = match result {
            Ok(()) if observed == expected => ("success", format!("{unit}: {observed}")),
            Ok(()) => (
                "failed",
                format!("{unit}: expected {expected}, observed {observed}"),
            ),
            Err(e) => ("failed", e.to_string()),
        };
        let now = Timestamp::now().as_second();
        if let Err(e)=state.db.with_conn(|c|{
            let tx=c.unchecked_transaction()?;
            tx.execute("UPDATE app_installs SET service_status=?1,last_probed_at=?2 WHERE id=?3 AND adopted=1 AND service_unit=?4",params![observed,now,id,unit])?;
            tx.execute("UPDATE tasks SET status=?1,output=?2,finished_at=?3 WHERE id=?4 AND status='running'",params![status,msg,now,task])?;
            tx.commit()?;Ok(())
        }){tracing::error!("adopted service task {task}: {e}");}
        state
            .db
            .log_operation("app", &action, &name, &actor, &ip, status);
    });
}
