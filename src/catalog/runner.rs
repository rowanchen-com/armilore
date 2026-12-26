//! Runs a catalog action as a background task: `bash run.sh <action>` in the package
//! directory, with the prepared `ARG_*` environment, optional `ARMILORE_*` container
//! overrides, and password stdin, a bounded timeout and at most 512 KiB of combined
//! output. Only Linux hosts outside development mode can execute application scripts.

use crate::catalog::actions::PreparedAction;
use crate::catalog::{ActionSpec, AppPackage, ContainerAdvancedConfig};
use crate::db::Database;
use crate::state::AppState;
use anyhow::Result;
use jiff::Timestamp;
use rusqlite::params;
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;

const TASK_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const MAX_TASK_OUTPUT: usize = 512 * 1024;

/// Changes to a single installed instance after a verified package operation.
pub enum PostRunState {
    Install {
        instance_name: String,
        params: BTreeMap<String, String>,
        advanced: ContainerAdvancedConfig,
        compose_yaml: String,
        pin_home: bool,
    },
    Reconfigure {
        install_id: Option<i64>,
        params: BTreeMap<String, String>,
        advanced: ContainerAdvancedConfig,
        compose_yaml: String,
    },
    Upgrade {
        install_id: Option<i64>,
    },
    ServiceStatus {
        install_id: Option<i64>,
        status: String,
    },
    Uninstall {
        install_id: Option<i64>,
    },
    NoChange {
        install_id: Option<i64>,
    },
}

/// A queued action, plus the caller recorded in its final audit row.
pub struct Run {
    pub task_id: i64,
    pub package: AppPackage,
    pub action: ActionSpec,
    pub prepared: PreparedAction,
    /// Additional `ARMILORE_*` environment variables (container resource limits, delete flags, etc.).
    pub extra_env: BTreeMap<String, String>,
    /// Optional user-edited `docker-compose.yml` written to a temp file for `run.sh`.
    pub compose_override: Option<String>,
    pub post_state: PostRunState,
    /// Audit target; empty means the package id.
    pub target: String,
    pub actor: String,
    pub operator_id: Option<i64>,
    pub ip: String,
}

/// The package directory and its `run.sh`, canonicalized and confined to the catalog
/// directory.
pub fn app_paths(
    state: &AppState,
    package: &AppPackage,
    install_id: Option<i64>,
) -> Result<(PathBuf, PathBuf), String> {
    if !state.full_host_access {
        return Err("application actions require a Linux host outside development mode".into());
    }
    let source = if let Some(id) = install_id {
        state
            .catalog
            .management_dir(&package.id, id)
            .map_err(|e| e.to_string())?
    } else {
        state.catalog.catalog_dir().join(&package.id)
    };
    if source.is_symlink() {
        return Err("application directory cannot be a link".into());
    }
    let dir = source
        .canonicalize()
        .map_err(|e| format!("package directory unavailable: {e}"))?;
    let script = dir
        .join("run.sh")
        .canonicalize()
        .map_err(|err| format!("run.sh unavailable: {err}"))?;
    if !script.starts_with(&dir) || !script.is_file() || dir.join("run.sh").is_symlink() {
        return Err("run.sh is not a regular file inside the package directory".into());
    }
    Ok((dir, script))
}

/// Records a `running` task, unless the package already has one. The check and the insert
/// share one connection lock, so two requests cannot both queue work for the same package.
pub fn queue(db: &Database, package: &str, action: &str, target: &str) -> Result<Option<i64>> {
    queue_for_member(db, package, action, target, None, None, None)
}

