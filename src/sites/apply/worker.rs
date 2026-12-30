//! Read the effective Nginx worker group from the same validated configuration
//! dump as the site include check. Never log or retain the expanded config.
use std::path::Path;
use tokio::process::Command;

#[derive(Default)]
pub(super) struct Group {
    name: Option<String>,
    directive: Vec<u8>,
    depth: usize,
    quote: Option<u8>,
    comment: bool,
    escape: bool,
}

impl Group {
    /// Nginx directives can span lines or share one line. Ignore block contents,
    /// quoted delimiters and comments even at a read-buffer boundary.
    pub(super) fn observe(&mut self, bytes: &[u8]) -> Result<(), String> {
        for &byte in bytes {
            if self.comment {
                if byte != b'\n' {
                    continue;
                }
                self.comment = false;
            }
            if self.escape {
                self.escape = false;
            } else if byte == b'\\' {
                self.escape = true;
                continue;
            }
            if let Some(q) = self.quote {
                if byte == q {
                    self.quote = None;
                    continue;
                }
            } else {
                match byte {
                    b'#' => {
                        self.comment = true;
                        continue;
                    }
                    b'"' | b'\'' => {
                        self.quote = Some(byte);
                        continue;
                    }
                    b'{' => {
                        self.depth += 1;
                        self.directive.clear();
                        continue;
                    }
                    b'}' => {
                        self.depth = self.depth.saturating_sub(1);
                        self.directive.clear();
                        continue;
                    }
                    b';' => {
                        self.finish()?;
                        self.directive.clear();
                        continue;
                    }
                    _ => {}
                }
            }
            if self.depth == 0
                && self.directive.len() <= 1024
                && (!self.directive.is_empty() || !byte.is_ascii_whitespace())
            {
                self.directive.push(byte);
            }
        }
        Ok(())
    }

    fn finish(&mut self) -> Result<(), String> {
        let mut words = self
            .directive
            .split(u8::is_ascii_whitespace)
            .filter(|s| !s.is_empty());
        if words.next() != Some(b"user".as_slice()) {
            return Ok(());
        }
        let user = words.next().ok_or("missing Nginx worker user")?;
        let group = words.next().unwrap_or(user);
        if self.name.is_some() || words.next().is_some() || self.directive.len() > 1024 {
            return Err("cannot determine a unique Nginx worker group".into());
        }
        self.name = Some(
            std::str::from_utf8(group)
                .map_err(|_| "invalid Nginx group")?
                .to_owned(),
        );
        Ok(())
    }

    pub(super) async fn resolve(self, bin: &Path) -> Result<u32, String> {
        let name = match self.name {
            Some(name) => name,
            None => compiled_group(bin).await?,
        };
        if name.is_empty()
            || name.starts_with('-')
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-' | b'$'))
        {
            return Err("unsupported Nginx worker group name".into());
        }
        // Follow the host's NSS order. Minimal images may only have /etc/group.
        let lookup = |text: &str| {
            text.lines().find_map(|line| {
                let mut fields = line.split(':');
                if fields.next() != Some(name.as_str()) {
                    return None;
                }
                fields.nth(1)?.parse::<u32>().ok()
            })
        };
        let mut getent = Command::new("getent");
        let entry = getent
            .env_clear()
            .env(
                "PATH",
                "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
            )
            .env("HOME", "/root")
            .env("LANG", "C.UTF-8")
            .env("LC_ALL", "C.UTF-8")
            .arg("group")
            .arg(&name)
            .kill_on_drop(true)
            .output()
            .await;
        match entry {
            Ok(v) if v.status.success() => lookup(&String::from_utf8_lossy(&v.stdout)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                std::fs::read_to_string("/etc/group")
                    .ok()
                    .and_then(|groups| lookup(&groups))
            }
            _ => None,
        }
        .ok_or_else(|| format!("cannot resolve Nginx worker group {name}"))
    }
}

async fn compiled_group(bin: &Path) -> Result<String, String> {
    let mut command = Command::new(bin);
    let output = command
        .env_clear()
        .env(
            "PATH",
            "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        )
        .env("HOME", "/root")
        .env("LANG", "C.UTF-8")
        .env("LC_ALL", "C.UTF-8")
        .arg("-V")
        .kill_on_drop(true)
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err("cannot read Nginx build options".into());
    }
    let flags = String::from_utf8_lossy(&output.stderr);
    let option = |key: &str| {
        flags
            .split_ascii_whitespace()
            .find_map(|token| token.trim_matches(['\'', '"']).strip_prefix(key))
    };
    Ok(option("--group=")
        .or_else(|| option("--user="))
        .unwrap_or("nobody")
        .to_owned())
}
