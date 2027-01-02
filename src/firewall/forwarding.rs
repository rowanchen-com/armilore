//! IPv4 port forwarding managed by the local firewall.
use super::{
    Host, Operator,
    backend::{self, Step},
    check_management_access,
    steps::{apply_steps, forward_steps},
};
use crate::host::set_sysctl;
use crate::state::AppState;
use anyhow::{Result, bail, ensure};
use jiff::Timestamp;
use rusqlite::params;
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;

pub(crate) fn list_forwards(state: &AppState) -> Result<Vec<Value>> {
    state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, protocol, src_port, target_ip, target_port, comment, backend, created_at
             FROM firewall_forwards ORDER BY id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "protocol": r.get::<_, String>(1)?,
                "src_port": r.get::<_, i64>(2)?,
                "target_ip": r.get::<_, String>(3)?,
                "target_port": r.get::<_, i64>(4)?,
                "comment": r.get::<_, String>(5)?,
                "backend": r.get::<_, String>(6)?,
                "created_at": r.get::<_, i64>(7)?
            }))
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })
}

#[derive(Deserialize)]
pub(crate) struct CreateForwardRequest {
    #[serde(default = "super::default_protocol")]
    protocol: String,
    src_port: u16,
    target_ip: String,
    target_port: u16,
    #[serde(default)]
    comment: String,
}

impl Operator {
    pub(crate) async fn create_forward(self, req: CreateForwardRequest) -> Result<i64> {
        let state = &self.state;
        let proto = req.protocol.trim().to_ascii_lowercase();
        let src = req.src_port;
        let dst = req.target_port;
        let addr = req
            .target_ip
            .trim()
            .parse::<std::net::Ipv4Addr>()
            .map_err(|_| anyhow::anyhow!("IPv4 destination required"))?;
        if !matches!(proto.as_str(), "tcp" | "udp")
            || src == 0
            || dst == 0
            || addr.is_unspecified()
            || addr.is_multicast()
            || addr.is_broadcast()
            || addr.is_loopback()
        {
            bail!("invalid IPv4 forwarding rule");
        }
        let target = addr.to_string();
        let comment = super::validate_comment(&req.comment)?;

        let description = format!("nat:{proto}:{src}->{target}:{dst}");
        self.apply("create", &description, async {
            check_management_access(
                state,
                &src.to_string(),
                &proto,
                "deny",
                "0.0.0.0/0",
                &self.ip,
            )
            .await?;
            let duplicate: bool = state.db.with_conn(|c| {
                Ok(c.query_row(
                    "SELECT EXISTS(SELECT 1 FROM firewall_forwards
                     WHERE protocol=?1 AND src_port=?2)",
                    params![proto, src],
                    |r| r.get(0),
                )?)
            })?;
            ensure!(!duplicate, "source port already forwarded");
            let host = Host::detect().await;
            ensure!(
                host.forwardable(),
                "IPv4 forwarding requires active firewalld or an independent iptables backend"
            );
            let zone = if host.manager == "firewalld" {
                backend::default_zone().await?
            } else {
                String::new()
            };
            let marker = format!("armilore-nat-{}", uuid::Uuid::new_v4().simple());
            let steps = forward_steps(&proto, src, &target, dst, &marker, &zone);
            install_forward(&steps, || {
                state.db.with_conn(|c| {
                    c.execute(
                        "INSERT INTO firewall_forwards
                         (protocol, src_port, target_ip, target_port, comment,
                          backend, created_at, marker, zone)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                        params![
                            proto,
                            src,
                            target,
                            dst,
                            comment,
                            host.manager,
                            Timestamp::now().as_second(),
                            marker,
                            zone
                        ],
                    )?;
                    Ok(c.last_insert_rowid())
                })
            })
            .await
        })
        .await
    }

    pub(crate) async fn delete_forward(self, id: i64) -> Result<()> {
        let state = &self.state;
        self.apply("delete", &format!("nat#{id}"), async {
            let (proto, src, target, dst, backend, marker, zone) = state.db.with_conn(|c| {
                Ok(c.query_row(
                    "SELECT protocol, src_port, target_ip, target_port, backend, marker, zone
                     FROM firewall_forwards WHERE id=?1",
                    [id],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, u16>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, u16>(3)?,
                            r.get::<_, String>(4)?,
                            r.get::<_, String>(5)?,
                            r.get::<_, String>(6)?,
                        ))
                    },
                )?)
            })?;
            let host = Host::detect().await;
            let valid_zone = match host.manager {
                "iptables" => host.v4 && zone.is_empty(),
                "firewalld" => !zone.is_empty(),
                _ => false,
            };
            ensure!(
                host.manager == backend && marker.starts_with("armilore-nat-") && valid_zone,
                "unknown or changed firewall rule; cannot verify ownership"
            );
            let mut steps = forward_steps(&proto, src, &target, dst, &marker, &zone);
            steps.reverse();
            apply_steps(&steps, true, || {
                state.db.with_conn(|c| {
                    let n = c.execute(
                        "DELETE FROM firewall_forwards WHERE id=?1 AND marker=?2",
                        params![id, marker],
                    )?;
                    ensure!(n == 1, "forward changed during removal");
                    Ok(())
                })
            })
            .await
        })
        .await
    }
}

/// Hold the system lock through the rule change and restore both sysctl settings
/// if the backend or the database rejects the mapping.
async fn install_forward(steps: &[Step], save: impl FnOnce() -> Result<i64>) -> Result<i64> {
    let _system = crate::ops::lock_resource("system").await;
    let old = crate::ops::reader::text("/proc/sys/net/ipv4/ip_forward")?;
    let conf = Path::new("/etc/sysctl.d/99-armilore_forward.conf");
    let mut backup = crate::ops::FileBackup::capture_optional(&[conf])?;
    let result = async {
        if old.trim() != "1" {
            set_sysctl("net.ipv4.ip_forward", "1").await?;
        }
        let config = b"# Managed by Armilore NAT forwarding\nnet.ipv4.ip_forward = 1\n";
        backup.apply_writes(&[(conf, config)])?;
        apply_steps(steps, false, save).await
    }
    .await;
    if let Err(err) = result {
        let files = backup.rollback();
        let runtime = if old.trim() == "0" {
            set_sysctl("net.ipv4.ip_forward", "0").await
        } else {
            Ok(())
        };
        if files.is_err() || runtime.is_err() {
            bail!("{err}; failed to restore forwarding settings: {files:?} {runtime:?}");
        }
        return Err(err);
    }
    result
}
