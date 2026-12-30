//! Snapshot the declared services and the actual attachments together. Only
//! projects managed under docker/compose are eligible, never paths from labels.
mod definition;
mod pause;
mod source;
use super::{ProjectDocument, project_file, project_name, rollout};
use crate::{
    auth::sha256_hex,
    docker::{
        engine::Engine,
        hex_id,
        project_storage::{self, Mount, Storage},
        valid_name,
    },
    state::AppState,
};
use anyhow::{Context, Result, ensure};
pub(crate) use pause::resume_interrupted;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use source::Source;
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

#[derive(Clone, Serialize, Deserialize, PartialEq)]
pub(crate) struct Member {
    pub service: String,
    pub name: String,
    id: String,
    image: String,
    started: String,
    wait_for: Vec<String>,
    pub status: String,
}

#[derive(Serialize, Deserialize)]
pub(crate) struct Manifest {
    schema: u8,
    pub name: String,
    pub root: PathBuf,
    root_identity: String,
    document: String,
    model: String,
    services: BTreeMap<String, Vec<Mount>>,
    pub storage: Storage,
    pub members: Vec<Member>,
}

pub(crate) struct Plan {
    pub manifest: Manifest,
    pub revision: String,
    pub policy: String,
    order: Vec<String>,
}

fn hash(value: &impl Serialize) -> Result<String> {
    Ok(sha256_hex(serde_json::to_vec(value)?))
}

fn field<'a>(v: &'a Value, key: &str) -> Result<&'a str> {
    v[key]
        .as_str()
        .filter(|v| !v.is_empty())
        .with_context(|| format!("missing Compose field {key}"))
}

pub(crate) async fn names(state: &AppState) -> Result<Vec<String>> {
    let mut rows = super::projects(&state.layout.docker_dir.join("compose")).await?;
    super::rollout::protection::annotate(&state.layout, "compose", &mut rows)?;
    let mut names = rows
        .iter()
        .filter(|row| row["Managed"] == true && row["Protected"] != true)
        .filter_map(|row| row["Name"].as_str().map(str::to_owned))
        .collect::<Vec<_>>();
    names.sort_unstable();
    Ok(names)
}

pub(crate) async fn review(state: &AppState, name: &str) -> Result<Plan> {
    let file = project_file(&state.layout.docker_dir.join("compose"), name)?;
    ensure!(
        file.is_file() && file.canonicalize()? == file,
        "select a managed Compose file"
    );
    ensure!(
        rollout::recovery(&state.layout, name)?.is_null(),
        "resolve the interrupted service update first"
    );
    let root = file
        .parent()
        .context("missing project directory")?
        .to_owned();
    let root_identity = crate::backups::compose::check_directory(state, &root)?;
    let source = Source::load(&file).await?;
    let model = definition::resolve(&file, name, source.doc.text()?).await?;
    let services = definition::mounts(&model)?;
    let order = definition::start_order(&model)?;
    let engine = Engine::connect().await?;
    let list = engine.containers().await?;
    let mut members = Vec::new();
    let mut paths = vec![root.clone()];
    for row in list
        .iter()
        .filter(|v| v["Labels"]["com.docker.compose.project"] == name)
    {
        ensure!(
            members.len() < 128,
            "too many Compose replicas in one archive"
        );
        let id = field(row, "Id")?;
        ensure!(hex_id(id), "invalid container ID");
        let live = engine.inspect(id).await?;
        let labels = &live["Config"]["Labels"];
        let service = field(labels, "com.docker.compose.service")?;
        ensure!(
            labels["com.docker.compose.project"] == name
                && labels["com.docker.compose.project.config_files"].as_str() == file.to_str()
                && !labels["com.docker.compose.oneoff"]
                    .as_str()
                    .is_some_and(|v| v.eq_ignore_ascii_case("true")),
            "remove one-off or externally managed containers before backup"
        );
        let status = field(&live["State"], "Status")?;
        ensure!(
            matches!(status, "running" | "created" | "exited"),
            "stop or resume {service} before backup"
        );
        let actual = project_storage::mounted(&live, &mut paths)?;
        ensure!(
            services.get(service) == Some(&actual),
            "review {service}: persistent mounts differ from compose.yaml or include an anonymous volume"
        );
        members.push(Member {
            id: id.to_owned(),
            service: service.to_owned(),
            name: field(&live, "Name")?.trim_start_matches('/').to_owned(),
            image: field(&live, "Image")?.to_owned(),
            started: field(&live["State"], "StartedAt")?.to_owned(),
            wait_for: definition::health_dependencies(&model, service),
            status: status.to_owned(),
        });
    }
    members.sort_by(|a, b| a.id.cmp(&b.id));
    let mut all = Vec::new();
    for (service, mounts) in &services {
        for item in mounts {
            let mut mount = item.clone();
            if mount.volume {
                if !members.iter().any(|m| m.service == *service) {
                    let v = engine.volume(&mount.source).await?;
                    paths.push(PathBuf::from(field(&v, "Mountpoint")?));
                }
            } else {
                let path = PathBuf::from(&mount.source);
                ensure!(
                    path.is_absolute() && path.canonicalize()? == path,
                    "missing or indirect bind at {service} {}",
                    mount.target
                );
                paths.push(path);
            }
            mount.target = format!("{service}:{}", item.target);
            all.push(mount);
        }
    }
    let ids = members.iter().map(|m| m.id.as_str()).collect::<Vec<_>>();
    project_storage::exclusive(&list, &ids, &all, &paths)?;
    let storage = Storage::collect(state, root.clone(), all).await?;
    ensure!(
        Source::load(&file).await?.digest == source.digest
            && crate::backups::compose::check_directory(state, &root)? == root_identity,
        "Compose files changed while reading"
    );
    let manifest = Manifest {
        schema: 1,
        name: name.to_owned(),
        root,
        root_identity,
        document: source.digest.clone(),
        model: hash(&model)?,
        services,
        storage,
        members,
    };
    // Check the restore mapping before asking the operator to stop anything.
    manifest.rewrite(source, "preview", &manifest.sources("preview"))?;
    let revision = hash(&manifest)?;
    let mut images = manifest
        .members
        .iter()
        .map(|m| (&m.service, &m.image))
        .collect::<Vec<_>>();
    images.sort_unstable();
    let policy = hash(&(
        name,
        &manifest.root,
        &manifest.root_identity,
        &manifest.document,
        &manifest.model,
        &manifest.storage,
        &manifest.services,
        images,
    ))?;
    Ok(Plan {
        manifest,
        revision,
        policy,
        order,
    })
}

pub(crate) async fn destination(state: &AppState, name: &str) -> Result<PathBuf> {
    ensure!(project_name(name), "use a lowercase Compose project name");
    let file = project_file(&state.layout.docker_dir.join("compose"), name)?;
    let root = file.parent().context("missing project root")?;
    ensure!(
        !root.try_exists()?
            && !root.is_symlink()
            && rollout::recovery(&state.layout, name)?.is_null()
            && super::history::versions(&state.layout, name)?.is_empty(),
        "choose a new project name without files or history"
    );
    super::members::verify_project(name, &file, false).await?;
    Ok(root.to_owned())
}