pub(crate) fn queue_for_member(
    db: &Database,
    package: &str,
    action: &str,
    target: &str,
    owner: Option<(i64, i64)>,
    replay: Option<&crate::task_recovery::Replay>,
    retry_parent: Option<i64>,
) -> Result<Option<i64>> {
    let now = Timestamp::now().as_second();
    let initial_output = format!("[armilore] queued action '{action}' for '{package}'\n");
    db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        if let Some((member, instance)) = owner {
            let granted: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM app_grants g
                 JOIN users u ON u.id=g.member_id JOIN app_installs i ON i.id=g.install_id
                 WHERE g.member_id=?1 AND g.install_id=?2 AND u.enabled=1 AND u.role='operator'
                   AND i.package=?3 AND i.name=?4)",
                params![member, instance, package, target],
                |r| r.get(0),
            )?;
            anyhow::ensure!(
                granted && matches!(action, "start" | "stop" | "restart" | "reload"),
                "instance permission revoked"
            );
        }
        let running: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM tasks WHERE package = ?1 AND status = 'running')",
            [package],
            |r| r.get(0),
        )?;
        if running {
            return Ok(None);
        }
        tx.execute(
            "INSERT INTO tasks (package, action, target, status, output, created_at)
             VALUES (?1, ?2, ?3, 'running', ?4, ?5)",
            params![package, action, target, initial_output, now],
        )?;
        let id = tx.last_insert_rowid();
        anyhow::ensure!(
            retry_parent.is_none() || replay.is_some(),
            "retry no longer permitted"
        );
        if let Some(plan) = replay {
            crate::task_recovery::store_replay(&tx, id, retry_parent, plan)?;
        }
        if let Some((member, instance)) = owner {
            tx.execute(
                "INSERT INTO task_owners(task_id,member_id,install_id) VALUES(?1,?2,?3)",
                params![id, member, instance],
            )?;
        }
        tx.commit()?;
        Ok(Some(id))
    })
}

