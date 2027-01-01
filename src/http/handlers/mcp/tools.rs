//! MCP tool definitions, JSON input schemas, and tool execution dispatcher.

use crate::firewall::{CreateFirewallRuleRequest, Operator, collect_firewall_status};
use crate::http::handlers::apps;
use crate::state::AppState;
use rusqlite::params;
use serde_json::{Value, json};

pub(super) const MCP_PROTOCOL_VERSION: &str = "2025-03-26";
const APP_ACTIONS: &[&str] = &["start", "stop", "restart", "reload"];

pub(super) struct McpToolDef {
    pub(super) name: &'static str,
    pub(super) scope: &'static str,
    pub(super) description: &'static str,
    pub(super) input_schema: fn() -> Value,
}

fn empty_schema() -> Value {
    json!({
        "type": "object",
        "properties": {},
        "additionalProperties": false
    })
}

fn tasks_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "limit": { "type": "integer", "minimum": 1, "maximum": 100, "description": "Maximum number of recent tasks to return (default 20)" }
        },
        "additionalProperties": false
    })
}

fn logs_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "limit": { "type": "integer", "minimum": 1, "maximum": 100, "description": "Maximum number of audit log entries to return (default 30)" },
            "scope": { "type": "string", "description": "Optional scope filter (e.g. app, website, firewall, mcp)" }
        },
        "additionalProperties": false
    })
}

fn app_operate_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "install_id": { "type": "integer", "description": "Installed instance ID from armilore.apps.installed" },
            "action": { "type": "string", "enum": APP_ACTIONS, "description": "Lifecycle operation to execute" }
        },
        "required": ["install_id", "action"],
        "additionalProperties": false
    })
}

fn firewall_rule_add_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "port": { "type": "string", "description": "Port number or range, e.g. '443' or '8000:8080'" },
            "protocol": { "type": "string", "enum": ["tcp", "udp", "any"], "default": "tcp" },
            "action": { "type": "string", "enum": ["allow", "deny"], "default": "allow" },
            "source": { "type": "string", "default": "0.0.0.0/0", "description": "Source IP or CIDR (0.0.0.0/0 for any)" },
            "comment": { "type": "string", "description": "Optional rule note" }
        },
        "required": ["port"],
        "additionalProperties": false
    })
}

/// Complete registry of real tools served over the Streamable HTTP MCP gateway.
pub(super) const MCP_TOOLS: &[McpToolDef] = &[
    McpToolDef {
        name: "armilore.overview",
        scope: "read",
        description: "Get live host CPU, memory, disk, load, network metrics and panel resource counts",
        input_schema: empty_schema,
    },
    McpToolDef {
        name: "armilore.apps.list",
        scope: "read",
        description: "List available App Store catalog packages and installation counts",
        input_schema: empty_schema,
    },
    McpToolDef {
        name: "armilore.apps.installed",
        scope: "read",
        description: "List Compose application instances, capabilities, lifecycle operations, ports, directories and container status",
        input_schema: empty_schema,
    },
    McpToolDef {
        name: "armilore.websites.list",
        scope: "read",
        description: "List configured websites, domains, runtimes and Nginx apply status",
        input_schema: empty_schema,
    },
    McpToolDef {
        name: "armilore.certificates.list",
        scope: "read",
        description: "List TLS certificates, issuers and expiration timestamps",
        input_schema: empty_schema,
    },
    McpToolDef {
        name: "armilore.containers.list",
        scope: "read",
        description: "List Docker containers, images, states and port bindings",
        input_schema: empty_schema,
    },
    McpToolDef {
        name: "armilore.firewall.status",
        scope: "read",
        description: "Inspect detected firewall backend, enabled state and managed port rules",
        input_schema: empty_schema,
    },
    McpToolDef {
        name: "armilore.tasks.list",
        scope: "read",
        description: "List recent jobs with their target, status and timestamps",
        input_schema: tasks_schema,
    },
    McpToolDef {
        name: "armilore.logs.list",
        scope: "read",
        description: "Query recent panel operation logs by resource",
        input_schema: logs_schema,
    },
    McpToolDef {
        name: "armilore.apps.operate",
        scope: "write",
        description: "Start, stop, restart or reload an installed Compose application when the instance supports the action",
        input_schema: app_operate_schema,
    },
    McpToolDef {
        name: "armilore.firewall.rule.add",
        scope: "write",
        description: "Add a validated allow/deny port rule to the host firewall",
        input_schema: firewall_rule_add_schema,
    },
    McpToolDef {
        name: "armilore.backups.create",
        scope: "write",
        description: "Create an integrity-verified SQLite panel database snapshot backup",
        input_schema: empty_schema,
    },
];

