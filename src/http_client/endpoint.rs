//! Validate configured endpoints and resolve the address used for this connection.
use super::Failure;
use anyhow::{Context, Result, ensure};
use std::net::{IpAddr, SocketAddr};

fn is_blocked_ssrf_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_documentation()
                || matches!(
                    v4.octets(),
                    [0 | 240..=255, ..] | [198, 18..=19, ..] | [192, 0, 0, _] | [192, 88, 99, _]
                )
                || v4.is_unspecified()
                || v4.is_multicast()
                || (v4.octets()[0] == 100 && (v4.octets()[1] & 0b1100_0000) == 64)
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_blocked_ssrf_ip(IpAddr::V4(v4));
            }
            // Public-only clients must not connect through local scopes,
            // transition tunnels or well-known IPv4 translation prefixes.
            let [first, second, ..] = v6.segments();
            !(0x2000..=0x3fff).contains(&first)
                || first == 0x2002
                || (first == 0x2001 && (second < 0x20 || second == 0x0db8))
        }
    }
}

/// Parse user-configured public HTTP endpoints consistently. DNS results are
/// checked again in resolve_target before connecting to the selected address.
pub(crate) fn public_endpoint(input: &str) -> Result<url::Url> {
    use url::{Host, Url};
    ensure!(
        input.len() <= 4096
            && !input.chars().any(char::is_control)
            && !input.contains('\\')
            && (input.starts_with("https://") || input.starts_with("http://")),
        "use an absolute HTTP(S) URL"
    );
    let url = Url::parse(input).context("invalid HTTP URL")?;
    ensure!(
        url.as_str().len() <= 4096
            && url.username().is_empty()
            && url.password().is_none()
            && url.fragment().is_none()
            && url.port() != Some(0),
        "invalid URL, credentials or fragment"
    );
    let blocked = match url.host().context("URL requires a host")? {
        Host::Ipv4(ip) => is_blocked_ssrf_ip(ip.into()),
        Host::Ipv6(ip) => is_blocked_ssrf_ip(ip.into()),
        Host::Domain(host) => {
            let name = host.trim_end_matches('.');
            !name.contains('.')
                || name.ends_with(".localhost")
                || name.len() > 253
                || name.split('.').any(|part| {
                    part.is_empty()
                        || part.len() > 63
                        || part.starts_with('-')
                        || part.ends_with('-')
                        || !part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                })
        }
    };
    ensure!(!blocked, "use a public hostname or address");
    Ok(url)
}

pub(crate) async fn public_address(host: &str, port: u16) -> Result<IpAddr> {
    Ok(resolve_target(host, port, true).await?.ip())
}

pub(super) async fn resolve_target(
    host: &str,
    port: u16,
    block_private_ips: bool,
) -> Result<SocketAddr> {
    let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host, port))
        .await
        .with_context(|| Failure::Lookup(host.into()))?
        .collect();
    ensure!(!addrs.is_empty(), Failure::Lookup(host.into()));
    if block_private_ips {
        for addr in &addrs {
            ensure!(!is_blocked_ssrf_ip(addr.ip()), Failure::Blocked(addr.ip()));
        }
    }
    Ok(addrs[0])
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{Ipv4Addr, Ipv6Addr};

    #[test]
    fn ssrf_guard_blocks_loopback_private_and_link_local() {
        assert!(is_blocked_ssrf_ip(IpAddr::V4(Ipv4Addr::LOCALHOST)));
        assert!(is_blocked_ssrf_ip(IpAddr::V4(Ipv4Addr::new(10, 0, 0, 1))));
        assert!(is_blocked_ssrf_ip(IpAddr::V4(Ipv4Addr::new(
            169, 254, 169, 254
        ))));
        assert!(is_blocked_ssrf_ip(IpAddr::V4(Ipv4Addr::new(
            192, 168, 1, 10
        ))));
        assert!(is_blocked_ssrf_ip(IpAddr::V4(Ipv4Addr::new(100, 64, 0, 1))));
        assert!(is_blocked_ssrf_ip(IpAddr::V6(Ipv6Addr::LOCALHOST)));
        assert!(!is_blocked_ssrf_ip(IpAddr::V4(Ipv4Addr::new(1, 1, 1, 1))));
        assert!(!is_blocked_ssrf_ip(IpAddr::V4(Ipv4Addr::new(
            93, 184, 216, 34
        ))));
    }
}