/// Runs the action in the background. When it ends, stores the install/service state, then
/// the task result, then an audit row, in that order: clients poll `/tasks` and then read
/// `/apps`, so a success must never be visible while `installed` still has the previous value.
pub fn spawn(state: AppState, run: Run) {
    tokio::spawn(async move {
        let Run {
            task_id,
            package,
            action,
            prepared,
            extra_env,
            compose_override,
            post_state,
            target,
            actor,
            operator_id,
            ip,
        } = run;
        let _resource_lock = crate::ops::lock_resource(&format!("app:{}", package.id)).await;
        let _catalog_guard = super::checkout_lock().read().await;
        let _web_guard = if package
            .capabilities
            .iter()
            .any(|c| matches!(c.as_str(), "web_server" | "runtime.fastcgi"))
        {
            Some(crate::sites::apply::lock().await)
        } else {
            None
        };
        let _docker_guard = if package.deployment == "container"
            || package.kind == "container"
            || package.id == "docker"
        {
            Some(crate::ops::lock_resource("docker").await)
        } else {
            None
        };
        let source_instance = match &post_state {
            PostRunState::Install { .. } | PostRunState::Upgrade { .. } => None,
            PostRunState::Reconfigure { install_id, .. }
            | PostRunState::ServiceStatus { install_id, .. }
            | PostRunState::Uninstall { install_id }
            | PostRunState::NoChange { install_id } => *install_id,
        };
        let mut backup_note = String::new();
        let paths = async {
            if matches!(&post_state,PostRunState::Install{..}|PostRunState::Upgrade{..}){
                validate_dependencies(&state,&package).await?;
                if let PostRunState::Upgrade{install_id:Some(iid)}=&post_state{
                    let exists=state.db.with_conn(|c|Ok(c.query_row(
                        "SELECT EXISTS(SELECT 1 FROM app_installs WHERE id=?1 AND name=?2 AND package=?3 AND adopted=0)",
                        params![iid,target,package.id],|r|r.get::<_,bool>(0))?))?;
                    anyhow::ensure!(exists,"upgrade target changed");
                }
            }
            if let Some(iid)=source_instance{
                let matches=state.db.with_conn(|c|Ok(c.query_row(
                    "SELECT EXISTS(SELECT 1 FROM app_installs WHERE id=?1 AND package=?2 AND name=?3 AND adopted=0)",
                    params![iid,package.id,target],|row|row.get::<_,bool>(0))?))?;
                anyhow::ensure!(matches,"application instance changed before execution");
            }
            if let Some(member)=operator_id{
                let authorized=state.db.with_conn(|c|Ok(c.query_row(
                    "SELECT EXISTS(SELECT 1 FROM task_owners o
                    JOIN app_grants g ON g.member_id=o.member_id AND g.install_id=o.install_id
                    JOIN users u ON u.id=o.member_id
                    WHERE o.task_id=?1 AND o.member_id=?2 AND o.install_id=?3 AND u.enabled=1 AND u.role='operator')",
                    params![task_id,member,source_instance], |r|r.get::<_,bool>(0))?))?;
                anyhow::ensure!(authorized,"operator grant revoked before task dispatch");
            }
            if let PostRunState::Uninstall{install_id:Some(iid)}=&post_state{
                let cfg=state.catalog.load_installed_config(*iid)?.ok_or_else(||anyhow::anyhow!("missing instance"))?;
                if cfg.deployment!="container" || !extra_env.contains_key("ARMILORE_FORCE_DELETE"){
                    crate::http::check_instance_removal(&state,&cfg)?;
                }
            }
            let resolved = resolve_execution(&state, &package, source_instance).await?;
            if let PostRunState::Upgrade {
                install_id: Some(id),
            } = &post_state
                && extra_env.get("ARMILORE_BACKUP").is_some_and(|v| v == "1")
            {
                let id = *id;
                let copy = state.clone();
                let dir = tokio::task::spawn_blocking(move || {
                    super::backup::snapshot(&copy, task_id, id)
                })
                .await??;
                backup_note = format!("[backup] {}\n", dir.display());
            }
            Ok::<_, anyhow::Error>(resolved)
        }
        .await;
        let (mut status, mut output) = match &paths {
            Err(err) => ("failed".to_owned(), format!("[armilore] {err:#}")),
            Ok((dir, _)) => {
                execute_action(
                    &state,
                    task_id,
                    &package,
                    &action,
                    &prepared,
                    &extra_env,
                    compose_override.as_deref(),
                    dir,
                )
                .await
            }
        };
        if status == "success"
            && package.id == "php"
            && package.deployment == "standalone"
            && matches!(action.id.as_str(), "add" | "remove")
        {
            let requested = prepared
                .env
                .get("ARG_EXTENSIONS")
                .map(String::as_str)
                .unwrap_or_default();
            if let Err(err) = crate::native_apps::verify_php_modules(
                &state.layout.root,
                &prepared.selected_version,
                requested,
                action.id == "add",
            )
            .await
            {
                status = "failed".into();
                output.push_str(&format!("\n[armilore] {err}\n"));
            }
        }
        if status == "success"
            && let Ok((dir, bundle)) = paths
        {
            let expected = match &post_state {
                PostRunState::Install { .. }
                | PostRunState::Upgrade { .. }
                | PostRunState::Reconfigure { .. } => package.lifecycle.verify.as_str(),
                PostRunState::ServiceStatus { status, .. } => status,
                PostRunState::Uninstall { .. } => "absent",
                PostRunState::NoChange { .. } => "",
            };
            let mut observed = "unknown".to_owned();
            let mut actual_version = String::new();
            if !expected.is_empty() {
                let container = extra_env
                    .get("ARMILORE_ROLLBACK_NAME")
                    .or_else(|| extra_env.get("ARMILORE_CONTAINER_NAME"))
                    .map(String::as_str)
                    .unwrap_or_default();
                let mut detail = String::new();
                for attempt in 0..3 {
                    if attempt > 0 {
                        tokio::time::sleep(Duration::from_millis(750)).await;
                    }
                    match super::probe::detect(
                        &state.layout.root,
                        &dir,
                        &package.deployment,
                        &prepared.selected_version,
                        &target,
                        container,
                    )
                    .await
                    {
                        Ok((value, version)) => {
                            observed = value;
                            actual_version = version;
                            detail = observed.clone();
                            if meets_expectation(expected, &observed) {
                                break;
                            }
                        }
                        Err(err) => detail = err.to_string(),
                    }
                }
                output.push_str(&format!(
                    "\n[verify] {target}: expected {expected}, observed {detail}\n"
                ));
                if !meets_expectation(expected, &observed) {
                    status = "failed".into();
                }
            }
            // Retain an instance whose installer ran even when readiness fails. It must be
            // possible to inspect, repair and uninstall it without rerunning the installer.
            let version = if package.deployment == "system" && !actual_version.is_empty() {
                if package.id == "php" {
                    if actual_version.contains(',') {
                        status = "failed".into();
                        observed = "unknown".into();
                        output.push_str("\n[armilore] Multiple PHP-FPM versions found. Could not identify the installed version.\n");
                        ""
                    } else {
                        actual_version.as_str()
                    }
                } else {
                    actual_version.as_str()
                }
            } else {
                prepared.selected_version.as_str()
            };
            let saved = state.catalog.commit_action(
                &package,
                &target,
                &action.id,
                post_state,
                super::deployment::Observation {
                    version,
                    actual: &actual_version,
                    state: &observed,
                    verified: status == "success",
                    tag: prepared.env.get("ARG_TAG").map(String::as_str),
                    build_method: prepared.env.get("ARG_BUILD").map(String::as_str),
                    build_profile: prepared.env.get("ARG_PROFILE").map(String::as_str),
                    bundle: bundle.as_deref(),
                },
            );
            if matches!(&saved, Ok(true)) {
                output.push_str("\n[armilore] Dashboard is full. Installed without pinning.\n");
            }
            if let Err(err) = saved {
                tracing::error!("persist app state for {}: {err}", package.id);
                status = "failed".into();
                output.push_str("\n[armilore] Script finished but recording the new state failed. Check the host before retrying.\n");
            }
        }
        if !backup_note.is_empty() {
            output.insert_str(0, &backup_note);
        }
        let done = Timestamp::now().as_second();
        if let Err(err) = state.db.with_conn(|c| {
            c.execute(
                "UPDATE tasks SET status = ?1, output = ?2, finished_at = ?3 WHERE id = ?4 AND status='running'",
                params![status, output, done, task_id],
            )?;
            Ok(())
        }) {
            tracing::error!("finalize task {task_id}: {err}");
        }
        state.db.log_operation(
            "task",
            &action.id,
            if target.is_empty() {
                &package.id
            } else {
                &target
            },
            &actor,
            &ip,
            &status,
        );
    });
}

