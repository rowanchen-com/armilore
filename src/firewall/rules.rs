//! Rule changes and rollback, shared across control interfaces.
use super::{
    CreateFirewallRuleRequest, Host, ManagedFirewallRule, Operator, backend,
    check_management_access, validate_action, validate_comment, validate_port, validate_protocol,
    validate_source,
};
use crate::state::AppState;
use anyhow::{Result, bail, ensure};
use jiff::Timestamp;
use rusqlite::params;

pub(super) fn list_managed_rules(state: &AppState) -> Result<Vec<ManagedFirewallRule>> {
    state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, port, protocol, action, source, comment, created_at,backend,zone,marker
             FROM firewall_rules ORDER BY id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(ManagedFirewallRule {
                id: r.get(0)?,
                port: r.get(1)?,
                protocol: r.get(2)?,
                action: r.get(3)?,
                source: r.get(4)?,
                comment: r.get(5)?,
                created_at: r.get(6)?,
                backend: r.get(7)?,
                zone: r.get(8)?,
                marker: r.get(9)?,
                verified: false,
                restorable: false,
                forgettable: false,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })
}

impl Operator {
    pub(crate) async fn create_rule(
        self,
        req: CreateFirewallRuleRequest,
    ) -> Result<ManagedFirewallRule> {
        self.add_rule(req, false).await
    }

    pub(crate) async fn allow_website_port(self, port: u16) -> Result<()> {
        self.add_rule(
            CreateFirewallRuleRequest {
                port: port.to_string(),
                protocol: "tcp".into(),
                action: "allow".into(),
                source: String::new(),
                comment: "Website".into(),
            },
            true,
        )
        .await?;
        Ok(())
    }

    async fn add_rule(
        self,
        req: CreateFirewallRuleRequest,
        reuse_verified: bool,
    ) -> Result<ManagedFirewallRule> {
        let state = &self.state;
        let ip = &self.ip;
        let port = validate_port(&req.port)?;
        let protocol = validate_protocol(&req.protocol)?;
        let action = validate_action(&req.action)?;
        let source = validate_source(&req.source)?;
        let comment = validate_comment(&req.comment)?;
        let target = format!("{action} {port}/{protocol} from {source}");

        self.apply("create_rule", &target, async {
            check_management_access(state, &port, &protocol, &action, &source, ip).await?;
            let duplicate: bool = state.db.with_conn(|c| {
                Ok(c.query_row(
                    "SELECT EXISTS(
                        SELECT 1 FROM firewall_rules
                        WHERE port = ?1 AND protocol = ?2 AND action = ?3 AND source = ?4
                    )",
                    params![port, protocol, action, source],
                    |r| r.get(0),
                )?)
            })?;
            ensure!(
                !duplicate || reuse_verified,
                "identical firewall rule already exists"
            );

            let host = Host::detect().await;
            ensure!(host.editable(), "no editable firewall manager");
            if duplicate {
                let mut rules = list_managed_rules(state)?;
                rules.retain(|r| {
                    r.port == port
                        && r.protocol == protocol
                        && r.action == action
                        && r.source == source
                });
                backend::refresh(&host, &mut rules).await;
                return rules
                    .into_iter()
                    .find(|r| r.verified)
                    .ok_or_else(|| anyhow::anyhow!("existing rule could not be verified"));
            }
            let zone = if host.manager == "firewalld" {
                backend::default_zone().await?
            } else {
                String::new()
            };
            let rule = ManagedFirewallRule {
                id: 0,
                port,
                protocol,
                action,
                source,
                comment,
                created_at: Timestamp::now().as_second(),
                marker: format!("armilore-{}", uuid::Uuid::new_v4().simple()),
                backend: host.manager.into(),
                zone,
                verified: false,
                restorable: false,
                forgettable: false,
            };
            install_rule(state, &host, rule).await
        })
        .await
    }

    pub(crate) async fn restore_rule(self, id: i64) -> Result<()> {
        self.apply(
            "restore_rule",
            &id.to_string(),
            restore(&self.state, id, &self.ip),
        )
        .await
    }

    pub(crate) async fn forget_rule(self, id: i64) -> Result<()> {
        self.apply("forget", &id.to_string(), forget(&self.state, id))
            .await
    }

    pub(crate) async fn delete_rule(self, id: i64) -> Result<bool> {
        let Some(rule) = list_managed_rules(&self.state)?
            .into_iter()
            .find(|r| r.id == id)
        else {
            return Ok(false);
        };
        let target = format!(
            "{} {}/{} from {}",
            rule.action, rule.port, rule.protocol, rule.source
        );
        self.apply("delete_rule", &target, delete(&self.state, &rule, &self.ip))
            .await?;
        Ok(true)
    }
}
async fn install_rule(
    state: &AppState,
    host: &Host,
    mut rule: ManagedFirewallRule,
) -> Result<ManagedFirewallRule> {
    backend::change(host, &rule, false).await?;
    let insert=state.db.with_conn(|c| {
        c.execute(
            "INSERT INTO firewall_rules (port,protocol,action,source,comment,created_at,backend,marker,zone)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![rule.port,rule.protocol,rule.action,rule.source,rule.comment,
                rule.created_at,rule.backend,rule.marker,rule.zone])?;
        Ok(c.last_insert_rowid())
    });
    match insert {
        Ok(id) => {
            rule.id = id;
            rule.verified = true;
            Ok(rule)
        }
        Err(e) => {
            backend::change(host, &rule, true)
                .await
                .map_err(|rb| anyhow::anyhow!("{e}; rollback: {rb}"))?;
            Err(e)
        }
    }
}

