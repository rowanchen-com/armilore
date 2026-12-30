//! Transient Git worker. Its resolver, user, home and configuration are independent
//! of the operator's shell. Git never runs in a panel or website directory.
use crate::ops;
use anyhow::{Context, Result, ensure};
use std::{
    fs,
    net::IpAddr,
    path::{Path, PathBuf},
};
use tokio::process::Command;

// Fixed program, no interpolation. All remote values are positional arguments.
// The private Git database stays outside the exported directory.
const EXPORT: &str = r#"cd "$4"
git init --quiet --template= --object-format="$5" .
git fetch --quiet --no-tags --no-recurse-submodules --depth=1 -- "$1" "refs/heads/$2"
actual=$(git rev-parse --verify 'FETCH_HEAD^{commit}')
if [ "$actual" != "$3" ]; then echo changed; exit 0; fi
tree=FETCH_HEAD
if [ "$6" != . ]; then
    tree="FETCH_HEAD:$6"
    if [ "$(git cat-file -t "$tree" 2>/dev/null)" != tree ]; then echo missing; exit 0; fi
fi
git read-tree "$tree"
git ls-files --stage > index-modes
if grep -Eq '^(120000|160000) ' index-modes; then echo unsupported; exit 0; fi
mkdir export
git checkout-index --all --prefix=export/
echo "$actual"
"#;

pub(super) struct Session {
    name: String,
    resolver: PathBuf,
    cache: PathBuf,
}

impl Session {
    pub fn id(&self) -> &str {
        &self.name
    }

    pub fn new(host: &str, address: IpAddr) -> Result<Self> {
        ensure!(
            Path::new("/usr/bin/git").is_file(),
            "Git is not installed on this host"
        );
        let name = format!(
            "ar-src-{}",
            &uuid::Uuid::new_v4().simple().to_string()[..24]
        );
        let resolver = Path::new("/run").join(&name);
        let cache = Path::new("/var/cache/private").join(&name);
        let link = Path::new("/var/cache").join(&name);
        ensure!(
            !cache.try_exists()? && !link.is_symlink() && !link.try_exists()?,
            "Git staging path is occupied"
        );
        fs::create_dir(&resolver)?;
        let session = Self {
            name,
            resolver,
            cache,
        };
        fs::set_permissions(
            &session.resolver,
            std::os::unix::fs::PermissionsExt::from_mode(0o700),
        )?;
        // Also works on hosts whose Git predates http.curloptResolve.
        for (file, text) in [
            ("hosts", format!("127.0.0.1 localhost\n{address} {host}\n")),
            (
                "nsswitch.conf",
                "passwd: files systemd\ngroup: files systemd\nhosts: files\n".into(),
            ),
        ] {
            let path = session.resolver.join(file);
            fs::write(&path, text)?;
            fs::set_permissions(&path, std::os::unix::fs::PermissionsExt::from_mode(0o644))?;
        }
        Ok(session)
    }

    pub fn export(&self) -> PathBuf {
        self.cache.join("export")
    }

    pub async fn lookup(&self, url: &str, reference: &str) -> Result<String> {
        let mut command = self.command(15, false);
        command.args([
            "/usr/bin/git",
            "ls-remote",
            "--exit-code",
            "--refs",
            "--",
            url,
            reference,
        ]);
        ops::bounded_output(&mut command, 22)
            .await
            .context("cannot read this public Git branch")
    }

    pub async fn checkout(
        &self,
        revision: &super::Revision,
        control: &mut crate::tasks::Control,
    ) -> Result<()> {
        let mut command = self.command(180, true);
        let cache = format!("/var/cache/{}", self.name);
        // systemd expands the command line before /bin/sh receives its program.
        let program = EXPORT.replace('$', "$$");
        command.args([
            "/bin/sh",
            "-eu",
            "-c",
            &program,
            "armilore-export",
            &revision.url,
            &revision.branch,
            &revision.commit,
            &cache,
            if revision.commit.len() == 64 {
                "sha256"
            } else {
                "sha1"
            },
            if revision.subdirectory.is_empty() {
                "."
            } else {
                &revision.subdirectory
            },
        ]);
        let fetch = ops::bounded_output(&mut command, 190);
        tokio::pin!(fetch);
        let output = tokio::select! {
            biased;
            result = &mut fetch => result.context("could not fetch the Git release")?,
            _ = control.requested() => {
                // Stopping systemd-run alone leaves the transient worker alive.
                let unit = format!("{}.service", self.name);
                let _ = crate::host::run_host("systemctl", &["stop","--",&unit]).await;
                let _ = fetch.await;
                return Err(crate::tasks::Cancelled.into());
            }
        };
        match output.as_str() {
            "changed" => anyhow::bail!("Git branch changed, review the new commit"),
            "missing" => anyhow::bail!("repository subdirectory not found"),
            "unsupported" => anyhow::bail!("Git links require a prepared local directory"),
            value if value == revision.commit => Ok(()),
            _ => anyhow::bail!("invalid Git checkout response"),
        }
    }

