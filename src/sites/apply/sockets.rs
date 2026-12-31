//! A successful reload command only confirms delivery of the signal. Check
//! socket ownership before provisioning and again before committing a site.
use super::{NginxPaths, SiteOptions};
use crate::sites::nginx::listeners::Plan;
use anyhow::{Context, Result, ensure};
use std::{
    collections::{BTreeSet, HashSet},
    fs,
    io::{BufRead, BufReader},
    os::unix::fs::MetadataExt,
    path::PathBuf,
    time::Duration,
};

#[derive(Clone)]
pub(super) struct Listeners {
    tcp: BTreeSet<u16>,
    udp: BTreeSet<u16>,
    ipv6: bool,
}

impl Listeners {
    pub(super) fn for_site(opts: &SiteOptions, site_type: &str) -> Result<Option<Self>> {
        if site_type == "stream" {
            let ports = opts.stream_ports.iter().copied().collect();
            let (tcp, udp) = if opts.stream_udp {
                (BTreeSet::new(), ports)
            } else {
                (ports, BTreeSet::new())
            };
            return Ok(Some(Self {
                tcp,
                udp,
                ipv6: opts.stream_ipv6,
            }));
        }
        if opts.bindings.is_empty() && !opts.ssl_policy.http3 {
            return Ok(None);
        }
        let plan = Plan::from_options(opts)?;
        Ok(Some(Self {
            tcp: plan.ports().collect(),
            udp: plan.quic(opts).collect(),
            ipv6: opts.ipv6,
        }))
    }

    pub(super) async fn check(&self, paths: &NginxPaths, after_reload: bool) -> Result<(), String> {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        loop {
            let ports = self.clone();
            let paths = paths.clone();
            let missing = tokio::task::spawn_blocking(move || ports.probe(&paths))
                .await
                .map_err(|e| e.to_string())?
                .map_err(|e| format!("cannot verify web listeners: {e:#}"))?;
            let Some((family, protocol, port)) = missing else {
                return Ok(());
            };
            if !after_reload {
                return Ok(());
            }
            if tokio::time::Instant::now() >= deadline {
                return Err(format!(
                    "web server did not bind {family} {protocol} port {port} after reload"
                ));
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    fn probe(&self, paths: &NginxPaths) -> Result<Option<(&'static str, &'static str, u16)>> {
        let pid = fs::read_to_string(paths.home.join("run/nginx.pid"))
            .context("cannot read the managed Nginx PID")?
            .trim()
            .parse::<u32>()?;
        let proc = PathBuf::from(format!("/proc/{pid}"));
        let exe = fs::metadata(proc.join("exe"))?;
        let expected = fs::metadata(&paths.bin)?;
        ensure!(
            (exe.dev(), exe.ino()) == (expected.dev(), expected.ino()),
            "web server PID does not match the selected installation"
        );
        // A reload can open new sockets while we read /proc. Collect the
        // listeners first so the FD snapshot includes those new sockets.
        let mut listeners = Vec::new();
        let mut missing = None;
        for (ports, table, listen_state) in [(&self.tcp, "tcp", "0A"), (&self.udp, "udp", "07")] {
            if ports.is_empty() {
                continue;
            }
            for (family, path) in [
                ("IPv4", format!("/proc/net/{table}")),
                ("IPv6", format!("/proc/net/{table}6")),
            ] {
                let file = match fs::File::open(path) {
                    Err(e)
                        if family == "IPv6"
                            && !self.ipv6
                            && e.kind() == std::io::ErrorKind::NotFound =>
                    {
                        continue;
                    }
                    other => other?,
                };
                let mut pending = ports.clone();
                for line in BufReader::new(file).lines().skip(1) {
                    let line = line?;
                    let mut fields = line.split_ascii_whitespace();
                    let address = fields.nth(1).context("missing socket address")?;
                    // Linux lists listening sockets before established connections.
                    if fields.nth(1) != Some(listen_state) {
                        if table == "udp" {
                            continue;
                        }
                        break;
                    }
                    let (ip, raw) = address.split_once(':').context("invalid socket address")?;
                    let port = u16::from_str_radix(raw, 16)?;
                    if !ports.contains(&port) {
                        continue;
                    }
                    // Queue sizes and timer data each occupy one colon-separated column.
                    let inode = fields.nth(5).context("missing socket inode")?;
                    listeners.push((family, port, PathBuf::from(format!("socket:[{inode}]"))));
                    if ip.bytes().all(|b| b == b'0') {
                        pending.remove(&port);
                    }
                }
                if (family == "IPv4" || self.ipv6)
                    && let Some(&port) = pending.first()
                {
                    missing = Some((family, table, port));
                }
            }
        }
        let owned: HashSet<PathBuf> = fs::read_dir(proc.join("fd"))?
            .filter_map(|fd| fs::read_link(fd.ok()?.path()).ok())
            .collect();
        for (family, port, socket) in listeners {
            ensure!(
                owned.contains(&socket),
                "{family} port {port} is in use by another service"
            );
        }
        Ok(missing)
    }
}
