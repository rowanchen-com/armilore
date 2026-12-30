//! Literal IP addresses and CIDR networks used by host and application policies.
use anyhow::{Context, Result, ensure};
use std::{fmt, net::IpAddr, str::FromStr};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct IpRange {
    pub address: IpAddr,
    pub prefix: Option<u8>,
}

impl FromStr for IpRange {
    type Err = anyhow::Error;

    fn from_str(value: &str) -> Result<Self> {
        let (address, prefix) = match value.split_once('/') {
            Some((address, prefix)) => (
                address.trim(),
                Some(prefix.trim().parse::<u8>().context("invalid CIDR prefix")?),
            ),
            None => (value, None),
        };
        let address = address.parse::<IpAddr>().context("invalid IP address")?;
        let width = if address.is_ipv4() { 32 } else { 128 };
        ensure!(
            prefix.is_none_or(|n| n <= width),
            "CIDR prefix out of range"
        );
        Ok(Self { address, prefix })
    }
}

impl IpRange {
    fn masked(&self, ip: IpAddr) -> IpAddr {
        let Some(prefix) = self.prefix else { return ip };
        match ip {
            IpAddr::V4(v) => IpAddr::V4(
                (v.to_bits() & u32::MAX.checked_shl(32 - u32::from(prefix)).unwrap_or(0)).into(),
            ),
            IpAddr::V6(v) => IpAddr::V6(
                (v.to_bits() & u128::MAX.checked_shl(128 - u32::from(prefix)).unwrap_or(0)).into(),
            ),
        }
    }

    pub fn network(&self) -> IpAddr {
        self.masked(self.address)
    }

    pub fn contains(&self, ip: IpAddr) -> bool {
        self.address.is_ipv4() == ip.is_ipv4() && self.masked(ip) == self.network()
    }
}

impl fmt::Display for IpRange {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.network())?;
        if let Some(prefix) = self.prefix {
            write!(f, "/{prefix}")?;
        }
        Ok(())
    }
}
