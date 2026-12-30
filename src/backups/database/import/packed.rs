//! Read one database file from a distribution archive. No archive member
//! is opened by name or extracted into a server directory.
use super::{input::spool, stream::Format};
use crate::tasks::{self, Control};
use anyhow::{Context, Result, ensure};
use std::{fs::File, io::Seek, path::PathBuf, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWrite, AsyncWriteExt},
    process::Command,
};

pub(super) enum InputFormat {
    Direct(Format),
    Archive(&'static str),
    Filter(&'static str),
}

fn require(tool: &str) -> Result<()> {
    ensure!(
        std::env::var_os("PATH")
            .is_some_and(|paths| std::env::split_paths(&paths).any(|d| d.join(tool).is_file())),
        "this import format requires {tool} on the server"
    );
    Ok(())
}

impl InputFormat {
    pub fn detect(name: &str, postgres: bool) -> Result<Self> {
        let name = name.to_ascii_lowercase();
        let format = if name.ends_with(".zip") || name.ends_with(".7z") {
            Self::Archive("bsdtar")
        } else if name.ends_with(".tar") || name.ends_with(".tgz") || name.ends_with(".tar.gz") {
            Self::Archive("tar")
        } else if let Some((ext, tool)) = [(".xz", "xz"), (".bz2", "bzip2"), (".zst", "zstd")]
            .into_iter()
            .find(|(ext, _)| name.ends_with(*ext))
        {
            require(tool)?;
            if name.strip_suffix(ext).is_some_and(|v| v.ends_with(".tar")) {
                Self::Archive("tar")
            } else {
                Self::Filter(tool)
            }
        } else {
            Self::Direct(Format::detect(&name, postgres)?)
        };
        if let Self::Archive(tool) = &format {
            require(tool)?
        }
        Ok(format)
    }

    pub async fn open(
        self,
        mut file: File,
        dir: PathBuf,
        postgres: bool,
        control: &mut Control,
    ) -> Result<(File, Format)> {
        let (tool, flags, format) = match self {
            Self::Direct(format) => return Ok((file, format)),
            Self::Filter(tool) => (tool, &["-dc"][..], Format::Sql),
            Self::Archive(tool) => {
                let mut listing = Vec::new();
                unpack(
                    &mut file,
                    tool,
                    &["-tvf", "/proc/self/fd/0"],
                    &mut listing,
                    128 * 1024,
                    control,
                )
                .await?;
                let list = String::from_utf8_lossy(&listing);
                let mut contents = None;
                for line in list.lines() {
                    crate::files::validate_tar_verbose_line(line)?;
                    if line.starts_with('-') {
                        ensure!(
                            contents.is_none(),
                            "select an archive containing only one database file"
                        );
                        contents = Some(Format::detect(line, postgres)?);
                    }
                }
                (
                    tool,
                    &["-xOf", "/proc/self/fd/0"][..],
                    contents.context("archive contains no database file")?,
                )
            }
        };
        let (output, limit) = tokio::task::spawn_blocking(move || spool(&dir, 1)).await??;
        let mut output = tokio::fs::File::from_std(output);
        unpack(&mut file, tool, flags, &mut output, limit, control).await?;
        Ok((output.into_std().await, format))
    }
}

async fn unpack(
    file: &mut File,
    tool: &str,
    args: &[&str],
    sink: &mut (impl AsyncWrite + Unpin),
    limit: u64,
    control: &mut Control,
) -> Result<()> {
    file.rewind()?;
    let mut command = Command::new(tool);
    command
        .args(args)
        .env("LC_ALL", "C")
        .env_remove("TAR_OPTIONS")
        .stdin(Stdio::from(file.try_clone()?));
    capture(
        command,
        tool,
        sink,
        limit,
        control,
        "cannot read archive, check the format and encryption",
    )
    .await
}

// Unpackers and database exporters share the same output limit, deadline
// and process-group cancellation. Never forward raw client errors to logs.
pub(super) async fn capture(
    mut command: Command,
    tool: &str,
    sink: &mut (impl AsyncWrite + Unpin),
    limit: u64,
    control: &mut Control,
    failure: &str,
) -> Result<()> {
    command
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    command.process_group(0);
    let mut child = command
        .spawn()
        .with_context(|| format!("cannot start {tool}"))?;
    let pipe = child.stdout.take().context("no reader output")?;
    let drain = async {
        let mut reader = pipe.take(limit.saturating_add(1));
        let n = tokio::io::copy(&mut reader, sink).await?;
        ensure!(
            n <= limit,
            "archive or export exceeds available staging space"
        );
        sink.flush().await?;
        ensure!(child.wait().await?.success(), "{tool}: {failure}");
        Ok(())
    };
    let result = tokio::select! {
        _=control.requested()=>Err(tasks::Cancelled.into()),
        result=tokio::time::timeout(Duration::from_secs(3*3600),drain)=>match result{
            Ok(result)=>result,
            Err(_)=>Err(anyhow::anyhow!("{tool} timed out")),
        },
    };
    if result.is_err() && child.id().is_some() {
        let _ = tasks::stop_owned(&mut child).await;
    }
    result
}
