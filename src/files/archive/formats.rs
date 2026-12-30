//! One server-owned list for the file manager and task worker.
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Command,
};

#[derive(Clone, Copy)]
pub(in crate::files) struct Format {
    pub suffix: &'static str,
    tool: &'static str,
    flags: &'static [&'static str],
    codec: Option<&'static str>,
}

const fn tar(
    suffix: &'static str,
    flags: &'static [&'static str],
    codec: Option<&'static str>,
) -> Format {
    Format {
        suffix,
        tool: "tar",
        flags,
        codec,
    }
}

const BSDTAR: &str = "bsdtar";

const FORMATS: &[Format] = &[
    tar("tar.gz", &["-czf", "-"], Some("gzip")),
    Format {
        suffix: "zip",
        tool: BSDTAR,
        flags: &["--format", "zip", "-cf", "-"],
        codec: None,
    },
    Format {
        suffix: "zip",
        tool: "zip",
        flags: &["-rqy", "-nw", "-MM", "-"],
        codec: None,
    },
    tar("tar", &["-cf", "-"], None),
    tar("tgz", &["-czf", "-"], Some("gzip")),
    tar("tar.bz2", &["-cjf", "-"], Some("bzip2")),
    tar("tar.xz", &["-cJf", "-"], Some("xz")),
    tar("tar.zst", &["--zstd", "-cf", "-"], Some("zstd")),
    Format {
        suffix: "7z",
        tool: BSDTAR,
        flags: &["--format", "7zip", "-cf", "-"],
        codec: None,
    },
    Format {
        suffix: "gz",
        tool: "gzip",
        flags: &["-c", "--"],
        codec: None,
    },
];

fn installed(tool: &str) -> bool {
    env::var_os("PATH").is_some_and(|paths| {
        env::split_paths(&paths)
            .filter(|dir| dir.is_absolute())
            .any(|dir| {
                let path = dir.join(format!("{tool}{}", env::consts::EXE_SUFFIX));
                let Ok(meta) = fs::metadata(path) else {
                    return false;
                };
                {
                    use std::os::unix::fs::PermissionsExt;
                    if meta.permissions().mode() & 0o111 == 0 {
                        return false;
                    }
                }
                meta.is_file()
            })
    })
}

pub(in crate::files) fn available() -> Vec<Format> {
    let mut result = Vec::new();
    let mut tools = std::collections::HashMap::new();
    let mut has = |tool: &'static str| *tools.entry(tool).or_insert_with(|| installed(tool));
    for format in FORMATS {
        if has(format.tool)
            && format.codec.is_none_or(&mut has)
            && !result.iter().any(|f: &Format| f.suffix == format.suffix)
        {
            result.push(*format);
        }
    }
    result
}

pub(in crate::files) fn lookup(suffix: &str) -> anyhow::Result<Format> {
    available()
        .into_iter()
        .find(|format| format.suffix == suffix)
        .ok_or_else(|| anyhow::anyhow!("archive format unavailable on this server"))
}

pub(super) fn reader(lower: &str) -> anyhow::Result<&'static str> {
    if lower.ends_with(".zip") || lower.ends_with(".7z") {
        anyhow::ensure!(
            installed(BSDTAR),
            "ZIP and 7z extraction requires bsdtar (libarchive)"
        );
        return Ok(BSDTAR);
    }
    anyhow::ensure!(
        FORMATS
            .iter()
            .any(|f| f.tool == "tar" && lower.ends_with(&format!(".{}", f.suffix))),
        "unsupported archive format"
    );
    Ok("tar")
}

impl Format {
    /// Prefix every operand with "./" so a filename cannot become an option.
    pub(in crate::files) fn command(self, parent: &Path, names: &[PathBuf]) -> Command {
        let mut cmd = Command::new(self.tool);
        cmd.args(self.flags);
        if !matches!(self.tool, "zip" | "gzip") {
            cmd.args([
                "--exclude=.armilore-upload-*",
                "--exclude=.armilore-stage-*",
                "--",
            ]);
        }
        cmd.current_dir(parent)
            .env_remove("TAR_OPTIONS")
            .env_remove("ZIPOPT")
            .env_remove("ZIP")
            .args(names.iter().map(|n| Path::new(".").join(n)));
        if self.tool == "zip" {
            cmd.args(["-x", "*/.armilore-upload-*", "*/.armilore-stage-*"]);
        }
        cmd
    }
}