async fn validate_dependencies(state: &AppState, package: &AppPackage) -> Result<()> {
    if package.deployment == "system" {
        let external=state.db.with_conn(|c|Ok(c.query_row(
            "SELECT EXISTS(SELECT 1 FROM app_installs WHERE package=?1 AND deployment='system' AND adopted=1)",
            [&package.id],|r|r.get::<_,bool>(0))?))?;
        anyhow::ensure!(!external, "cannot overwrite an adopted service");
    }
    for dependency in &package.requires {
        if dependency == "docker" {
            let output = tokio::time::timeout(
                Duration::from_secs(10),
                Command::new("docker")
                    .args(["info", "--format", "{{.ServerVersion}}"])
                    .kill_on_drop(true)
                    .output(),
            )
            .await??;
            anyhow::ensure!(
                output.status.success() && !output.stdout.is_empty(),
                "Docker daemon required by {}",
                package.id
            );
            if package.deployment == "container" || package.kind == "container" {
                let output = tokio::time::timeout(
                    Duration::from_secs(10),
                    Command::new("docker")
                        .args(["compose", "version"])
                        .kill_on_drop(true)
                        .output(),
                )
                .await??;
                anyhow::ensure!(output.status.success(), "Docker Compose is required");
            }
        } else {
            let installed = state.db.with_conn(|c| {
                Ok(c.query_row(
                    "SELECT EXISTS(SELECT 1 FROM app_installs WHERE package=?1)",
                    [dependency],
                    |r| r.get::<_, bool>(0),
                )?)
            })?;
            anyhow::ensure!(
                installed,
                "install or adopt required service {dependency} first"
            );
        }
    }
    Ok(())
}

fn meets_expectation(expected: &str, actual: &str) -> bool {
    expected == actual || (expected == "installed" && matches!(actual, "running" | "stopped"))
}

async fn resolve_execution(
    state: &AppState,
    package: &AppPackage,
    source_instance: Option<i64>,
) -> Result<(PathBuf, Option<String>)> {
    let (dir, _) = app_paths(state, package, source_instance).map_err(anyhow::Error::msg)?;
    if source_instance.is_none()
        && dir
            == state
                .catalog
                .catalog_dir()
                .join(&package.id)
                .canonicalize()
                .unwrap_or_default()
    {
        let service = state.catalog.clone();
        let id = package.id.clone();
        let (path, key) =
            tokio::task::spawn_blocking(move || service.capture_bundle(&id)).await??;
        return Ok((path, Some(key)));
    }
    Ok((dir, None))
}

