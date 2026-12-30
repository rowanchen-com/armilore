//! Protect both the active listener and the address saved for the next restart.
use crate::{host::run_host_timeout, state::AppState};
use anyhow::{Result, ensure};
use std::net::{IpAddr, SocketAddr};

pub(super) fn panel_ports(state: &AppState) -> Result<Vec<u16>> {
    let saved = state
        .config
        .read()
        .map_err(|_| anyhow::anyhow!("configuration unavailable"))?
        .listen
        .parse::<SocketAddr>()?
        .port();
    let mut ports = vec![state.listen_addr.port(), saved];
    ports.dedup();
    Ok(ports)
}

fn endpoint_port(endpoint: &str) -> Option<u16> {
    endpoint.rsplit(':').next()?.parse().ok()
}

/// sshd may use several Port or ListenAddress directives, a different -f file,
/// or a systemd socket that owns the listener before the first login.
pub(super) async fn ssh_ports() -> Vec<u16> {
    let (config, listeners, socket) = tokio::join!(
        run_host_timeout("sshd", &["-T"], 3),
        run_host_timeout("ss", &["-Hlnpt"], 3),
        run_host_timeout(
            "systemctl",
            &["show", "ssh.socket", "-p", "Listen", "--value"],
            3
        ),
    );
    let mut ports = Vec::new();
    if let Ok((true, output)) = config {
        ports.extend(output.lines().filter_map(|line| {
            let mut fields = line.split_whitespace();
            match fields.next()? {
                "port" | "listenaddress" => endpoint_port(fields.next()?),
                _ => None,
            }
        }));
    }
    if let Ok((true, output)) = listeners {
        ports.extend(output.lines().filter_map(|line| {
            if !line.contains("\"sshd\"") && !line.contains("\"dropbear\"") {
                return None;
            }
            endpoint_port(line.split_whitespace().nth(3)?)
        }));
    }
    if let Ok((true, output)) = socket {
        ports.extend(output.split_whitespace().filter_map(endpoint_port));
    }
    ports.retain(|p| *p != 0);
    ports.sort_unstable();
    ports.dedup();
    ports
}

fn includes_client(source: &str, client: &str) -> bool {
    if source.ends_with("/0") || source == client {
        return true;
    }
    let Ok(peer) = client.parse::<IpAddr>() else {
        return false;
    };
    let Some((network, prefix)) = source.split_once('/') else {
        return source
            .parse::<IpAddr>()
            .is_ok_and(|ip| ip.to_canonical() == peer.to_canonical());
    };
    let Ok(bits) = prefix.parse::<u32>() else {
        return false;
    };
    match network.parse::<IpAddr>() {
        Ok(IpAddr::V4(net)) => matches!(peer.to_canonical(), IpAddr::V4(ip)
            if (u32::from(net) ^ u32::from(ip)).leading_zeros() >= bits),
        Ok(IpAddr::V6(net)) => matches!(peer, IpAddr::V6(ip)
            if (u128::from(net) ^ u128::from(ip)).leading_zeros() >= bits),
        _ => false,
    }
}

pub(super) async fn check_management_access(
    state: &AppState,
    port: &str,
    protocol: &str,
    action: &str,
    source: &str,
    ip: &str,
) -> Result<()> {
    if action != "deny" || protocol == "udp" || !includes_client(source, ip) {
        return Ok(());
    }
    let (low, high) = port.split_once(':').unwrap_or((port, port));
    let range = low.parse::<u16>()?..=high.parse::<u16>()?;
    ensure!(
        !range.contains(&22)
            && !panel_ports(state)?.iter().any(|p| range.contains(p))
            && !ssh_ports().await.iter().any(|p| range.contains(p)),
        "refusing to block the panel or SSH management port"
    );
    Ok(())
}
