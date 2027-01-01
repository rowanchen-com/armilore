//! Resolve catalog requirements once per host, before offering a release or its options.
use super::{compare_version, types::CompatibilitySpec};
use crate::host::distro::DistroProfile;
use serde::Serialize;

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
        if !self.architectures.iter().any(|arch| arch == host.arch) {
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