/// Returns the final task status (`success` or `failed`) and its output.
#[allow(clippy::too_many_arguments)]
async fn execute_action(
    state: &AppState,
    task_id: i64,
    package: &AppPackage,
    action: &ActionSpec,
    prepared: &PreparedAction,
    extra_env: &BTreeMap<String, String>,
    compose_override: Option<&str>,
    dir: &std::path::Path,
) -> (String, String) {
    let script = dir.join("run.sh");
    let release = if matches!(action.id.as_str(), "install" | "upgrade") {
        match super::manifest::runtime_release(package, dir, &prepared.selected_version) {
            Ok(tag) => tag,
            Err(err) => return ("failed".into(), format!("[armilore] {err:#}\n")),
        }
    } else {
        None
    };

    // Write optional user-edited compose YAML to a private temp file for run.sh.
    let mut temp_compose_path: Option<PathBuf> = None;
    if let Some(yaml) = compose_override
        && !yaml.trim().is_empty()
    {
        let tmp_dir = state.layout.tmp_dir();
        let _ = std::fs::create_dir_all(tmp_dir);
        let p = tmp_dir.join(format!(
            "compose-task-{task_id}-{}.yml",
            uuid::Uuid::new_v4()
        ));
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let written = options.open(&p).and_then(|mut file| {
            use std::io::Write;
            file.write_all(yaml.as_bytes())
        });
        if let Err(err) = written {
            if err.kind() != std::io::ErrorKind::AlreadyExists {
                let _ = std::fs::remove_file(&p);
            }
            return (
                "failed".to_string(),
                format!("[armilore] cannot write custom compose file: {err}\n"),
            );
        }
        temp_compose_path = Some(p);
    }

    let mut command = Command::new("bash");
    command
        .arg(&script)
        .arg(&action.id)
        .current_dir(dir)
        .env("ARMILORE_ROOT", &state.layout.root)
        .env("ARMILORE_DEPLOYMENT", &package.deployment)
        .env("ARMILORE_APP_VERSION", &prepared.selected_version);
    for (key, value) in &prepared.env {
        command.env(key, value);
    }
    for (key, value) in extra_env {
        command.env(key, value);
    }
    command.env_remove("ARMILORE_RELEASE_TAG");
    command.env_remove("ARMILORE_SOURCE_SHA256");
    // The service may be offline while a large snapshot is being written.
    let mut task_timeout = if package.deployment == "standalone"
        && matches!(
            action.id.as_str(),
            "backup" | "restore" | "dump" | "upgrade"
        ) {
        Duration::from_secs(6 * 60 * 60)
    } else {
        TASK_TIMEOUT
    };
    if let Some(release) = release {
        command.env("ARMILORE_RELEASE_TAG", release.tag);
        if let Some(digest) = release.source_sha256 {
            command.env("ARMILORE_SOURCE_SHA256", digest);
            task_timeout = Duration::from_secs(6 * 60 * 60);
        }
    }
    if let Some(ref p) = temp_compose_path {
        command.env("ARMILORE_CUSTOM_COMPOSE_FILE", p);
    }
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    #[cfg(target_os = "linux")]
    command.process_group(0);
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(err) => {
            if let Some(p) = temp_compose_path {
                let _ = std::fs::remove_file(p);
            }
            return (
                "failed".to_string(),
                format!("[armilore] cannot start run.sh: {err}\n"),
            );
        }
    };
    let mut log = TaskOutput::default();
    let input = prepared.stdin.as_deref();
    let private_input = input.is_some() || compose_override.is_some();
    let mut milestone = PrivateProgress::default();
    let mut control = crate::task_recovery::Control::register(task_id);
    let result = tokio::select! {
        biased;
        result=tokio::time::timeout(task_timeout,async {
        use std::io::Error;
        let mut stdout=child.stdout.take().ok_or_else(||Error::other("missing stdout"))?;
        let mut stderr=child.stderr.take().ok_or_else(||Error::other("missing stderr"))?;
        let stdin=child.stdin.take();
        let send=async move {
            if let (Some(text),Some(mut pipe))=(input,stdin){
                pipe.write_all(text.as_bytes()).await?;
                pipe.shutdown().await?;
            }
            Ok::<_,Error>(())
        };
        let receive=async {
            let mut a=[0u8;8192];
            let mut b=[0u8;8192];
            let (mut out,mut err)=(true,true);
            let mut dirty=false;
            let mut tick=tokio::time::interval(Duration::from_millis(750));
            tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            while out||err {
                tokio::select!{
                    n=stdout.read(&mut a),if out=>{
                        let n=n?;out=n>0;
                        if out {
                            if private_input {
                                dirty |= milestone.record(&a[..n]);
                            } else {
                                log.push(&a[..n]);
                                dirty=true;
                            }
                        }
                    },
                    n=stderr.read(&mut b),if err=>{
                        let n=n?;err=n>0;
                        if err && !private_input {log.push(&b[..n]);dirty=true;}
                    },
                    _=tick.tick(),if dirty=>{
                        let text=if private_input { milestone.text() } else { log.text() };
                        if let Err(e)=state.db.with_conn(|c|{
                            c.execute("UPDATE tasks SET output=?1 WHERE id=?2 AND status='running'",params![text,task_id])?;
                            Ok(())
                        }){tracing::warn!("task log {task_id}: {e}");}
                        dirty=false;
                    }
                }
            }
            Ok::<_,Error>(())
        };
        // Keep the process group leader unreaped until the pipes are drained.
        // Cancellation while descendants hold the pipes can still stop the group.
        tokio::try_join!(send,receive)?;
        let status=child.wait().await?;
        Ok::<_,Error>(status)
        })=>Some(result),
        _=control.requested()=>None,
    };
    let requester = control.close();
    let aborted = if !matches!(&result, Some(Ok(Ok(_)))) {
        crate::task_recovery::stop_owned(&mut child).await.is_ok()
    } else {
        false
    };
    if let Some(p) = temp_compose_path {
        let _ = std::fs::remove_file(p);
    }
    // Do not publish untrusted stdout for commands that received secrets, even on error.
    let mut text = if private_input {
        milestone.text()
    } else {
        log.text()
    };
    let status = match result {
        None if aborted => {
            text.push_str(&format!("\n[armilore] Process stopped at the request of {}. Verify the application state before retrying.",requester.as_deref().unwrap_or("administrator")));
            "cancelled"
        }
        None => {
            text.push_str("\n[armilore] Could not verify process termination. Check host state.");
            "interrupted"
        }
        Some(Ok(Ok(exit))) if exit.success() => "success",
        Some(Ok(Ok(exit))) => {
            text.push_str(&format!("\n[armilore] run.sh exited with {exit}"));
            "failed"
        }
        Some(Ok(Err(err))) => {
            text.push_str(&format!("\n[armilore] run.sh failed: {err}"));
            "failed"
        }
        Some(Err(_)) => {
            text.push_str(&format!(
                "\n[armilore] timed out after {} seconds",
                task_timeout.as_secs()
            ));
            "failed"
        }
    };
    (status.to_owned(), text)
}

