//! HTTP boundary for managed services and projects. All mutations share one audit and lock path.
use crate::host::daemons::{
    self,
    definition::{Definition, Limits},
    lifecycle::{self, Edit},
};
use crate::host::projects;
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::json;

pub async fn list_daemons(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    ok_json(daemons::list(&state).await?)
}

#[derive(Deserialize)]
pub struct CreateDaemonRequest {
    name: String,
    based_on: Option<projects::Target>,
    #[serde(flatten)]
    definition: Definition,
}

#[derive(Deserialize)]
pub struct ResolveSource {
    name: String,
    repository: projects::git::Repository,
}

pub async fn resolve_source(
    State(state): State<AppState>,
    _: AdminUser,
    Json(request): Json<ResolveSource>,
) -> ApiResult {
    let name = daemons::valid_daemon_name(&request.name)
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    let revision = request
        .repository
        .resolve()
        .await
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    let directory = revision.destination(&state, &name)?;
    if directory.try_exists().map_err(anyhow::Error::from)? || directory.is_symlink() {
        return Err(ApiError::conflict("release directory already exists"));
    }
    ok_value(json!({"revision":revision, "working_dir":directory}))
}

#[derive(Deserialize)]
pub struct Change<T> {
    revision: String,
    #[serde(flatten)]
    body: T,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Revision {
    revision: String,
}

enum Mutation {
    Create(Box<Definition>, Option<projects::Target>),
    Edit(String, Edit),
    Control(String, String),
}

async fn mutate(
    state: AppState,
    name: String,
    actor: String,
    headers: HeaderMap,
    change: Mutation,
) -> ApiResult {
    let name =
        daemons::valid_daemon_name(&name).map_err(|e| ApiError::bad_request(e.to_string()))?;
    let action = match &change {
        Mutation::Create(_, Some(_)) => "prepare_release",
        Mutation::Create(_, None) => "create",
        Mutation::Edit(_, Edit::Definition(_)) => "edit",
        Mutation::Edit(_, Edit::Limits(_)) => "limits",
        Mutation::Control(_, act)
            if matches!(act.as_str(), "start" | "stop" | "restart" | "delete") =>
        {
            act
        }
        _ => return Err(ApiError::bad_request("unsupported service action")),
    }
    .to_owned();
    crate::http::handlers::finish_change(async move {
        let unit = daemons::unit(&name);
        crate::ops::run_audited(
            &state.db,
            "system",
            crate::ops::Audit {
                scope: "system",
                action: &action,
                target: &unit,
                actor: &actor,
                ip: &client_ip(&headers),
            },
            || async {
                match change {
                    Mutation::Create(definition, based_on) => {
                        lifecycle::create(&state, &name, *definition, based_on.as_ref(), None)
                            .await
                            .map(|_| ())
                    }
                    Mutation::Edit(revision, edit) => {
                        lifecycle::update(&state, &name, &revision, edit).await
                    }
                    Mutation::Control(revision, command) => {
                        lifecycle::control(&state, &name, &revision, &command).await
                    }
                }
            },
        )
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
        ok_value(json!({"unit":unit, "action":action, "saved":true}))
    })
    .await
}

pub async fn create_daemon(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<CreateDaemonRequest>,
) -> ApiResult {
    if req.definition.uses_git() {
        let task = daemons::release::submit(
            state,
            &req.name,
            req.definition,
            req.based_on,
            user.username,
            client_ip(&headers),
        )
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
        return ok_value(json!({"task_id":task}));
    }
    mutate(
        state,
        req.name,
        user.username,
        headers,
        Mutation::Create(Box::new(req.definition), req.based_on),
    )
    .await
}

pub async fn update_daemon(
    State(state): State<AppState>,
    Path((_entrance, name)): Path<(String, String)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<Change<Definition>>,
) -> ApiResult {
    mutate(
        state,
        name,
        user.username,
        headers,
        Mutation::Edit(req.revision, Edit::Definition(Box::new(req.body))),
    )
    .await
}

pub async fn save_daemon_limits(
    State(state): State<AppState>,
    Path((_entrance, name)): Path<(String, String)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<Change<Limits>>,
) -> ApiResult {
    mutate(
        state,
        name,
        user.username,
        headers,
        Mutation::Edit(req.revision, Edit::Limits(req.body)),
    )
    .await
}

pub async fn control_daemon(
    State(state): State<AppState>,
    Path((_entrance, name, action)): Path<(String, String, String)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<Revision>,
) -> ApiResult {
    mutate(
        state,
        name,
        user.username,
        headers,
        Mutation::Control(req.revision, action),
    )
    .await
}

pub async fn project_health(
    Path((_entrance, name)): Path<(String, String)>,
    _: AdminUser,
    Json(req): Json<Revision>,
) -> ApiResult {
    let target = projects::Target {
        name,
        revision: req.revision,
    };
    let (binding, project) =
        projects::resolve(&target).map_err(|e| ApiError::conflict(e.to_string()))?;
    let result = projects::probe(&binding.name, &project)
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_json(result)
}
