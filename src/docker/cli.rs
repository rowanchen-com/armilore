//! Bounded CLI output, process ownership and binary file streams.
use super::transfer;
use anyhow::{Context, Result, bail, ensure};
use std::{fs::File, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    process::Command,
};

async fn drain(
    mut stream: impl AsyncRead + Unpin,
    limit: usize,
    latest: bool,
    transfer: Option<&transfer::Transfer<'_>>,
) -> std::io::Result<(String, bool)> {
    let mut data = std::collections::VecDeque::<u8>::new();
    let mut chunk = [0; 8192];
    let mut truncated = false;
    let mut starts_mid_line = false;
    let mut partial = Vec::new();
    loop {
        let n = stream.read(&mut chunk).await?;
        if n == 0 {
            break;
        }
        if let Some(progress) = transfer {
            progress.feed(&mut partial, &chunk[..n]);
        }
        if latest {
            data.extend(&chunk[..n]);
            if data.len() > limit {
                let dropped = data.len() - limit;
                starts_mid_line = data[dropped - 1] != b'\n';
                data.drain(..dropped);
                truncated = true;
            }
        } else {
            let keep = (limit - data.len()).min(n);
            data.extend(&chunk[..keep]);
            truncated |= keep < n;
        }
    }
    // A byte window can begin in a UTF-8 sequence or in the middle of a log record.
    if starts_mid_line
        && let Some(end) = data.iter().position(|&b| b == b'\n')
        && end + 1 < data.len()
    {
        data.drain(..=end);
    }
    Ok((
        String::from_utf8_lossy(data.make_contiguous()).into_owned(),
        truncated,
    ))
}

pub(super) async fn run(args: &[&str], seconds: u64, limit: usize) -> Result<String> {
    run_input(args, seconds, limit, "").await
}

pub(super) async fn run_input(
    args: &[&str],
    seconds: u64,
    limit: usize,
    env_file: &str,
) -> Result<String> {
    Ok(
        execute_cli(Command::new("docker"), args, seconds, limit, env_file, None)
            .await?
            .out
            .trim()
            .to_owned(),
    )
}

pub(super) struct CliOutput {
    pub(super) out: String,
    pub(super) err: String,
    pub(super) truncated: bool,
}

pub(super) async fn execute_cli(
    cmd: Command,
    args: &[&str],
    seconds: u64,
    limit: usize,
    env_file: &str,
    transfer: Option<&transfer::Transfer<'_>>,
) -> Result<CliOutput> {
    execute(cmd, args, seconds, limit, Streams::Text(env_file), transfer).await
}

pub(super) enum Streams<'a> {
    Text(&'a str),
    Archive {
        file: &'a File,
        export: bool,
        total: u64,
        publish: &'a (dyn Fn(String) + Sync),
    },
    /// Build instructions or the embedded installer. Keep the tail for diagnostics.
    Script(&'a str),
}

impl Streams<'_> {
    // Local archive jobs have an idle timeout. Agent RPCs and other commands
    // still have a fixed deadline. Only bytes handed to or from Docker count.
    async fn deadline(&self, seconds: u64, local: bool) {
        use std::io::Seek;
        use tokio::time::{Instant, interval, sleep};
        let limit = Duration::from_secs(seconds);
        let Self::Archive {
            file,
            total,
            publish,
            ..
        } = self
        else {
            return sleep(limit).await;
        };
        let mut file = *file;
        let mut tick = interval(Duration::from_secs(1));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut previous = 0;
        let timer = sleep(limit);
        tokio::pin!(timer);
        loop {
            tokio::select! {
                _ = &mut timer => return,
                _ = tick.tick() => {
                    if let Ok(bytes) = file.stream_position() && bytes > previous {
                        previous = bytes;
                        if local {
                            timer.as_mut().reset(Instant::now() + limit);
                        }
                        publish(if *total == 0 {format!("{bytes} B")} else {format!("{bytes} / {total} B")});
                    }
                }
            }
        }
    }
}

