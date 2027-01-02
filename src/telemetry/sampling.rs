use super::{
    CpuDetail, DiskItem, HostInfo, LoadInfo, MemoryInfo, NetworkInfo, ProcessSnapshot, Snapshot,
    SwapInfo, round2,
};
use sysinfo::{Disks, Networks, System};

/// Sums `(read_bytes_delta, written_bytes_delta)` reported by all processes since the previous
/// `sysinfo` refresh. Used when `/proc/diskstats` is unavailable.
pub(super) fn total_process_disk_delta(sys: &System) -> (u64, u64) {
    let mut read_total = 0u64;
    let mut write_total = 0u64;
    for process in sys.processes().values() {
        let io = process.disk_usage();
        read_total = read_total.saturating_add(io.read_bytes);
        write_total = write_total.saturating_add(io.written_bytes);
    }
    (read_total, write_total)
}

const PUBLIC_V4: u8 = 0;
const LOCAL_V4: u8 = 1;
const GLOBAL_V6: u8 = 2;
const OTHER: u8 = 3;

fn ip_priority(iface_name: &str, addr: std::net::IpAddr) -> Option<u8> {
    let lower = iface_name.to_ascii_lowercase();
    // Container addresses are useful on the network page but never identify the host.
    if [
        "docker", "br-", "veth", "podman", "cni", "flannel", "cali", "virbr", "incus", "lxd",
    ]
    .iter()
    .any(|prefix| lower.starts_with(prefix))
    {
        return None;
    }
    let virtual_nic = [
        "vethernet",
        "wsl",
        "hyper-v",
        "vmware",
        "virtualbox",
        "vbox",
        "clash",
        "mihomo",
        "tun",
        "tap",
        "wg",
        "tailscale",
        "zt",
    ]
    .iter()
    .any(|prefix| lower.starts_with(prefix));
    if addr.is_loopback() || addr.is_unspecified() || addr.is_multicast() {
        return None;
    }
    match addr {
        std::net::IpAddr::V4(v4) => {
            if v4.is_link_local() || v4.is_broadcast() {
                return None;
            }
            let [a, b, _, _] = v4.octets();
            if virtual_nic || (a == 198 && matches!(b, 18 | 19)) {
                Some(OTHER)
            } else if v4.is_private() || (a == 100 && (64..=127).contains(&b)) {
                Some(LOCAL_V4)
            } else {
                Some(PUBLIC_V4)
            }
        }
        std::net::IpAddr::V6(v6) => {
            if v6.is_unicast_link_local() {
                return None;
            }
            Some(if virtual_nic || v6.is_unique_local() {
                OTHER
            } else {
                GLOBAL_V6
            })
        }
    }
}

/// A connected UDP socket selects a source address without sending a datagram.
fn route_source() -> Option<String> {
    use std::net::{Ipv4Addr, UdpSocket};

    let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    socket.set_nonblocking(true).ok()?;
    [Ipv4Addr::new(8, 8, 8, 8), Ipv4Addr::new(1, 1, 1, 1)]
        .into_iter()
        .find_map(|dest| {
            socket.connect((dest, 80)).ok()?;
            Some(socket.local_addr().ok()?.ip().to_string())
        })
}

