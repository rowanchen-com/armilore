//! Private, checked per-instance configuration snapshots, separate from database dumps.
use crate::{jobs, ops, state::AppState};
use anyhow::{Context, Result, ensure};
use serde_json::json;
use std::{
    fs,
    path::{Path, PathBuf},
};

fn private_dir(path: &Path) -> Result<()> {
    #[cfg_attr(not(unix), allow(unused_mut))]
    let mut options = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        options.mode(0o700);
    }
    if let Err(err) = options.create(path)
        && err.kind() != std::io::ErrorKind::AlreadyExists
    {
        return Err(err.into());
    }
    ensure!(
        path.symlink_metadata()?.is_dir(),
        "expected private directory {}",
        path.display()
    );
    Ok(())
}

pub(super) fn snapshot(state: &AppState, task_id: i64, install_id: i64) -> Result<PathBuf> {
    let cfg = state
        .catalog
        .load_installed_config(install_id)?
        .context("missing instance")?;
    let parent = state.layout.backup_dir.join("apps");
    private_dir(&parent)?;
    let directory = parent.join(install_id.to_string());
    private_dir(&directory)?;
    let name = format!(
        "{}-{task_id}",
        jiff::Timestamp::now().strftime("%Y%m%d-%H%M%S")
    );
    let staged = directory.join(format!(".stage-{}", uuid::Uuid::new_v4()));
    private_dir(&staged)?;
    let final_path = directory.join(name);
    let saved = (|| -> Result<()> {
        let mut files = Vec::new();
        let paths = if cfg.deployment == "container" || cfg.kind == "container" {
            let dir = state
                .layout
                .docker_dir
                .join("apps")
                .join(&cfg.instance_name);
            ensure!(
                dir.parent() == Some(state.layout.docker_dir.join("apps").as_path())
                    && dir.symlink_metadata()?.is_dir(),
                "invalid instance directory"
            );
            let mut paths = vec![dir.join("docker-compose.yml"), dir.join(".env")];
            let extra = dir.join("docker-compose.override.yml");
            if extra.try_exists()? {
                paths.push(extra);
            }
            paths
        } else {
            crate::native_apps::configuration_files(state, install_id, &cfg.id, &cfg.version)?
        };
        for (index, source) in paths.iter().enumerate() {
            let meta = source
                .symlink_metadata()
                .with_context(|| format!("cannot back up {}", source.display()))?;
            ensure!(
                meta.is_file() && meta.len() <= 16 * 1024 * 1024,
                "unsupported configuration file {}",
                source.display()
            );
            let dest = staged.join(format!("config-{index}"));
            let data = fs::read(source)?;
            ops::write_atomic(&dest, &data)?;
            let digest = jobs::digest(&dest)?;
            ensure!(
                digest == jobs::digest(source)?,
                "configuration changed during backup"
            );
            files.push(json!({"file":format!("config-{index}"),"source":source,"size":data.len(),"sha256":digest}));
        }
        let manifest = json!({"schema":1,"task_id":task_id,"instance":cfg,"files":files});
        ops::write_atomic(
            &staged.join("manifest.json"),
            &serde_json::to_vec_pretty(&manifest)?,
        )?;
        fs::rename(&staged, &final_path)?;
        Ok(())
    })();
    if let Err(err) = saved {
        let _ = fs::remove_dir_all(staged);
        return Err(err);
    }
    Ok(final_path)
}