/// Keep recent diagnostics even if a long-running installer floods its output pipes.
/// Tasks with private stdin only expose predefined lifecycle milestones. Keep a
/// bounded partial line because an async read may split a marker at any byte.
#[derive(Default)]
struct PrivateProgress {
    line: Vec<u8>,
    percent: u8,
}

impl PrivateProgress {
    fn record(&mut self, bytes: &[u8]) -> bool {
        let previous = self.percent;
        for &b in bytes {
            if b != b'\n' {
                if self.line.len() < 32 {
                    self.line.push(b);
                }
                continue;
            }
            let level = match self.line.as_slice() {
                b"[progress] 10" => 10,
                b"[progress] 15" => 15,
                b"[progress] 50" => 50,
                b"[progress] 55" => 55,
                b"[progress] 65" => 65,
                b"[progress] 75" => 75,
                b"[progress] 80" => 80,
                b"[progress] 85" => 85,
                b"[progress] 100" => 100,
                _ => 0,
            };
            self.percent = self.percent.max(level);
            self.line.clear();
        }
        previous != self.percent
    }

    fn text(&self) -> String {
        let mut text =
            "[armilore] Output hidden because the task contains private input.".to_owned();
        if self.percent != 0 {
            text.push_str(&format!("\n[progress] {}", self.percent));
        }
        text
    }
}

#[derive(Default)]
struct TaskOutput {
    bytes: std::collections::VecDeque<u8>,
    truncated: bool,
}
impl TaskOutput {
    fn push(&mut self, data: &[u8]) {
        let overflow = (self.bytes.len() + data.len()).saturating_sub(MAX_TASK_OUTPUT);
        if overflow > 0 {
            self.bytes.drain(..overflow);
            self.truncated = true;
        }
        self.bytes.extend(data);
    }
    fn text(&mut self) -> String {
        let prefix = if self.truncated {
            "[armilore] earlier output truncated\n"
        } else {
            ""
        };
        format!(
            "{prefix}{}",
            String::from_utf8_lossy(self.bytes.make_contiguous())
        )
    }
}