pub(super) fn build_snapshot(
    sys: &System,
    disks: &Disks,
    networks: &Networks,
    load: LoadInfo,
) -> Snapshot {
    let mem_total = sys.total_memory();
    let mem_used = sys.used_memory();
    let mem_avail = sys.available_memory();
    let mem_pct = if mem_total > 0 {
        round2(mem_used as f64 / mem_total as f64 * 100.0)
    } else {
        0.0
    };

    let cpus = sys.cpus();
    let core_count = cpus.len().max(1);
    let model_name = cpus
        .first()
        .map(|c| c.brand().trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "CPU".to_string());
    let per_core = cpus.iter().map(|c| round2(f64::from(c.usage()))).collect();

    let disk_items: Vec<DiskItem> = disks
        .iter()
        .filter(|d| d.total_space() > 0)
        .map(|d| {
            let size = d.total_space();
            let free = d.available_space();
            let used = size.saturating_sub(free);
            let percent = round2(used as f64 / size as f64 * 100.0);
            DiskItem {
                inodes: inode_counts(d.mount_point()),
                path: d.mount_point().to_string_lossy().to_string(),
                device: d.name().to_string_lossy().to_string(),
                fs_type: d.file_system().to_string_lossy().to_string(),
                size,
                used,
                free,
                percent,
            }
        })
        .collect();

    let mut ranked_ips: Vec<(u8, String)> = Vec::new();
    let net_items: Vec<NetworkInfo> = networks
        .iter()
        .map(|(name, data)| {
            let name = name.to_string_lossy();
            let addrs: Vec<String> = data
                .ip_networks()
                .iter()
                .map(|ip| ip.addr.to_string())
                .collect();
            for net in data.ip_networks() {
                if let Some(tier) = ip_priority(&name, net.addr) {
                    let s = net.addr.to_string();
                    // An address can appear on both a physical and a virtual interface.
                    if let Some((best, _)) = ranked_ips.iter_mut().find(|(_, ip)| ip == &s) {
                        *best = (*best).min(tier);
                    } else {
                        ranked_ips.push((tier, s));
                    }
                }
            }
            NetworkInfo {
                name: name.into_owned(),
                mac: data.mac_address().to_string(),
                received: data.total_received(),
                sent: data.total_transmitted(),
                addresses: addrs,
            }
        })
        .collect();
    let route = if ranked_ips.iter().any(|(tier, _)| *tier == PUBLIC_V4) {
        None
    } else {
        route_source()
    };
    // A VPN or bridge route must not displace a physical NIC.
    ranked_ips.sort_unstable_by(|(a, x), (b, y)| {
        (a, route.as_ref() != Some(x), x).cmp(&(b, route.as_ref() != Some(y), y))
    });
    let ip = ranked_ips
        .first()
        .filter(|(tier, _)| *tier != OTHER)
        .map(|(_, ip)| ip.clone())
        .unwrap_or_default();
    let ips: Vec<String> = ranked_ips.into_iter().map(|(_, ip)| ip).collect();

    // Normalize process CPU usage to 0–100% of total host capacity
    let core_divisor = core_count as f64;
    let mut procs: Vec<ProcessSnapshot> = sys
        .processes()
        .iter()
        .map(|(pid, p)| ProcessSnapshot {
            started: p.start_time(),
            pid: pid.as_u32(),
            name: p.name().to_string_lossy().to_string(),
            cpu: round2((p.cpu_usage() as f64 / core_divisor).clamp(0.0, 100.0)),
            rss: p.memory(),
            can_terminate: super::can_terminate(p),
        })
        .collect();

    procs.sort_unstable_by(|a, b| b.cpu.total_cmp(&a.cpu).then(a.pid.cmp(&b.pid)));
    let top_cpu = procs.iter().take(6).cloned().collect();

    procs.sort_unstable_by_key(|p| (std::cmp::Reverse(p.rss), p.pid));
    let top_memory = procs.iter().take(6).cloned().collect();

    Snapshot {
        host: HostInfo {
            hostname: System::host_name().unwrap_or_else(|_| "localhost".into()),
            platform: System::name().unwrap_or_else(|_| std::env::consts::OS.into()),
            platform_version: System::os_version().unwrap_or_default(),
            kernel_version: System::kernel_version().unwrap_or_default(),
            kernel_arch: std::env::consts::ARCH.to_string(),
            uptime: System::uptime().unwrap_or_default(),
            procs: sys.processes().len(),
            ip,
            ips,
        },
        cpu: CpuDetail {
            model_name,
            cores: core_count,
            per_core,
        },
        memory: MemoryInfo {
            total: mem_total,
            used: mem_used,
            available: mem_avail,
            cached: 0,
            used_percent: mem_pct,
        },
        swap: SwapInfo {
            total: sys.total_swap(),
            used: sys.used_swap(),
        },
        load,
        disks: disk_items,
        networks: net_items,
        io: Default::default(),
        top_cpu,
        top_memory,
        processes: procs,
    }
}

fn inode_counts(path: &std::path::Path) -> Option<(u64, u64)> {
    let path = std::ffi::CString::new(path.as_os_str().as_encoded_bytes()).ok()?;
    let mut stats = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: the NUL-terminated path lives through statvfs, which fills the
    // output structure on success. Never access the structure on failure.
    let stat = unsafe {
        if libc::statvfs(path.as_ptr(), stats.as_mut_ptr()) != 0 {
            return None;
        }
        stats.assume_init()
    };
    (stat.f_files > 0).then(|| (stat.f_files.saturating_sub(stat.f_ffree), stat.f_files))
}
