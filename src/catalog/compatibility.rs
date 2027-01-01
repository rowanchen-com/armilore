//! Resolve catalog requirements once per host, before offering a release or its options.
use super::{ActionSpec, compare_version, types::CompatibilitySpec};
use crate::host::distro::{DistroProfile, in_series};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Platform {
    id: String,
    series: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    min_version: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    arch: String,
}

impl Platform {
    fn matches(&self, host: &DistroProfile) -> bool {
        self.id == host.id
            && in_series(&host.version, &self.series)
            && (self.min_version.is_empty()
                || !compare_version(&host.version, &self.min_version).is_lt())
            && (self.arch.is_empty() || self.arch == host.arch)
    }
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Unavailable {
    Host,
    Platform,
    Panel,
}

impl CompatibilitySpec {
    pub(super) fn unavailable(&self, host: &DistroProfile) -> Option<Unavailable> {
        if !host.supported {
            return Some(Unavailable::Host);
        }
        if !self.architectures.iter().any(|arch| arch == host.arch)
            || (!self.platforms.is_empty() && !self.platforms.iter().any(|p| p.matches(host)))
        {
            return Some(Unavailable::Platform);
        }
        let version = crate::config::VERSION;
        if compare_version(version, &self.min_panel).is_lt()
            || (!self.max_panel.is_empty() && !compare_version(version, &self.max_panel).is_lt())
        {
            return Some(Unavailable::Panel);
        }
        None
    }
}

pub(super) fn resolve_options(actions: &mut [ActionSpec], host: &DistroProfile) {
    for field in actions.iter_mut().flat_map(|a| &mut a.fields) {
        if field.option_platforms.is_empty() {
            continue;
        }
        field.options.retain(|option| {
            field
                .option_platforms
                .get(option)
                .is_none_or(|targets| targets.iter().any(|t| t.matches(host)))
        });
        field.option_platforms.clear();
        field.display.retain(|key, _| field.options.contains(key));
        if !field.options.iter().any(|option| option == "source") {
            field.source_requirements = None;
        }
        if field
            .default
            .as_ref()
            .is_some_and(|d| !field.options.contains(d))
        {
            field.default = field.options.first().cloned();
        }
    }
}
