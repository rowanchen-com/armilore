//! Native SQL inventories. Archives are listed separately, even when SQL is offline.
use crate::catalog::AppPackage;
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::path::Path;

pub(crate) async fn load(
    package: &AppPackage,
    dir: &Path,
    script: &Path,
    root: &Path,
    mysql: Option<&super::diagnostics::Source>,
) -> Result<Value> {
    let view = package
        .inventory
        .as_ref()
        .context("missing database inventory definition")?;
    let (rows, accounts) = tokio::join!(database_rows(package, dir, script, root), async {
        if let Some(source) = mysql {
            return super::accounts::native::account_rows(source).await;
        }
        inventory_rows(
            dir,
            script,
            root,
            "inventory_accounts",
            view.account_columns.len(),
        )
        .await
    });
    let rows = rows?;
    let (accounts, warning) = match accounts {
        Ok(items) => (items, None),
        Err(err) => (Vec::new(), Some(err.to_string())),
    };
    Ok(json!({
        "databases": rows,
        "accounts": accounts,
        "columns": view.columns,
        "account_columns": view.account_columns,
        "warning": warning
    }))
}

// Scheduled discovery needs no account query or JSON round-trip.
pub(crate) async fn database_rows(
    package: &AppPackage,
    dir: &Path,
    script: &Path,
    root: &Path,
) -> Result<Vec<Vec<String>>> {
    let view = package
        .inventory
        .as_ref()
        .context("missing database inventory definition")?;
    inventory_rows(dir, script, root, "inventory", view.columns.len()).await
}

async fn inventory_rows(
    dir: &Path,
    script: &Path,
    root: &Path,
    action: &str,
    columns: usize,
) -> Result<Vec<Vec<String>>> {
    use std::process::Stdio;
    use tokio::io::AsyncReadExt;
    let mut process = tokio::process::Command::new("bash")
        .arg(script)
        .arg(action)
        .current_dir(dir)
        .env("ARMILORE_ROOT", root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let mut stdout = process
        .stdout
        .take()
        .context("inventory stdout missing")?
        .take(2 * 1024 * 1024 + 1);
    let mut stderr = process
        .stderr
        .take()
        .context("inventory stderr missing")?
        .take(8193);
    let mut data = Vec::new();
    let mut diagnostics = Vec::new();
    tokio::time::timeout(std::time::Duration::from_secs(15), async {
        tokio::try_join!(
            stdout.read_to_end(&mut data),
            stderr.read_to_end(&mut diagnostics)
        )?;
        ensure!(
            data.len() <= 2 * 1024 * 1024 && diagnostics.len() <= 8192,
            "inventory too large"
        );
        let status = process.wait().await?;
        ensure!(
            status.success(),
            "{action} ({status}): {}",
            String::from_utf8_lossy(&diagnostics).trim()
        );
        Ok::<_, anyhow::Error>(())
    })
    .await
    .context("database inventory timeout")??;
    let text = String::from_utf8(data)?;
    text.lines()
        .filter(|line| !line.is_empty())
        .map(|line| {
            let fields = line.split('\t').map(str::to_owned).collect::<Vec<_>>();
            ensure!(fields.len() == columns, "unexpected {action} result");
            Ok(fields)
        })
        .collect()
}
