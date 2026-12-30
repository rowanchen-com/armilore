//! IP and CIDR rules managed by the local firewall.
use super::{
    Host, Operator, backend, check_management_access,
    steps::{apply_steps, ip_steps},
};
use crate::state::AppState;
use anyhow::{Result, ensure};
use jiff::Timestamp;
use rusqlite::params;
use serde::Deserialize;
use serde_json::{Value, json};

pub(crate) fn list_ip_rules(state: &AppState) -> Result<Vec<Value>> {
    state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, address, action, comment, backend, created_at
             FROM firewall_ip_rules ORDER BY id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "address": r.get::<_, String>(1)?,
                "action": r.get::<_, String>(2)?,
                "comment": r.get::<_, String>(3)?,
                "backend": r.get::<_, String>(4)?,
                "created_at": r.get::<_, i64>(5)?
            }))
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })
}

#[derive(Deserialize)]
pub(crate) struct CreateIpRuleRequest {
    address: String,
    #[serde(default = "default_deny")]
    action: String,
    #[serde(default)]
    comment: String,
}

fn default_deny() -> String {
    "deny".into()
}

impl Operator {
    pub(crate) async fn create_ip_rule(self, req: CreateIpRuleRequest) -> Result<i64> {
        let state = &self.state;
        let addr = super::validate_source(&req.address)?;
        ensure!(!addr.ends_with("/0"), "specific IP or CIDR is required");
        let action = super::validate_action(&req.action)?;
        let comment = super::validate_comment(&req.comment)?;

        self.apply("create", &format!("ip:{action}:{addr}"), async {
            check_management_access(state, "1:65535", "tcp", &action, &addr, &self.ip).await?;
            let exists: bool = state.db.with_conn(|c| {
                Ok(c.query_row(
                    "SELECT EXISTS(SELECT 1 FROM firewall_ip_rules WHERE address=?1)",
                    [&addr],
                    |r| r.get(0),
                )?)
            })?;
            ensure!(!exists, "a rule for this IP already exists");
            let host = Host::detect().await;
            ensure!(host.editable(), "no editable firewall manager");
            let zone = if host.manager == "firewalld" {
                backend::default_zone().await?
            } else {
                String::new()
            };
            let marker = format!("armilore-ip-{}", uuid::Uuid::new_v4().simple());
            let steps = ip_steps(&host, &addr, &action, &marker, &zone)?;
            apply_steps(&steps, false, || {
                state.db.with_conn(|c| {
                    c.execute(
                        "INSERT INTO firewall_ip_rules
                         (address, action, comment, backend, created_at, marker, zone)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                        params![
                            addr,
                            action,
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

    pub(crate) async fn delete_ip_rule(self, id: i64) -> Result<()> {
        let state = &self.state;
        self.apply("delete", &format!("ip#{id}"), async {
            let (addr, action, manager, marker, zone) = state.db.with_conn(|c| {
                Ok(c.query_row(
                    "SELECT address, action, backend, marker, zone
                     FROM firewall_ip_rules WHERE id=?1",
                    [id],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                            r.get::<_, String>(4)?,
                        ))
                    },
                )?)
            })?;
            let host = Host::detect().await;
            ensure!(
                host.manager == manager && marker.starts_with("armilore-ip-"),
                "cannot verify ownership of this IP rule"
            );
            if action == "allow" && host.enabled {
                check_management_access(state, "1:65535", "tcp", "deny", &addr, &self.ip).await?;
            }
            let steps = ip_steps(&host, &addr, &action, &marker, &zone)?;
            apply_steps(&steps, true, || {
                state.db.with_conn(|c| {
                    ensure!(
                        c.execute(
                            "DELETE FROM firewall_ip_rules WHERE id=?1 AND marker=?2",
                            params![id, marker]
                        )? == 1,
                        "rule changed during removal"
                    );
                    Ok(())
                })
            })
            .await
        })
        .await
    }
}
