//! Discover running and stopped replicas by label without reading external Compose files.
use super::{Action, Layout, project_file, run, valid_name};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::Path};

#[derive(Clone, Deserialize, Serialize)]
pub(in crate::docker) struct Member {
    pub(in crate::docker) id: String,
    pub(in crate::docker) name: String,
    state: String,
    pub(in crate::docker) service: String,
}

async fn query<T: DeserializeOwned>(project: &str, format: &str) -> Result<Vec<T>> {
    ensure!(valid_name(project), "invalid Compose project name");
    let filter = format!("label=com.docker.compose.project={project}");
    let output = run(
        &[
            "ps",
            "-a",
            "--no-trunc",
            "--filter",
            &filter,
            "--format",
            format,
        ],
        8,
        4 * 1024 * 1024,
    )
    .await?;
    Ok(output
        .lines()
        .filter(|s| !s.trim().is_empty())
        .map(serde_json::from_str)
        .collect::<serde_json::Result<_>>()?)
}

/// Include paused and restarting replicas. Both can resume writing to the app directory.
pub(crate) async fn active_app_members(instance: &str) -> Result<Vec<String>> {
    let project = format!("armilore-{instance}");
    Ok(members(&project)
        .await?
        .into_iter()
        .filter(|m| !matches!(m.state.as_str(), "created" | "exited"))
        .map(|m| m.name)
        .collect())
}

// Live logs only need member identity, service and state.
pub(in crate::docker) async fn members(project: &str) -> Result<Vec<Member>> {
    let mut list: Vec<Member> = query(
        project,
        r#"{"id":{{json .ID}},"name":{{json .Names}},"state":{{json .State}},"service":{{json (.Label "com.docker.compose.service")}}}"#,
    )
    .await?;
    list.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(list)
}

#[derive(Deserialize, Serialize)]
struct Replica {
    #[serde(flatten)]
    member: Member,
    image: String,
    ports: String,
    status: String,
    oneoff: bool,
    #[serde(skip_serializing)]
    config: String,
}

type Services = BTreeMap<String, Vec<Replica>>;

async fn services(project: &str) -> Result<Services> {
    let list: Vec<Replica> = query(
        project,
        concat!(
            r#"{"id":{{json .ID}},"name":{{json .Names}},"state":{{json .State}},"#,
            r#""image":{{json .Image}},"ports":{{json .Ports}},"status":{{json .Status}},"#,
            r#""oneoff":{{eq (lower (.Label "com.docker.compose.oneoff")) "true"}},"#,
            r#""service":{{json (.Label "com.docker.compose.service")}},"#,
            r#""config":{{json (.Label "com.docker.compose.project.config_files")}}}"#
        ),
    )
    .await?;
    let mut groups = Services::new();
    for replica in list {
        groups
            .entry(replica.member.service.clone())
            .or_default()
            .push(replica);
    }
    for group in groups.values_mut() {
        group.sort_by(|a, b| a.member.name.cmp(&b.member.name));
    }
    Ok(groups)
}

fn owned(groups: &Services, file: &Path) -> bool {
    file.is_file()
        && groups
            .values()
            .flatten()
            .all(|r| file.to_str() == Some(r.config.as_str()))
}

pub(super) async fn replica_ids(project: &str, service: &str, file: &Path) -> Result<Vec<String>> {
    let mut groups = services(project).await?;
    ensure!(
        owned(&groups, file),
        "external Compose project is read-only"
    );
    let replicas = groups.remove(service).unwrap_or_default();
    ensure!(
        replicas.len() <= 100
            && replicas
                .iter()
                .all(|r| !r.oneoff && crate::docker::hex_id(&r.member.id)),
        "review the replica count or remove one-off containers first"
    );
    let mut ids: Vec<_> = replicas.into_iter().map(|r| r.member.id).collect();
    ids.sort_unstable();
    Ok(ids)
}

fn affected<'a>(replicas: &'a [Replica], verb: &str) -> Vec<&'a str> {
    replicas
        .iter()
        .filter(|r| {
            !r.oneoff
                && match verb {
                    "start" => matches!(r.member.state.as_str(), "created" | "exited"),
                    "stop" => matches!(r.member.state.as_str(), "running" | "restarting"),
                    "restart" => r.member.state == "running",
                    _ => false,
                }
        })
        .map(|r| r.member.id.as_str())
        .collect()
}

pub(in crate::docker) async fn read(layout: &Layout, project: &str) -> Result<Value> {
    let groups = services(project).await?;
    let managed = project_file(&layout.docker_dir.join("compose"), project)
        .is_ok_and(|file| owned(&groups, &file));
    let rows: Vec<Value> = groups
        .iter()
        .map(|(service, replicas)| {
            let mut actions = serde_json::Map::new();
            if managed && valid_name(service) {
                for verb in ["start", "stop", "restart"] {
                    let ids = affected(replicas, verb);
                    if !ids.is_empty() {
                        actions.insert(verb.into(), json!(ids));
                    }
                }
            }
            json!({"name":service,"replicas":replicas,"actions":actions})
        })
        .collect();
    let recovery = if super::project_name(project) {
        super::rollout::recovery(layout, project)?
    } else {
        Value::Null
    };
    Ok(json!({"managed":managed,"services":rows,"rollout":managed, "recovery":recovery}))
}

pub(super) fn validate(req: &Action) -> Result<()> {
    ensure!(valid_name(&req.value), "invalid Compose service name");
    req.validate_targets()?;
    if req.replica_only {
        ensure!(
            req.targets.len() == 1 && req.confirm == req.targets[0],
            "confirm the selected container"
        );
    } else {
        ensure!(req.confirm == req.value, "confirm the Compose service name");
    }
    Ok(())
}

// Compose may group containers from different files under the same project name.
// Never apply a project-wide command based on a single row from "compose ls".
pub(super) async fn verify_project(name: &str, file: &Path, deployed: bool) -> Result<()> {
    let configs: Vec<String> = query(
        name,
        r#"{{json (.Label "com.docker.compose.project.config_files")}}"#,
    )
    .await?;
    let has_containers = !configs.is_empty();
    ensure!(
        has_containers == deployed,
        "Compose project changed; refresh before retrying"
    );
    ensure!(
        configs
            .iter()
            .all(|config| Some(config.as_str()) == file.to_str()),
        "project includes externally managed containers"
    );
    Ok(())
}

pub(super) async fn operate(
    req: &Action,
    file: &Path,
    publish: &(dyn Fn(String) + Sync),
) -> Result<String> {
    let verb = match req.action.as_str() {
        "compose.service.start" => "start",
        "compose.service.stop" => "stop",
        "compose.service.restart" => "restart",
        _ => anyhow::bail!("invalid service operation"),
    };
    let groups = services(&req.target).await?;
    ensure!(
        owned(&groups, file),
        "external Compose project is read-only"
    );
    let replicas = groups
        .get(&req.value)
        .ok_or_else(|| anyhow::anyhow!("service no longer exists"))?;
    let ids = affected(replicas, verb);
    ensure!(
        !ids.is_empty()
            && (req.replica_only || ids.len() == req.targets.len())
            && req.targets.iter().all(|id| ids.contains(&id.as_str())),
        "service replicas changed; refresh the project and confirm again"
    );

    // Use the confirmed immutable IDs, never a project-wide command or dependencies.
    let task = crate::tasks::DOCKER_TASK.try_with(|id| *id).ok();
    req.run_targets(
        verb,
        task,
        |report| {
            publish(report.to_owned());
            Ok(())
        },
        crate::docker::batch::perform_container,
    )
    .await
}