async fn restore(state: &AppState, id: i64, ip: &str) -> Result<()> {
    let rule = list_managed_rules(state)?
        .into_iter()
        .find(|r| r.id == id)
        .ok_or_else(|| anyhow::anyhow!("missing firewall rule"))?;
    let host = Host::detect().await;
    let mut patch = rule.clone();
    let missing = host
        .missing_protocols(&rule)
        .ok_or_else(|| anyhow::anyhow!("rule backend changed or rule was modified"))?;
    patch.protocol = match missing.as_slice() {
        [] => bail!("rule already present"),
        [only] => (*only).to_owned(),
        _ => "any".to_owned(),
    };
    validate_port(&rule.port)?;
    validate_protocol(&rule.protocol)?;
    validate_source(&rule.source)?;
    validate_action(&rule.action)?;
    check_management_access(
        state,
        &rule.port,
        &patch.protocol,
        &rule.action,
        &rule.source,
        ip,
    )
    .await?;
    backend::change(&host, &patch, false).await
}

async fn forget(state: &AppState, id: i64) -> Result<()> {
    let mut rules = list_managed_rules(state)?;
    let rule = rules
        .iter_mut()
        .find(|r| r.id == id)
        .ok_or_else(|| anyhow::anyhow!("no such firewall record"))?;

    let host = Host::detect().await;
    backend::refresh(&host, std::slice::from_mut(rule)).await;
    ensure!(
        rule.forgettable,
        "cannot verify that the rule is absent from this host"
    );
    backend::verify_absent(rule).await?;
    state.db.with_conn(|c| {
        let n = c.execute(
            "DELETE FROM firewall_rules WHERE id=?1 AND marker=?2",
            params![id, rule.marker],
        )?;
        ensure!(n == 1, "firewall record changed");
        Ok(())
    })
}

async fn delete(state: &AppState, rule: &ManagedFirewallRule, ip: &str) -> Result<()> {
    let id = rule.id;
    let host = Host::detect().await;
    ensure!(
        host.owns(rule),
        "rule backend changed or ownership cannot be verified"
    );
    if host.manager == "iptables" {
        ensure!(
            host.missing_protocols(rule).is_some_and(|p| p.is_empty()),
            "rule changed; refresh before deletion"
        );
    }
    if rule.action == "allow" && host.enabled {
        check_management_access(state, &rule.port, &rule.protocol, "deny", &rule.source, ip)
            .await?;
    }
    backend::change(&host, rule, true).await?;
    let deleted = state.db.with_conn(|c| {
        let n = c.execute(
            "DELETE FROM firewall_rules WHERE id=?1 AND marker=?2",
            params![id, rule.marker],
        )?;
        ensure!(n == 1, "rule changed before deletion");
        Ok(())
    });
    if let Err(e) = deleted {
        backend::change(&host, rule, false)
            .await
            .map_err(|rb| anyhow::anyhow!("{e}; rollback: {rb}"))?;
        return Err(e);
    }
    Ok(())
}
