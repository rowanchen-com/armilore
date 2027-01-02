//! Creation, remark edits and in-place rotation of user-managed certificates.

use super::import::{Import, SelfSigned};
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::sites::apply;
use crate::state::AppState;
use crate::tls::{CertificatePair, panel::Prepared};
use anyhow::{Context, Result, ensure};
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::json;

pub(super) async fn create(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<Import>,
) -> ApiResult {
    save(
        state,
        None,
        user.username,
        client_ip(&headers),
        Input::Manual(req),
    )
    .await
}

pub(super) async fn self_signed(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SelfSigned>,
) -> ApiResult {
    save(
        state,
        None,
        user.username,
        client_ip(&headers),
        Input::Generate(req),
    )
    .await
}

pub(super) async fn reissue(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SelfSigned>,
) -> ApiResult {
    save(
        state,
        Some(id),
        user.username,
        client_ip(&headers),
        Input::Generate(req),
    )
    .await
}

pub(super) async fn update(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<Import>,
) -> ApiResult {
    save(
        state,
        Some(id),
        user.username,
        client_ip(&headers),
        Input::Manual(req),
    )
    .await
}

enum Input {
    Manual(Import),
    Generate(SelfSigned),
}

async fn save(
    state: AppState,
    id: Option<i64>,
    actor: String,
    ip: String,
    mut input: Input,
) -> ApiResult {
    let (source, name, description, expected) = match &mut input {
        Input::Manual(req) => (
            "manual",
            req.name.trim().to_owned(),
            req.description.take(),
            req.fingerprint.take(),
        ),
        Input::Generate(req) => (
            "self_signed",
            String::new(),
            req.description.take(),
            req.fingerprint.take(),
        ),
    };
    let description = description.as_deref().map(str::trim);
    if description.is_some_and(|s| s.chars().count() > 1000 || s.contains('\0')) {
        return Err(ApiError::bad_request("invalid certificate description"));
    }
    if let Some(id) = id
        && matches!(&input, Input::Manual(req) if !req.has_material())
    {
        let description =
            description.ok_or_else(|| ApiError::bad_request("invalid certificate description"))?;
        let rows = state.db.with_conn(|c| {
            Ok(c.execute(
                "UPDATE certificates SET description=?1 WHERE id=?2",
                params![description, id],
            )?)
        })?;
        if rows != 1 {
            return Err(ApiError::not_found("certificate not found"));
        }
        state.db.log_operation(
            "certificate",
            "update",
            &id.to_string(),
            &actor,
            &ip,
            "success",
        );
        return ok_value(json!({"id":id}));
    }
    let ca_id = match &input {
        Input::Generate(req) => req.ca_id,
        _ => None,
    };
    let context = state.clone();
    let pair = tokio::task::spawn_blocking(move || match input {
        Input::Manual(req) => req.parse(),
        Input::Generate(req) => req.generate(&context),
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))??;
    let Some(id) = id else {
        let id = state.db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            let id = pair.insert(&tx, source, &name, description.unwrap_or_default())?;
            if let Some(ca_id) = ca_id {
                tx.execute(
                    "UPDATE certificates SET ca_id=?2 WHERE id=?1",
                    params![id, ca_id],
                )?;
            }
            tx.commit()?;
            Ok(id)
        })?;
        state.db.log_operation(
            "certificate",
            "create",
            &id.to_string(),
            &actor,
            &ip,
            "success",
        );
        return ok_value(json!({"id":id, "fingerprint":pair.leaf.fingerprint}));
    };
    let change = Replacement {
        ca_id,
        id,
        source,
        expected,
        description: description.map(str::to_owned),
    };
    let fingerprint = pair.leaf.fingerprint.clone();
    // Finish or roll back even if the request disconnects during a reload.
    let task = tokio::spawn(async move {
        let result = change
            .apply(&state, pair)
            .await
            .and_then(|_| crate::tls::publish::enqueue(&state, id));
        state.db.log_operation(
            "certificate",
            "update",
            &id.to_string(),
            &actor,
            &ip,
            if result.is_ok() { "success" } else { "failed" },
        );
        result
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?
    .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(json!({"id":id, "fingerprint":fingerprint, "task_id":task}))
}

#[derive(Deserialize)]
pub(super) struct Publication {
    fingerprint: String,
    push_dir: String,
    post_hook: String,
    #[serde(default)]
    confirmed: bool,
}

pub(super) async fn publish(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, i64)>,
    crate::http::extract::AdminSession(user): crate::http::extract::AdminSession,
    headers: HeaderMap,
    Json(req): Json<Publication>,
) -> ApiResult {
    let dir = req.push_dir.trim();
    let hook = req.post_hook.trim();
    if !(hook.is_empty() && dir.is_empty()) && !req.confirmed {
        return Err(ApiError::bad_request(
            "explicit publication confirmation required",
        ));
    }
    let _lease = crate::ops::lock_resource("certificate-push").await;
    crate::tls::publish::validate(&state, dir, hook)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    state.db.try_log_operation(
        "certificate",
        "configure_publish",
        &format!("#{id} {dir} {hook}"),
        &user.username,
        &client_ip(&headers),
        "requested",
    )?;
    let changed=state.db.with_conn(|c|Ok(c.execute("UPDATE certificates SET push_dir=?2,post_hook=?3 WHERE id=?1 AND fingerprint=?4 AND (?2='' OR NOT EXISTS(SELECT 1 FROM certificates WHERE id<>?1 AND push_dir=?2))",
        params![id,dir,hook,req.fingerprint])?))?;
    state.db.log_operation(
        "certificate",
        "configure_publish",
        &id.to_string(),
        &user.username,
        &client_ip(&headers),
        if changed == 1 { "success" } else { "failed" },
    );
    if changed != 1 {
        return Err(ApiError::conflict(
            "certificate changed or push directory already in use",
        ));
    }
    let task = crate::tls::publish::enqueue(&state, id)?;
    ok_value(json!({"id":id,"task_id":task}))
}

