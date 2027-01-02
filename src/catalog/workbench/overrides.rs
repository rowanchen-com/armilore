//! Additional INI files are ordered by the installed manifest. An existing
//! assignment wins over the base file. Never create or populate a missing file.
use super::{codec::Codec, configuration::read};
use crate::catalog::{WorkbenchSpec, types::TuneOverride};
use anyhow::{Context, Result, ensure};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

fn paths<'a>(
    primary: &Path,
    secondary: Option<&Path>,
    spec: &'a WorkbenchSpec,
) -> Result<Vec<(PathBuf, &'a TuneOverride)>> {
    let mut paths = Vec::new();
    for layer in &spec.tune_overrides {
        let mut path = primary
            .parent()
            .context("missing configuration directory")?
            .to_path_buf();
        for part in layer.path.split('/') {
            path.push(part);
            ensure!(
                !path.is_symlink(),
                "configuration override cannot be a symlink: {}",
                path.display()
            );
        }
        ensure!(
            path != primary && Some(path.as_path()) != secondary,
            "duplicate configuration path"
        );
        if path.try_exists()? {
            paths.push((path, layer));
        }
    }
    Ok(paths)
}

#[derive(Default)]
pub(super) struct Overrides {
    pub files: Vec<OverrideFile>,
    assignments: BTreeMap<String, Assignment>,
}

pub(super) struct OverrideFile {
    pub path: PathBuf,
    pub before: String,
    pub after: String,
    section: String,
    label: String,
}

struct Assignment {
    index: usize,
    key: String,
    value: String,
}

fn codec(section: &str) -> Codec {
    if section.is_empty() {
        Codec::INI
    } else {
        Codec::SECTION_INI
    }
}

impl Overrides {
    // A named pool in a separate file must never be recreated in the
    // secondary configuration if that pool or its directives are absent.
    pub fn available(&self, spec: &WorkbenchSpec, field: &str) -> bool {
        self.assignments.contains_key(field)
            || !spec.tune_overrides.iter().any(|layer| {
                !layer.section.is_empty()
                    && layer.fields.contains_key(field)
                    && spec.tune_fields.iter().any(|f| {
                        f.key == field && f.target == "secondary" && f.section == layer.section
                    })
            })
    }

    pub fn load(primary: &Path, secondary: Option<&Path>, spec: &WorkbenchSpec) -> Result<Self> {
        let mut data = Self::default();
        for (path, layer) in paths(primary, secondary, spec)? {
            let before = read(&path).with_context(|| format!("cannot read {}", path.display()))?;
            let codec = codec(&layer.section);
            for (field, key) in &layer.fields {
                if let Some(value) = codec.lookup(&before, &layer.section, key) {
                    data.assignments.insert(
                        field.clone(),
                        Assignment {
                            index: data.files.len(),
                            key: key.clone(),
                            value,
                        },
                    );
                }
            }
            data.files.push(OverrideFile {
                path,
                after: before.clone(),
                before,
                section: layer.section.clone(),
                label: layer.path.clone(),
            });
        }
        Ok(data)
    }

    pub fn apply_to_profile(
        &self,
        values: &mut BTreeMap<String, String>,
    ) -> BTreeMap<String, String> {
        let mut sources = BTreeMap::new();
        for (field, item) in &self.assignments {
            values.insert(field.clone(), item.value.clone());
            sources.insert(field.clone(), self.files[item.index].label.clone());
        }
        sources
    }

    pub fn apply_changes(&mut self, values: &mut BTreeMap<String, String>) {
        for (field, item) in &self.assignments {
            if let Some(value) = values.remove(field) {
                let file = &mut self.files[item.index];
                file.after =
                    codec(&file.section).set_in(&file.after, &file.section, &item.key, &value);
            }
        }
    }
}