pub(super) async fn execute(
    mut cmd: Command,
    args: &[&str],
    seconds: u64,
    limit: usize,
    streams: Streams<'_>,
    transfer: Option<&transfer::Transfer<'_>>,
) -> Result<CliOutput> {
    let latest = args.first() == Some(&"logs")
        || transfer.is_some()
        || matches!(&streams, Streams::Script(_));
    let script = matches!(&streams, Streams::Script(_));
    let mut input_text = "";
    let mut sensitive = false;
    cmd.args(args)
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    match streams {
        Streams::Archive { file, export, .. } => {
            let stream = Stdio::from(file.try_clone()?);
            if export {
                cmd.stdout(stream);
            } else {
                cmd.stdin(stream);
            }
        }
        Streams::Text(text) | Streams::Script(text) if !text.is_empty() => {
            sensitive = !script;
            input_text = text;
            cmd.stdin(Stdio::piped());
        }
        _ => {}
    }
    // Project interpolation must not pick up panel environment settings.
    if args.first() == Some(&"compose") {
        cmd.env_clear();
        for key in [
            "PATH",
            "HOME",
            "LANG",
            "DOCKER_CONFIG",
            "DOCKER_HOST",
            "DOCKER_CONTEXT",
            "DOCKER_TLS_VERIFY",
            "DOCKER_CERT_PATH",
            "SystemRoot",
        ] {
            if let Some(value) = std::env::var_os(key) {
                cmd.env(key, value);
            }
        }
    }
    cmd.process_group(0);
    let mut stop = crate::tasks::DOCKER_TASK
        .try_with(|id| crate::tasks::Control::register(*id))
        .ok()
        .transpose()?;
    let mut child = cmd.spawn().context("cannot start Docker CLI")?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take().context("Docker stderr unavailable")?;
    let stdin = child.stdin.take();
    enum Outcome<T> {
        Done(std::io::Result<T>),
        TimedOut,
        Cancelled,
    }
    let local = stop.is_some();
    let result = tokio::select! {
        biased;
        outcome=async {
            tokio::try_join!(
                child.wait(),
                async { match stdout {Some(pipe)=>drain(pipe,limit,latest,transfer).await,None=>Ok((String::new(),false))} },
                drain(stderr, if latest { limit } else { limit.min(256 * 1024) }, latest,transfer),
                async move {
                    if let Some(mut input) = stdin {
                        input.write_all(input_text.as_bytes()).await?;
                    }
                    Ok::<(), std::io::Error>(())
                }
            )
        }=>Outcome::Done(outcome),
        _=streams.deadline(seconds,local)=>Outcome::TimedOut,
        _=async{
            match stop.as_mut(){
                Some(control)=>control.requested().await,
                None=>std::future::pending::<()>().await,
            }
        }=>Outcome::Cancelled,
    };
    drop(stop);
    let (status, (out, cut), (err, err_cut), ()) = match result {
        Outcome::Done(Ok(out)) => out,
        Outcome::Done(Err(err)) => {
            let _ = crate::tasks::stop_owned(&mut child).await;
            return Err(err.into());
        }
        Outcome::Cancelled => {
            crate::tasks::stop_owned(&mut child).await?;
            return Err(crate::tasks::Cancelled.into());
        }
        Outcome::TimedOut => {
            let _ = crate::tasks::stop_owned(&mut child).await;
            bail!("Docker timeout; refresh the resource before retrying");
        }
    };
    if !status.success() {
        ensure!(
            !sensitive,
            "docker run failed ({status}); check image, ports, environment and container name"
        );
        bail!(
            "Docker {status}: {}",
            if err.trim().is_empty() {
                out.trim()
            } else {
                err.trim()
            }
        );
    }
    if !latest && seconds <= 30 {
        ensure!(!cut, "Docker response too large");
    }
    Ok(CliOutput {
        out,
        err,
        truncated: cut || err_cut,
    })
}
