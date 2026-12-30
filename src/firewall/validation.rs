//! Validate rule inputs and protect access from the current administrator's address.
use crate::ops::ip::IpRange;
use anyhow::{Result, bail, ensure};

pub(super) fn validate_port(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    ensure!(!trimmed.is_empty(), "port is required");
    if let Some((a, b)) = trimmed.split_once(':').or_else(|| trimmed.split_once('-')) {
        let start: u16 = a
            .trim()
            .parse()
            .map_err(|_| anyhow::anyhow!("invalid port range start"))?;
        let end: u16 = b
            .trim()
            .parse()
            .map_err(|_| anyhow::anyhow!("invalid port range end"))?;
        ensure!(
            start >= 1 && end > start,
            "port range must satisfy 1 <= start < end <= 65535"
        );
        return Ok(format!("{start}:{end}"));
    }
    let port: u16 = trimmed
        .parse()
        .map_err(|_| anyhow::anyhow!("port must be between 1 and 65535"))?;
    ensure!(port >= 1, "port must be between 1 and 65535");
    Ok(port.to_string())
}

pub(super) fn validate_protocol(raw: &str) -> Result<String> {
    let proto = raw.trim().to_ascii_lowercase();
    match proto.as_str() {
        "tcp" | "udp" | "any" => Ok(proto),
        "" => Ok("tcp".to_string()),
        _ => bail!("protocol must be tcp, udp, or any"),
    }
}

pub(super) fn validate_action(raw: &str) -> Result<String> {
    let action = raw.trim().to_ascii_lowercase();
    match action.as_str() {
        "allow" | "accept" => Ok("allow".to_string()),
        "deny" | "drop" | "reject" => Ok("deny".to_string()),
        _ => bail!("action must be allow or deny"),
    }
}

pub(super) fn validate_source(raw: &str) -> Result<String> {
    let src = raw.trim();
    if src.is_empty() || src.eq_ignore_ascii_case("any") || src == "*" || src == "0.0.0.0/0" {
        return Ok("0.0.0.0/0".to_string());
    }
    Ok(src.parse::<IpRange>()?.to_string())
}

pub(super) fn validate_comment(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    ensure!(
        trimmed.chars().count() <= 120,
        "comment is too long (max 120 chars)"
    );
    ensure!(
        !trimmed.chars().any(char::is_control),
        "comment contains invalid control characters"
    );
    Ok(trimmed.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_firewall_ports_sources_and_actions() {
        assert_eq!(validate_port("443").unwrap(), "443");
        assert_eq!(validate_port("8000-8080").unwrap(), "8000:8080");
        assert_eq!(validate_port("8000:8080").unwrap(), "8000:8080");
        assert!(validate_port("0").is_err());
        assert!(validate_port("70000").is_err());
        assert!(validate_port("9000:8000").is_err());
        assert!(validate_port("80; rm -rf /").is_err());

        assert_eq!(validate_protocol("TCP").unwrap(), "tcp");
        assert_eq!(validate_protocol("udp").unwrap(), "udp");
        assert_eq!(validate_protocol("any").unwrap(), "any");
        assert!(validate_protocol("icmp").is_err());

        assert_eq!(validate_action("ALLOW").unwrap(), "allow");
        assert_eq!(validate_action("drop").unwrap(), "deny");
        assert!(validate_action("masquerade").is_err());

        assert_eq!(validate_source("").unwrap(), "0.0.0.0/0");
        assert_eq!(validate_source("any").unwrap(), "0.0.0.0/0");
        assert_eq!(validate_source("192.168.1.10").unwrap(), "192.168.1.10");
        assert_eq!(validate_source("10.0.0.0/8").unwrap(), "10.0.0.0/8");
        assert!(validate_source("10.0.0.0/99").is_err());
        assert!(validate_source("1.2.3.4; evil").is_err());
    }
}