pub(super) async fn execute_mcp_tool(
    state: &AppState,
    key_name: &str,
    ip: &str,
    tool_name: &str,
    args: &Value,
) -> anyhow::Result<Value> {
    match tool_name {
        "armilore.overview" => {
            let snap = state.telemetry.snapshot();
            // MCP is consumed by automation. Returning zero on a catalog or
            // database read failure would make an unhealthy host look empty
            // and could trigger the wrong remediation.
            let catalog = state.catalog.clone();
            let catalog_count =
                crate::catalog::read_checkout(move || catalog.catalog_count()).await??;
            let catalog_sync = state.catalog.dashboard_sync_status()?;
            let inventory = state.telemetry.inventory()?;
            Ok(json!({
                "host": snap.host,
                "cpu": snap.cpu,
                "memory": snap.memory,
                "load": snap.load,
                "disks": snap.disks,
                "summary": {
                    "catalog_apps": catalog_count,
                    "installed_apps": inventory.installed,
                    "websites": inventory.websites,
                    "databases": inventory.databases,
                    "containers": state.telemetry.container_count(),
                    "schedules": inventory.schedules,
                    "open_alerts": inventory.open_alerts,
                },
                "catalog_sync": catalog_sync,
            }))
        }
        "armilore.apps.list" => {
            let catalog = state.catalog.clone();
            let pkgs: Vec<Value> = crate::catalog::read_checkout(move || catalog.list_packages())
                .await??
                .into_iter()
                .map(|p| {
                    json!({
                        "id": p.id,
                        "name": p.name,
                        "version": p.version,
                        "group": p.group,
                        "kind": p.kind,
                        "deployment": p.deployment,
                        "capabilities": p.capabilities,
                        "installed": p.installed,
                        "installed_count": p.installed_count
                    })
                })
                .collect();
            Ok(
                json!({ "catalog_available": !pkgs.is_empty(), "count": pkgs.len(), "packages": pkgs }),
            )
        }
        "armilore.apps.installed" => {
            let catalog = state.catalog.clone();
            let items: Vec<Value> =
                crate::catalog::read_checkout(move || catalog.list_installed_instances())
                    .await??
                    .into_iter()
                    .map(|i| {
                        let actions = i
                            .actions
                            .iter()
                            .map(|action| action.id.as_str())
                            .filter(|id| APP_ACTIONS.contains(id))
                            .collect::<Vec<_>>();
                        json!({
                            "install_id": i.install_id,
                            "installed_at": i.installed_at,
                            "package": i.package,
                            "name": i.name,
                            "app_name": i.app_name,
                            "version": i.version,
                            "image_tag": i.image_tag,
                            "deployment": i.deployment,
                            "capabilities": i.capabilities,
                            "actions": actions,
                            "runner_available": i.runner_available,
                            "service_status": i.service_status,
                            "port": i.port,
                            "install_dir": i.install_dir,
                            "catalog_missing": i.catalog_missing
                        })
                    })
                    .collect();
            Ok(json!({ "count": items.len(), "instances": items }))
        }
        "armilore.websites.list" => {
            let sites = state.db.with_conn(|c| {
                let mut stmt = c.prepare(
                    "SELECT w.id, w.primary_domain, w.provider, w.site_type, w.enabled,
                            COALESCE(a.status, 'draft'), COALESCE(a.config_path, ''), w.created_at
                     FROM websites w
                     LEFT JOIN website_applications a ON a.website_id = w.id
                     ORDER BY w.id DESC",
                )?;
                let rows = stmt.query_map([], |r| {
                    Ok(json!({
                        "id": r.get::<_, i64>(0)?,
                        "primary_domain": r.get::<_, String>(1)?,
                        "provider": r.get::<_, String>(2)?,
                        "site_type": r.get::<_, String>(3)?,
                        "enabled": r.get::<_, i64>(4)? != 0,
                        "apply_status": r.get::<_, String>(5)?,
                        "config_path": r.get::<_, String>(6)?,
                        "created_at": r.get::<_, i64>(7)?
                    }))
                })?;
                Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
            })?;
            Ok(json!({ "count": sites.len(), "websites": sites }))
        }
        "armilore.certificates.list" => {
            let certs = state.db.with_conn(|c| {
                let mut stmt = c.prepare(
                    "SELECT id, name, source, domains_json, issuer, not_before, not_after, created_at
                     FROM certificates ORDER BY id DESC",
                )?;
                let rows = stmt.query_map([], |r| {
                    let domains_raw: String = r.get(3)?;
                    let domains: Vec<String> =
                        serde_json::from_str(&domains_raw).unwrap_or_default();
                    Ok(json!({
                        "id": r.get::<_, i64>(0)?,
                        "name": r.get::<_, String>(1)?,
                        "source": r.get::<_, String>(2)?,
                        "domains": domains,
                        "issuer": r.get::<_, String>(4)?,
                        "not_before": r.get::<_, i64>(5)?,
                        "not_after": r.get::<_, i64>(6)?,
                        "created_at": r.get::<_, i64>(7)?
                    }))
                })?;
                Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
            })?;
            Ok(json!({ "count": certs.len(), "certificates": certs }))
        }
        "armilore.containers.list" => {
            let base = state.layout.docker_dir.join("compose");
            match crate::docker::list("containers", &base).await {
                Ok(items) => Ok(json!({
                    "available": true,
                    "count": items.len(),
                    "containers": items
                })),
                Err(err) => Ok(json!({
                    "available": false,
                    "containers": [],
                    "error": err.to_string()
                })),
            }
        }
        "armilore.firewall.status" => collect_firewall_status(state).await,
        "armilore.tasks.list" => {
            let limit = args
                .get("limit")
                .and_then(Value::as_i64)
                .unwrap_or(20)
                .clamp(1, 100);
            let tasks = state.db.with_conn(|c| {
                let mut stmt = c.prepare(
                    "SELECT id, package, action, target, status, created_at, finished_at
                     FROM tasks ORDER BY id DESC LIMIT ?1",
                )?;
                let rows = stmt.query_map([limit], |r| {
                    Ok(json!({
                        "id": r.get::<_, i64>(0)?,
                        "package": r.get::<_, String>(1)?,
                        "action": r.get::<_, String>(2)?,
                        "target": r.get::<_, String>(3)?,
                        "status": r.get::<_, String>(4)?,
                        "created_at": r.get::<_, i64>(5)?,
                        "finished_at": r.get::<_, Option<i64>>(6)?
                    }))
                })?;
                Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
            })?;
            Ok(json!({ "count": tasks.len(), "tasks": tasks }))
        }
        "armilore.logs.list" => {
            let limit = args
                .get("limit")
                .and_then(Value::as_i64)
                .unwrap_or(30)
                .clamp(1, 100);
            let scope = args
                .get("scope")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or_default();
            let logs = state.db.with_conn(|c| {
                if scope.is_empty() {
                    let mut stmt = c.prepare(
                        "SELECT id, resource, action, target, actor, client_ip, status, created_at
                         FROM operation_logs ORDER BY id DESC LIMIT ?1",
                    )?;
                    let rows = stmt.query_map([limit], |r| {
                        Ok(json!({
                            "id": r.get::<_, i64>(0)?,
                            "resource": r.get::<_, String>(1)?,
                            "action": r.get::<_, String>(2)?,
                            "target": r.get::<_, String>(3)?,
                            "actor": r.get::<_, String>(4)?,
                            "client_ip": r.get::<_, String>(5)?,
                            "status": r.get::<_, String>(6)?,
                            "created_at": r.get::<_, i64>(7)?
                        }))
                    })?;
                    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
                } else {
                    let mut stmt = c.prepare(
                        "SELECT id, resource, action, target, actor, client_ip, status, created_at
                         FROM operation_logs WHERE resource = ?1 ORDER BY id DESC LIMIT ?2",
                    )?;
                    let rows = stmt.query_map(params![scope, limit], |r| {
                        Ok(json!({
                            "id": r.get::<_, i64>(0)?,
                            "resource": r.get::<_, String>(1)?,
                            "action": r.get::<_, String>(2)?,
                            "target": r.get::<_, String>(3)?,
                            "actor": r.get::<_, String>(4)?,
                            "client_ip": r.get::<_, String>(5)?,
                            "status": r.get::<_, String>(6)?,
                            "created_at": r.get::<_, i64>(7)?
                        }))
                    })?;
                    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
                }
            })?;
            Ok(json!({ "count": logs.len(), "logs": logs }))
        }
        "armilore.apps.operate" => {
            let install_id = args
                .get("install_id")
                .and_then(Value::as_i64)
                .ok_or_else(|| anyhow::anyhow!("install_id is required"))?;
            let action_id = args
                .get("action")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .trim();
            anyhow::ensure!(
                APP_ACTIONS.contains(&action_id),
                "action must be one of start, stop, restart, reload"
            );
            let (task_id, instance) = apps::enqueue_instance(
                state.clone(),
                None,
                install_id,
                format!("mcp:{key_name}"),
                ip.to_string(),
                apps::OperateAppRequest::new(action_id.to_string(), Default::default()),
            )
            .await
            .map_err(|e| anyhow::anyhow!("{}", e.message))?;
            Ok(json!({
                "queued": true,
                "task_id": task_id,
                "instance": instance,
                "action": action_id
            }))
        }
        "armilore.firewall.rule.add" => {
            let req: CreateFirewallRuleRequest = serde_json::from_value(args.clone())
                .map_err(|e| anyhow::anyhow!("invalid firewall rule arguments: {e}"))?;
            let actor = format!("mcp:{key_name}");
            let created = Operator::new(state.clone(), actor, ip.to_owned())
                .create_rule(req)
                .await?;
            Ok(json!({ "created": created }))
        }
        "armilore.backups.create" => {
            let actor = format!("mcp:{key_name}");
            let file = crate::ops::run_audited(
                &state.db,
                "backup",
                crate::ops::Audit {
                    scope: "backup",
                    action: "create",
                    target: "mcp_snapshot",
                    actor: &actor,
                    ip,
                },
                || async { crate::backups::snapshots::backup(state.clone(), 0, 0).await },
            )
            .await?;
            Ok(json!({ "backup_file": file }))
        }
        _ => anyhow::bail!("unimplemented tool: {tool_name}"),
    }
}
