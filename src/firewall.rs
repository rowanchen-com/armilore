//! Host firewall management: live detection (`ufw`, `firewall-cmd`, `iptables`, `ip6tables`,
//! `nft`), persisted panel-managed rules (`firewall_rules`), enable/disable toggle, and
//! validated rule CRUD routed through [`crate::ops::run_audited`].

mod addresses;
pub(crate) mod agent;
mod backend;
mod commands;
pub(crate) mod exposure;
mod fail2ban;
mod forwarding;
mod management;
mod ping;
mod policy;
mod rules;
pub(crate) mod safety;
mod status;
mod steps;
mod validation;

pub(crate) use addresses::{CreateIpRuleRequest, list_ip_rules};
pub(crate) use fail2ban::{Fail2banActionRequest, fail2ban_status};
pub(crate) use forwarding::{CreateForwardRequest, list_forwards};
pub(crate) use ping::ping_status;
pub(crate) use status::collect_firewall_status;

use crate::state::AppState;
use anyhow::Result;
use backend::Host;
use management::check_management_access;
pub(crate) use management::panel_ports;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use validation::{
    validate_action, validate_comment, validate_port, validate_protocol, validate_source,
};

/// Identity for a single audited change, shared by the HTTP and MCP entry points.
pub(crate) struct Operator {
    state: AppState,
    actor: String,
    ip: String,
}

impl Operator {
    pub(crate) fn new(state: AppState, actor: String, ip: String) -> Self {
        Self { state, actor, ip }
    }

    async fn audited<T>(
        &self,
        action: &str,
        target: &str,
        work: impl Future<Output = Result<T>>,
    ) -> Result<T> {
        crate::ops::run_audited(
            &self.state.db,
            "firewall",
            crate::ops::Audit {
                scope: "firewall",
                action,
                target,
                actor: &self.actor,
                ip: &self.ip,
            },
            || work,
        )
        .await
    }

    /// Check under the same lock as the change. Only switch decisions may run
    /// while a rollback timer is armed.
    async fn apply<T>(
        &self,
        action: &str,
        target: &str,
        work: impl Future<Output = Result<T>>,
    ) -> Result<T> {
        self.audited(action, target, async {
            safety::ensure_idle(&self.state)?;
            work.await
        })
        .await
    }

    pub(crate) async fn toggle(self, req: ToggleFirewallRequest) -> Result<Value> {
        let target = if req.enabled { "enable" } else { "disable" };
        self.audited("toggle", target, safety::begin(&self.state, &req))
            .await
    }

    pub(crate) async fn decide(self, id: String, keep: bool) -> Result<()> {
        let action = if keep { "confirm" } else { "revert" };
        self.audited(action, "switch", safety::decide(&self.state, &id, keep))
            .await
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ManagedFirewallRule {
    pub id: i64,
    pub port: String,
    pub protocol: String,
    pub action: String,
    pub source: String,
    pub comment: String,
    pub created_at: i64,
    pub backend: String,
    pub zone: String,
    pub marker: String,
    #[serde(default)]
    pub verified: bool,
    #[serde(default)]
    pub restorable: bool,
    #[serde(default)]
    pub forgettable: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateFirewallRuleRequest {
    pub port: String,
    #[serde(default = "default_protocol")]
    pub protocol: String,
    #[serde(default = "default_action")]
    pub action: String,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub comment: String,
}

#[derive(Debug, Deserialize)]
pub struct ToggleFirewallRequest {
    pub backend: String,
    pub enabled: bool,
}

fn default_protocol() -> String {
    "tcp".to_string()
}

fn default_action() -> String {
    "allow".to_string()
}
