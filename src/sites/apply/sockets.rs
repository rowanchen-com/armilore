//! A successful reload command only confirms delivery of the signal. Check
//! socket ownership before provisioning and again before committing a site.
use super::{SiteOptions, runtime::NginxRuntime};
use crate::sites::nginx::listeners::Plan;
use anyhow::{Context, Result, ensure};
use std::{
    collections::{BTreeSet, HashSet},
    fs,
    io::{BufRead, BufReader},
    net::{IpAddr, Ipv4Addr},
    os::unix::fs::OpenOptionsExt,
    path::PathBuf,
    time::Duration,
};

#[derive(Clone)]
pub(super) struct Listeners {
    tcp: BTreeSet<u16>,
    udp: BTreeSet<u16>,
    ipv6: bool,
    address: Option<String>,
}

// Linux prints the local address as native-endian 32-bit words in /proc/net.
fn proc_address(address: IpAddr) -> String {
    match address {
        IpAddr::V4(ip) => format!("{:08X}", u32::from_ne_bytes(ip.octets())),
        IpAddr::V6(ip) => ip
            .octets()
            .as_chunks::<4>()
            .0
            .iter()
            .map(|word| format!("{:08X}", u32::from_ne_bytes(*word)))
            .collect(),
    }
}

impl Listeners {
    pub(super) fn for_site(
        opts: &SiteOptions,
        site_type: &str,
        engine: crate::catalog::web::Listeners,
    ) -> Result<Option<Self>> {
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
                address: None,
            }));
        }
        let plan = Plan::for_engine(opts, engine)?;
        let wildcard = engine.bind_host == Ipv4Addr::UNSPECIFIED;
        Ok(Some(Self {
            tcp: plan.ports().collect(),
            udp: plan.quic(opts).collect(),
            ipv6: engine.bind_host.is_ipv6() || (wildcard && opts.ipv6),
            address: (!wildcard).then(|| proc_address(engine.bind_host)),
        }))
    }

    pub(super) async fn check(
        &self,
        runtime: &NginxRuntime,
        after_reload: bool,
    ) -> Result<(), String> {
        #[cfg(test)]
        if super::TEST_DOCKER.try_with(|_| ()).is_ok() {
            return Ok(());
        }
        // A pidfile inside a container uses its own PID namespace.
        let mut command = tokio::process::Command::new("docker");
        command.args([
            "container",
            "inspect",
            "--format",
            "{{.State.Pid}}|{{.HostConfig.NetworkMode}}",
            &runtime.container_id,
        ]);
        let info = crate::ops::bounded_output(&mut command, 4)
            .await
            .map_err(|e| e.to_string())?;
        let pid = info
            .trim()
            .strip_suffix("|host")
            .and_then(|v| v.parse::<u32>().ok())
            .filter(|v| *v > 1)
            .ok_or("missing web container process or invalid network mode")?;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        loop {
            let ports = self.clone();
            let missing = tokio::task::spawn_blocking(move || ports.probe(pid))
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

    fn probe(&self, pid: u32) -> Result<Option<(&'static str, &'static str, u16)>> {
        let proc = PathBuf::from(format!("/proc/{pid}"));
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
                if self
                    .address
                    .as_ref()
                    .is_some_and(|expected| (expected.len() == 32) != (family == "IPv6"))
                {
                    continue;
                }
                let file = match fs::OpenOptions::new()
                    .read(true)
                    .custom_flags(libc::O_NOFOLLOW)
                    .open(path)
                {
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
                    let wildcard = ip.bytes().all(|b| b == b'0');
                    let matches = self
                        .address
                        .as_deref()
                        .map_or(wildcard, |expected| expected.eq_ignore_ascii_case(ip));
                    if self.address.is_some() && !matches && !wildcard {
                        continue;
                    }
                    // Queue sizes and timer data each occupy one colon-separated column.
                    let inode = fields.nth(5).context("missing socket inode")?;
                    listeners.push((family, port, PathBuf::from(format!("socket:[{inode}]"))));
                    if matches {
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
