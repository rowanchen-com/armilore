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

/// Prefer public IPv4 on physical interfaces, then private LAN addresses on NAT hosts.
/// Tunnel and proxy addresses stay visible, and IPv6 follows all IPv4 addresses.
fn ip_priority(iface_name: &str, addr: std::net::IpAddr) -> Option<u8> {
    let lower = iface_name.to_ascii_lowercase();
    let is_virtual = lower.contains("vethernet")
        || lower.contains("wsl")
        || lower.contains("docker")
        || lower.contains("hyper-v")
        || lower.contains("vmware")
        || lower.contains("virtualbox")
        || lower.contains("vbox")
        || lower.contains("clash")
        || lower.contains("mihomo")
        || lower.contains("tun")
        || lower.contains("tap")
        || lower.contains("wg")
        || lower.contains("tailscale")
        || lower.contains("podman")
        || lower.contains("cni")
        || lower.contains("flannel")
        || lower.contains("calico")
        || lower.contains("incus")
        || lower.contains("lxd")
        || lower.starts_with("zt")
        || lower.starts_with("cali")
        || lower.starts_with("br-")
        || lower.starts_with("veth")
        || lower.starts_with("virbr");

    match addr {
        std::net::IpAddr::V4(v4) => {
            if v4.is_loopback() || v4.is_unspecified() || v4.is_link_local() || v4.is_broadcast() {
                return None;
            }
            let [a, b, _, _] = v4.octets();
            let is_cgnat = a == 100 && (64..=127).contains(&b);
            if a == 198 && (b == 18 || b == 19) {
                Some(3) // Proxy TUN fake-IP range
            } else if is_virtual || is_cgnat {
                Some(2)
            } else if v4.is_private() {
                Some(1) // RFC 1918, including 172.16.0.0/12
            } else {
                Some(0)
            }
        }
        std::net::IpAddr::V6(v6) => {
            if v6.is_loopback() || v6.is_unspecified() || (v6.segments()[0] & 0xffc0) == 0xfe80 {
                return None;
            }
            Some(if is_virtual { 5 } else { 4 })
        }
    }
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
    ranked_ips.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let ips: Vec<String> = ranked_ips.into_iter().map(|(_, ip)| ip).collect();

    // Normalize process CPU usage to 0–100% of total host capacity
    let core_divisor = core_count as f64;
    let mut procs: Vec<ProcessSnapshot> = sys
        .processes()
        .iter()
        .map(|(pid, p)| ProcessSnapshot {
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
    }
}
