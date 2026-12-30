//! Live process ownership, cancellation requests and process-group shutdown.
use anyhow::{Result, ensure};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use tokio::sync::oneshot;

struct Entry {
    signal: Option<oneshot::Sender<()>>,
    actor: Option<String>,
}
static LIVE: LazyLock<Mutex<HashMap<i64, Entry>>> = LazyLock::new(Default::default);

/// Only the live owner of a process can acknowledge cancellation. Keep the
/// database row running until the worker has stopped and released its pipes.
pub struct Control {
    id: Option<i64>,
    rx: oneshot::Receiver<()>,
}
impl Control {
    pub fn register(id: i64) -> Result<Self> {
        let (signal, rx) = oneshot::channel();
        let mut live = LIVE.lock().unwrap_or_else(|e| e.into_inner());
        ensure!(
            !live.contains_key(&id),
            "task already has an active process"
        );
        live.insert(
            id,
            Entry {
                signal: Some(signal),
                actor: None,
            },
        );
        Ok(Self { id: Some(id), rx })
    }
    pub async fn requested(&mut self) {
        let _ = (&mut self.rx).await;
    }
    pub fn close(&mut self) -> Option<String> {
        let id = self.id.take()?;
        LIVE.lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&id)
            .and_then(|entry| entry.actor)
    }
}
impl Drop for Control {
    fn drop(&mut self) {
        self.close();
    }
}
#[derive(Debug)]
pub(crate) struct Cancelled;
impl std::fmt::Display for Cancelled {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "process stopped by administrator; verify state before retrying"
        )
    }
}
impl std::error::Error for Cancelled {}

tokio::task_local! {pub(crate) static DOCKER_TASK:i64;}

pub(crate) async fn stop_owned(child: &mut tokio::process::Child) -> Result<()> {
    let Some(pid) = child.id() else {
        anyhow::bail!("process already exited")
    };
    {
        ensure!(pid > 1 && pid <= i32::MAX as u32, "invalid process group");
        // Only this worker waits on the process. The unreaped group leader
        // reserves the identifier until after the final signal.
        unsafe {
            libc::kill(-(pid as i32), libc::SIGTERM);
        }
        tokio::time::sleep(std::time::Duration::from_millis(650)).await;
        unsafe {
            libc::kill(-(pid as i32), libc::SIGKILL);
        }
    }
    child.wait().await?;
    Ok(())
}

pub(crate) fn wait_export(
    child: &mut std::process::Child,
    control: Option<Control>,
) -> Result<std::process::ExitStatus> {
    let Some(mut control) = control else {
        return Ok(child.wait()?);
    };
    loop {
        if let Some(exit) = child.try_wait()? {
            return Ok(exit);
        }
        if control.rx.try_recv().is_ok() {
            {
                let pid = child.id();
                ensure!(pid > 1 && pid <= i32::MAX as u32, "invalid process group");
                // The export has its own process group. Do not signal the database server.
                unsafe {
                    libc::kill(-(pid as i32), libc::SIGTERM);
                }
                std::thread::sleep(std::time::Duration::from_millis(400));
                unsafe {
                    libc::kill(-(pid as i32), libc::SIGKILL);
                }
            }
            child.wait()?;
            return Err(Cancelled.into());
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

pub fn flags(id: i64) -> (bool, bool) {
    LIVE.lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&id)
        .map(|e| (e.signal.is_some(), e.actor.is_some()))
        .unwrap_or_default()
}

pub fn request_cancel(id: i64, actor: &str) -> Result<()> {
    let mut map = LIVE.lock().unwrap_or_else(|e| e.into_inner());
    let entry = map
        .get_mut(&id)
        .ok_or_else(|| anyhow::anyhow!("task has no active cancellable process"))?;
    if let Some(signal) = entry.signal.take() {
        signal
            .send(())
            .map_err(|_| anyhow::anyhow!("task already finished"))?;
        entry.actor = Some(actor.to_owned());
    }
    Ok(())
}