    fn command(&self, seconds: u64, export: bool) -> Command {
        let mut cmd = Command::new("/usr/bin/systemd-run");
        cmd.env_clear()
            .env("PATH", "/usr/bin:/bin")
            .args([
                "--quiet",
                "--pipe",
                "--wait",
                "--collect",
                "--service-type=exec",
                "--property=DynamicUser=yes",
                "--property=ProtectHome=yes",
                "--property=PrivateTmp=yes",
                "--property=PrivateDevices=yes",
                "--property=NoNewPrivileges=yes",
                "--property=TimeoutStopSec=5",
            ])
            .arg(format!("--unit={}", self.name))
            .arg(format!("--description=Armilore Git {}", self.name))
            .arg(format!("--property=RuntimeMaxSec={seconds}"));
        cmd.arg(format!(
            "--property=BindReadOnlyPaths={0}/hosts:/etc/hosts {0}/nsswitch.conf:/etc/nsswitch.conf",
            self.resolver.display()
        ));
        if export {
            cmd.arg(format!("--property=CacheDirectory={}", self.name));
        }
        cmd.args([
            "--",
            "/usr/bin/env",
            "-i",
            "PATH=/usr/bin:/bin",
            "LANG=C",
            "HOME=/nonexistent",
            "GIT_CONFIG_GLOBAL=/dev/null",
            "GIT_CONFIG_NOSYSTEM=1",
            "GIT_TERMINAL_PROMPT=0",
            "GIT_ALLOW_PROTOCOL=https",
            "GIT_CONFIG_COUNT=3",
            "GIT_CONFIG_KEY_0=http.followRedirects",
            "GIT_CONFIG_VALUE_0=false",
            "GIT_CONFIG_KEY_1=core.hooksPath",
            "GIT_CONFIG_VALUE_1=/dev/null",
            "GIT_CONFIG_KEY_2=fetch.fsckObjects",
            "GIT_CONFIG_VALUE_2=true",
        ]);
        cmd
    }
}

/// Never accept filesystem paths or an arbitrary systemd unit from a journal.
pub(super) async fn retire(name: &str) -> Result<()> {
    let token = name.strip_prefix("ar-src-").context("invalid Git worker")?;
    ensure!(
        token.len() == 24 && token.bytes().all(|c| c.is_ascii_hexdigit()),
        "invalid Git worker"
    );
    let unit = format!("{name}.service");
    let (_, details) = crate::host::run_host(
        "systemctl",
        &[
            "show",
            "--property=LoadState,ActiveState,Transient,Description",
            "--",
            &unit,
        ],
    )
    .await?;
    if !details.lines().any(|line| line == "LoadState=not-found") {
        ensure!(
            details.lines().any(|line| line == "Transient=yes")
                && details
                    .lines()
                    .any(|line| line.strip_prefix("Description=Armilore Git ") == Some(name)),
            "cannot verify interrupted Git worker"
        );
        if !details
            .lines()
            .any(|line| matches!(line, "ActiveState=inactive" | "ActiveState=failed"))
        {
            crate::host::checked_host("systemctl", &["stop", "--", &unit]).await?;
        }
    }
    let name = name.to_owned();
    tokio::task::spawn_blocking(move || cleanup(&name)).await?
}

fn cleanup(name: &str) -> Result<()> {
    let link = Path::new("/var/cache").join(name);
    let private = Path::new("/var/cache/private").join(name);
    if link.is_symlink() {
        ensure!(
            fs::canonicalize(&link)? == private.canonicalize()?,
            "Git cache link changed"
        );
        fs::remove_file(&link)?;
    }
    for dir in [Path::new("/run").join(name), private] {
        if dir.try_exists()? {
            ensure!(
                dir.symlink_metadata()?.is_dir(),
                "invalid Git temporary directory"
            );
            ops::mounts::verify(&dir.canonicalize()?, false, &[])?;
            fs::remove_dir_all(dir)?;
        }
    }
    Ok(())
}

impl Drop for Session {
    fn drop(&mut self) {
        if let Err(err) = cleanup(&self.name) {
            tracing::warn!("remove Git staging cache {}: {err}", self.name);
        }
    }
}
