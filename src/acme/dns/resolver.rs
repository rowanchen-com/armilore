//! Small, bounded DNS-01 propagation probe. No subprocess, resolver search
//! suffixes or arbitrary destinations. Only CNAME/TXT queries over port 53.
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use std::net::{IpAddr, SocketAddr};
use std::time::Duration;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpStream, UdpSocket},
    time::{sleep, timeout},
};

#[derive(Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct Options {
    pub key_type: crate::tls::KeyType,
    pub skip_propagation: bool,
    pub disable_cname: bool,
    pub nameservers: Vec<IpAddr>,
}

impl Options {
    pub(crate) fn validate(&self) -> Result<()> {
        ensure!(self.nameservers.len() <= 2, "at most two resolvers");
        for ip in &self.nameservers {
            crate::http_client::public_endpoint(&format!("https://{}", SocketAddr::new(*ip, 53)))?;
        }
        Ok(())
    }
    async fn lookup(&self, name: &str, kind: u16) -> Result<Vec<String>> {
        let defaults = [IpAddr::from([1, 1, 1, 1]), IpAddr::from([8, 8, 8, 8])];
        let servers = if self.nameservers.is_empty() {
            &defaults[..]
        } else {
            self.nameservers.as_slice()
        };
        for ip in servers {
            if let Ok(Ok(result)) = timeout(
                Duration::from_secs(3),
                query(SocketAddr::new(*ip, 53), name, kind),
            )
            .await
            {
                return Ok(result);
            }
        }
        bail!("DNS lookup failed for {name}")
    }

    pub(crate) async fn target(&self, domain: &str) -> Result<String> {
        let (_, mut name) = super::challenge_name(domain)?;
        if self.disable_cname {
            return Ok(name);
        }
        let mut visited = std::collections::HashSet::new();
        for _ in 0..8 {
            ensure!(visited.insert(name.clone()), "DNS alias loop");
            let records = self.lookup(&name, 5).await?;
            let Some(alias) = records.first() else {
                return Ok(name);
            };
            ensure!(
                valid_name(alias) && alias.contains('.'),
                "invalid challenge alias"
            );
            name = alias.clone();
        }
        bail!("too many DNS aliases")
    }

    pub(crate) async fn wait(&self, name: &str, value: &str) -> Result<()> {
        if self.skip_propagation {
            return Ok(());
        }
        timeout(Duration::from_secs(100), async {
            loop {
                if self
                    .lookup(name, 16)
                    .await
                    .is_ok_and(|rows| rows.iter().any(|s| s == value))
                {
                    break;
                }
                sleep(Duration::from_secs(4)).await;
            }
        })
        .await
        .with_context(|| format!("TXT record not visible for {name}"))?;
        Ok(())
    }
}

pub(super) fn valid_name(name: &str) -> bool {
    name.len() <= 253
        && name.split('.').all(|v| {
            (1..=63).contains(&v.len())
                && v.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
        })
}

async fn query(server: SocketAddr, name: &str, kind: u16) -> Result<Vec<String>> {
    ensure!(valid_name(name), "invalid DNS name");
    let id = uuid::Uuid::new_v4();
    let mut packet = id.as_bytes()[..2].to_vec();
    packet.extend_from_slice(&[1, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
    for part in name.split('.') {
        packet.push(part.len() as u8);
        packet.extend_from_slice(part.as_bytes());
    }
    packet.extend_from_slice(&[0, 0, kind as u8, 0, 1]);
    let socket = UdpSocket::bind(if server.is_ipv4() {
        "0.0.0.0:0"
    } else {
        "[::]:0"
    })
    .await?;
    socket.connect(server).await?;
    socket.send(&packet).await?;
    let mut buf = vec![0; 4096];
    let len = socket.recv(&mut buf).await?;
    buf.truncate(len);
    if buf.get(2).is_some_and(|byte| byte & 2 != 0) {
        let mut tcp = TcpStream::connect(server).await?;
        tcp.write_u16(packet.len() as u16).await?;
        tcp.write_all(&packet).await?;
        let size = tcp.read_u16().await? as usize;
        ensure!(size <= 16384, "DNS reply too large");
        buf.resize(size, 0);
        tcp.read_exact(&mut buf).await?;
    }
    ensure!(
        buf.len() >= 12
            && buf[..2] == packet[..2]
            && buf[2] & 0xfa == 0x80
            && buf[4..6] == [0, 1]
            && matches!(buf[3] & 15, 0 | 3),
        "unexpected DNS response"
    );
    let count = u16::from_be_bytes([buf[6], buf[7]]);
    let mut pos = 12;
    ensure!(
        decode(&buf, &mut pos)? == name
            && buf.get(pos..pos + 4) == Some(&packet[packet.len() - 4..]),
        "wrong DNS question"
    );
    pos += 4;
    let mut values = Vec::new();
    for _ in 0..count {
        let owner = decode(&buf, &mut pos)?;
        let head = buf.get(pos..pos + 10).context("short record")?;
        pos += 10;
        let size = u16::from_be_bytes([head[8], head[9]]) as usize;
        let data = buf.get(pos..pos + size).context("short data")?;
        if owner == name && head[..4] == [0, kind as u8, 0, 1] {
            if kind == 5 {
                let mut offset = pos;
                values.push(decode(&buf, &mut offset)?);
                ensure!(offset == pos + size, "invalid CNAME length");
            } else {
                let mut text = Vec::new();
                let mut i = 0;
                while i < data.len() {
                    let end = i + 1 + data[i] as usize;
                    text.extend_from_slice(data.get(i + 1..end).context("short TXT")?);
                    i = end;
                }
                if let Ok(text) = String::from_utf8(text) {
                    values.push(text)
                }
            }
        }
        pos += size;
    }
    Ok(values)
}

fn decode(buf: &[u8], start: &mut usize) -> Result<String> {
    let mut pos = *start;
    let mut jumped = false;
    let mut labels = Vec::new();
    for _ in 0..128 {
        let size = *buf.get(pos).context("truncated name")? as usize;
        if size & 0xc0 == 0xc0 {
            let at = ((size & 63) << 8) | *buf.get(pos + 1).context("short pointer")? as usize;
            ensure!(at < pos, "invalid compression pointer");
            if !jumped {
                *start = pos + 2;
                jumped = true
            }
            pos = at;
        } else {
            ensure!(size <= 63, "long DNS label");
            pos += 1;
            if size == 0 {
                if !jumped {
                    *start = pos;
                }
                return Ok(labels.join("."));
            }
            let part = std::str::from_utf8(buf.get(pos..pos + size).context("short DNS name")?)?;
            ensure!(!part.contains('.'), "invalid DNS label");
            labels.push(part.to_ascii_lowercase());
            pos += size;
        }
    }
    bail!("DNS compression limit")
}
