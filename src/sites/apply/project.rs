//! The managed upstream travels with the site definition. Link metadata is
//! always derived from a verified service unit or the last committed route.
use super::{Site, SiteOptions, prepare_site};
use crate::{host::projects, state::AppState};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Deserialize, Serialize)]
struct Route {
    upstream: String,
    project: Option<projects::Binding>,
}

impl Route {
    fn current(site: &Site) -> Result<Self, String> {
        let upstream = site.spec["proxy_pass"]
            .as_str()
            .unwrap_or("http://127.0.0.1:3000")
            .to_owned();
        let project = site
            .spec
            .get("project")
            .cloned()
            .map(serde_json::from_value)
            .transpose()
            .map_err(|err| format!("invalid project binding: {err}"))?;
        Ok(Self { upstream, project })
    }

    fn set(self, spec: &mut Value) {
        spec["proxy_pass"] = json!(self.upstream);
        if let Some(project) = self.project {
            spec["project"] = json!(project);
        } else if let Some(obj) = spec.as_object_mut() {
            obj.remove("project");
        }
    }
}

pub(crate) fn link(
    spec: &mut Value,
    previous: Option<&Site>,
    binding: projects::Binding,
    project: &projects::Project,
) -> Result<(), String> {
    if let Some(old) = previous {
        spec["previous_proxy"] = json!(Route::current(old)?);
    }
    Route {
        upstream: project.upstream(),
        project: Some(binding),
    }
    .set(spec);
    Ok(())
}

/// Ignore client-provided identities even when submitted by the regular site editor.
pub(crate) fn preserve(
    spec: &mut Value,
    kind: &str,
    previous: Option<&Site>,
) -> Result<(), String> {
    let Some(obj) = spec.as_object_mut() else {
        return Err("invalid website definition".into());
    };
    obj.remove("project");
    obj.remove("previous_proxy");
    obj.remove("previous_project");
    let Some(old) = previous.filter(|old| kind == "proxy" && old.site_type == "proxy") else {
        return Ok(());
    };
    if spec["proxy_pass"] == old.spec["proxy_pass"] {
        for key in ["project", "previous_proxy"] {
            if let Some(link) = old.spec.get(key) {
                spec[key] = link.clone();
            }
        }
    } else if old.spec.get("project").is_some() {
        spec["previous_proxy"] = json!(Route::current(old)?);
    }
    Ok(())
}

impl Site {
    pub(crate) async fn check_project(&self) -> Result<Option<Vec<projects::Health>>, String> {
        if !self.enabled
            || self.site_type != "proxy"
            || !self.custom_config.is_empty()
            || self.in_maintenance()
        {
            return Ok(None);
        }
        let Some(binding) = self.spec.get("project") else {
            return Ok(None);
        };
        let project: projects::Binding = serde_json::from_value(binding.clone())
            .map_err(|err| format!("invalid project binding: {err}"))?;
        let upstream = self.spec["proxy_pass"]
            .as_str()
            .ok_or("missing project upstream")?;
        let domain = crate::sites::nginx::normalize_site_domain(&self.primary_domain)
            .map_err(|err| err.to_string())?;
        let options = SiteOptions::parse(&self.spec, &domain, &self.site_type)
            .map_err(|err| err.to_string())?;
        let hosts = std::iter::once(domain)
            .chain(options.aliases)
            .filter(|host| {
                !options
                    .redirects
                    .iter()
                    .any(|rule| rule.redirects_host(host))
            })
            .collect();
        project
            .check(upstream, hosts, options.certificate_id.is_some())
            .await
            .map(Some)
            .map_err(|err| format!("project {}: {err}", project.name))
    }

    /// The saved bytes alone are never interpreted as a new project ID. Only
    /// a byte-for-byte match with the regenerated previous route restores it.
    pub(crate) fn raw_candidate(
        &self,
        state: &AppState,
        generated: &str,
        body: &str,
    ) -> Result<Self, String> {
        let mut next = self.clone();
        next.custom_config.clear();
        if body == generated && self.custom_config.is_empty() {
            return Ok(next);
        }
        if self.site_type == "proxy" {
            let current = Route::current(self)?;
            if let Some(previous) = self.spec.get("previous_proxy") {
                let previous: Route =
                    serde_json::from_value(previous.clone()).map_err(|e| e.to_string())?;
                let mut candidate = next.clone();
                previous.set(&mut candidate.spec);
                if prepare_site(state, &candidate)?.config == body {
                    candidate.spec["previous_proxy"] = json!(current);
                    return Ok(candidate);
                }
            }
            if current.project.is_some() {
                next.spec["previous_proxy"] = json!(current);
                if let Some(obj) = next.spec.as_object_mut() {
                    obj.remove("project");
                }
            }
        }
        if body != generated {
            next.custom_config = crate::auth::sha256_hex(body);
        }
        Ok(next)
    }
}