struct Replacement {
    ca_id: Option<i64>,
    id: i64,
    source: &'static str,
    expected: Option<String>,
    description: Option<String>,
}

impl Replacement {
    async fn apply(&self, state: &AppState, pair: CertificatePair) -> Result<()> {
        let _sites = apply::lock().await;
        let (bound, previous, old_pem): (bool, String, String) = state.db.with_conn(|c| {
            c.query_row(
                "SELECT bound_panel,fingerprint,cert_pem FROM certificates WHERE id=?1 AND source=?2",
                params![self.id, self.source],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?
            .context("certificate not found")
        })?;
        ensure!(
            self.expected.as_ref().is_none_or(|fp| fp == &previous),
            "certificate fingerprint changed"
        );
        let old_domain = crate::tls::site_certificate(&old_pem)
            .ok()
            .map(|leaf| leaf.primary_domain);
        let write = |c: &Connection, pair: &CertificatePair| {
            self.write(c, pair, bound, &previous, old_domain.as_deref())
        };
        if bound {
            let _guard = crate::update::lock_access_change(state)?;
            let panel =
                Prepared::prepare(state, pair, Some(self.id), self.source == "self_signed").await?;
            apply::replace_certificate(state, self.id, &panel.pair, || {
                panel.install_with(state, |c| write(c, &panel.pair))
            })
            .await
        } else {
            apply::replace_certificate(state, self.id, &pair, || {
                state.db.with_conn(|c| {
                    let tx = c.unchecked_transaction()?;
                    write(&tx, &pair)?;
                    tx.commit()?;
                    Ok(())
                })
            })
            .await
        }
    }

    fn write(
        &self,
        c: &Connection,
        pair: &CertificatePair,
        bound: bool,
        previous: &str,
        old_domain: Option<&str>,
    ) -> Result<()> {
        let leaf = &pair.leaf;
        // A concurrent panel selection must never silently become associated
        // with a different certificate than the one the operator reviewed.
        let rows = c.execute(
            "UPDATE certificates SET domains_json=?2,issuer=?3,fingerprint=?4,
             not_before=?5,not_after=?6,cert_pem=?7,key_pem=?8,description=coalesce(?9,description),
             ca_id=?15, name=CASE WHEN source='self_signed' OR name=?14 THEN ?10 ELSE name END
             WHERE id=?1 AND source=?11 AND bound_panel=?12 AND fingerprint=?13",
            params![
                self.id,
                serde_json::to_string(&leaf.domains)?,
                leaf.issuer,
                leaf.fingerprint,
                leaf.not_before,
                leaf.not_after,
                pair.cert_pem,
                pair.key_pem,
                self.description,
                leaf.primary_domain,
                self.source,
                bound,
                previous,
                old_domain,
                self.ca_id
            ],
        )?;
        ensure!(rows == 1, "certificate fingerprint changed");
        c.execute(
            "UPDATE website_applications SET certificate_fingerprint=?2,updated_at=unixepoch()
             WHERE website_id IN (SELECT id FROM websites WHERE enabled=1 AND custom_config=''
                AND json_extract(spec_json,'$.certificate_id')=?1)",
            params![self.id, leaf.fingerprint],
        )?;
        Ok(())
    }
}

#[derive(Default, Deserialize)]
pub(super) struct ApplyPanel {
    fingerprint: Option<String>,
}

pub(super) async fn apply_panel(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    req: Option<Json<ApplyPanel>>,
) -> ApiResult {
    let _guard =
        crate::update::lock_access_change(&state).map_err(|e| ApiError::conflict(e.to_string()))?;
    let expected = req.and_then(|Json(req)| req.fingerprint);
    let result = Prepared::library(&state, id, expected.as_deref())
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))
        .and_then(|prepared| prepared.install(&state).map_err(ApiError::from));
    state.db.log_operation(
        "certificate",
        "apply",
        &id.to_string(),
        &user.username,
        &client_ip(&headers),
        if result.is_ok() { "success" } else { "failed" },
    );
    result?;
    ok_value(json!({"id":id,"applied":state.panel_tls.is_some()}))
}
