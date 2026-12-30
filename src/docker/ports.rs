//! Docker publish specifications. Resolve overlaps before submitting a create task.
use super::Action;
use anyhow::{Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::net::{IpAddr, Ipv4Addr};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct PortMapping {
    address: Option<IpAddr>,
    #[serde(default)]
    public: bool,
    host: u16,
    host_end: Option<u16>,
    #[serde(default)]
    random: bool,
    container: u16,
    container_end: Option<u16>,
    protocol: String,
}

fn range(start: u16, end: u16) -> String {
    if start == end {
        start.to_string()
    } else {
        format!("{start}-{end}")
    }
}

impl PortMapping {
    fn ip(&self) -> IpAddr {
        self.address
            .unwrap_or(IpAddr::V4(if self.public {
                Ipv4Addr::UNSPECIFIED
            } else {
                Ipv4Addr::LOCALHOST
            }))
            .to_canonical()
    }

    // append_ports has already checked range lengths, overlap and upper bounds.
    pub(super) fn add_to_engine(&self, config: &mut Value) {
        for port in self.container..=self.container_end.unwrap_or(self.container) {
            let key = format!("{port}/{}", self.protocol);
            config["ExposedPorts"][&key] = json!({});
            let bindings = &mut config["HostConfig"]["PortBindings"][&key];
            if bindings.is_null() {
                *bindings = json!([]);
            }
            let host = if self.random {
                String::new()
            } else {
                (self.host + (port - self.container)).to_string()
            };
            if let Some(items) = bindings.as_array_mut() {
                items.push(json!({"HostIp": self.ip().to_string(), "HostPort": host}));
            }
        }
    }

    fn overlaps(&self, other: &Self) -> bool {
        if self.protocol != other.protocol || self.random != other.random {
            return false;
        }
        let (a, b) = (self.ip(), other.ip());
        if self.random {
            return a == b
                && self.container <= other.container_end.unwrap_or(other.container)
                && other.container <= self.container_end.unwrap_or(self.container);
        }
        a.is_ipv4() == b.is_ipv4()
            && (a == b || a.is_unspecified() || b.is_unspecified())
            && self.host <= other.host_end.unwrap_or(other.host)
            && other.host <= self.host_end.unwrap_or(self.host)
    }

    fn spec(&self) -> Result<(String, usize)> {
        let end = self.container_end.unwrap_or(self.container);
        ensure!(
            self.container > 0
                && end >= self.container
                && matches!(self.protocol.as_str(), "tcp" | "udp" | "sctp"),
            "invalid container port range or protocol"
        );
        let host = if self.random {
            ensure!(
                self.host == 0 && self.host_end.is_none(),
                "random mappings cannot specify host ports"
            );
            String::new()
        } else {
            let host_end = self.host_end.unwrap_or(self.host);
            ensure!(
                self.host > 0 && host_end.checked_sub(self.host) == Some(end - self.container),
                "host and container port ranges must have the same length"
            );
            range(self.host, host_end)
        };
        let ip = match self.ip() {
            IpAddr::V4(v4) => v4.to_string(),
            IpAddr::V6(v6) => format!("[{v6}]"),
        };
        Ok((
            format!(
                "{ip}:{host}:{}/{}",
                range(self.container, end),
                self.protocol
            ),
            usize::from(end - self.container) + 1,
        ))
    }
}

impl Action {
    pub(super) fn append_ports(&self, args: &mut Vec<String>) -> Result<()> {
        if self.publish_all {
            ensure!(
                self.ports.is_empty(),
                "choose either image ports or explicit mappings"
            );
            args.push("--publish-all".into());
            return Ok(());
        }
        ensure!(self.ports.len() <= 64, "too many port mappings");
        let mut count = 0;
        for (index, port) in self.ports.iter().enumerate() {
            let (spec, len) = port.spec()?;
            count += len;
            ensure!(count <= 1024, "port mappings exceed 1024 ports");
            ensure!(
                !self.ports[..index].iter().any(|prev| port.overlaps(prev)),
                "overlapping port mappings at row {}",
                index + 1
            );
            args.extend(["--publish".into(), spec]);
        }
        Ok(())
    }
}
