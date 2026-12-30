//! Resolve workbench controls from the recorded recipe.
use crate::catalog::{CatalogService, WorkbenchSpec};
use anyhow::Result;
use std::path::Path;

impl CatalogService {
    /// Returns the declarative `workbench:` specification declared in `<catalog>/<id>/data.yml`.
    #[cfg(test)]
    pub fn workbench_spec(&self, id: &str) -> Result<Option<WorkbenchSpec>> {
        let dir = self.catalog_dir().join(id);
        if !dir.is_dir() {
            return Ok(None);
        }
        self.recipe_workbench(id, &dir)
    }

    pub(super) fn recipe_workbench(&self, id: &str, dir: &Path) -> Result<Option<WorkbenchSpec>> {
        let raw = Self::checked_manifest(id, dir)?.raw;
        let Some(mut spec) = raw.workbench else {
            return Ok(None);
        };
        spec.has_extension_inventory = raw
            .actions
            .iter()
            .any(|a| a.id == "modules" && !a.destructive)
            && (!spec.extensions.is_empty()
                || raw
                    .actions
                    .iter()
                    .any(|a| a.id == "add" && a.fields.iter().any(|f| f.key == "extensions")));
        Ok(Some(spec))
    }
}
