//! Canonicalize foreign archives into the exact format used by Prepared::unpack.
//! Never extract the uploaded bytes or copy untrusted tar headers to a restore.
pub(super) use super::reader::Format;
use super::{
    Selection,
    reader::{self, Budget, Member},
};
use crate::{
    backups::{
        project::{PROJECT, SIZES, part},
        snapshots,
    },
    ops,
};
use anyhow::{Context, Result, ensure};
use flate2::{Compression, write::GzEncoder};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{BufReader, BufWriter, Read, Write},
    os::unix::fs::OpenOptionsExt,
    path::Path,
};
use tar::{Builder, EntryType, Header};

pub(super) struct Imported {
    pub deployment: BTreeMap<String, String>,
    pub parts: Option<Vec<bool>>,
    pub sha256: String,
}

type Writer<'a> = Builder<&'a mut dyn Write>;

fn build(path: &Path, gzip: bool, write: impl FnOnce(&mut Writer<'_>) -> Result<()>) -> Result<()> {
    let file = File::options()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(path)?;
    let mut buffer = BufWriter::new(file);
    let run = |out: &mut dyn Write| -> Result<()> {
        let mut builder = Builder::new(out);
        write(&mut builder)?;
        builder.finish()?;
        Ok(())
    };
    if gzip {
        let mut encoder = GzEncoder::new(&mut buffer, Compression::fast());
        run(&mut encoder)?;
        encoder.finish()?;
    } else {
        run(&mut buffer)?;
    }
    buffer.flush()?;
    buffer.get_ref().sync_all()?;
    Ok(())
}

impl Member {
    fn append(&self, out: &mut Writer<'_>, data: &mut dyn Read) -> Result<()> {
        let mut header = Header::new_gnu();
        header.set_entry_type(if self.dir {
            EntryType::Directory
        } else {
            EntryType::Regular
        });
        header.set_mode(self.mode & 0o777);
        header.set_mtime(self.modified);
        header.set_size(self.size);
        // Data mounts can be owned by a non-root service account. Preserve
        // numeric ownership without importing names, links or privileged bits.
        header.set_uid(u64::from(self.owner.0));
        header.set_gid(u64::from(self.owner.1));
        out.append_data(&mut header, &self.name, data)?;
        Ok(())
    }
}

#[derive(Default)]
struct Layout {
    root_written: bool,
    deployment: BTreeMap<String, String>,
    project: bool,
    sizes: Option<Vec<u64>>,
    extras: BTreeMap<usize, (bool, u64)>,
}

impl Layout {
    fn application(
        &mut self,
        root: &str,
        mut item: Member,
        data: &mut dyn Read,
        out: &mut Writer<'_>,
    ) -> Result<()> {
        // ZIPs often omit directory entries. Always emit the root selected by
        // Prepared::unpack, with protected ownership even when it was implicit.
        if !self.root_written {
            Member {
                name: root.to_owned(),
                dir: true,
                size: 0,
                mode: 0o750,
                owner: (0, 0),
                modified: item.modified,
            }
            .append(out, &mut std::io::empty())?;
            self.root_written = true;
        }
        if item.dir && item.name == root {
            return Ok(());
        }
        let name = item
            .name
            .strip_prefix(root)
            .and_then(|path| path.strip_prefix('/'))
            .context("archive root must match the installed instance")?;
        if matches!(
            name,
            ".env" | "docker-compose.yml" | "docker-compose.override.yml"
        ) {
            ensure!(
                !item.dir && item.size <= 16 * 1024 * 1024,
                "invalid deployment file"
            );
            let mut bytes = Vec::new();
            data.read_to_end(&mut bytes)?;
            self.deployment
                .insert(name.to_owned(), snapshots::digest_reader(&bytes[..])?);
            item.mode = 0o600;
            item.owner = (0, 0);
            return item.append(out, &mut &bytes[..]);
        }
        ensure!(
            !matches!(
                name,
                "compose.yml"
                    | "compose.yaml"
                    | "compose.override.yml"
                    | "compose.override.yaml"
                    | "docker-compose.yaml"
                    | "docker-compose.override.yaml"
            ),
            "unexpected Compose file"
        );
        item.append(out, data)
    }

    fn component(
        &mut self,
        stage: &Path,
        root: &str,
        mut item: Member,
        data: &mut dyn Read,
        budget: &mut Budget,
        out: &mut Writer<'_>,
    ) -> Result<()> {
        ensure!(!item.dir, "invalid application archive root");
        item.mode = 0o600;
        item.owner = (0, 0);
        if item.name == SIZES {
            ensure!(item.size <= 64 * 1024, "invalid volume size list");
            let sizes: Vec<u64> = serde_json::from_reader(data)?;
            let encoded = serde_json::to_vec(&sizes)?;
            self.sizes = Some(sizes);
            item.size = encoded.len() as u64;
            return item.append(out, &mut &encoded[..]);
        }
        let is_project = item.name == PROJECT;
        let volume = item.name.starts_with("volume-");
        let index = if is_project {
            self.project = true;
            None
        } else {
            let index = item
                .name
                .split_once('-')
                .and_then(|(_, suffix)| suffix.split('.').next()?.parse().ok())
                .context("invalid project component")?;
            ensure!(
                item.name == part(index, volume),
                "unexpected project component"
            );
            Some(index)
        };
        // A temporary member is necessary because tar headers precede the
        // payload and recompression changes its size. Never use a supplied name.
        let path = stage.join("part");
        let mut bytes = 0;
        let mut entries = 0;
        build(&path, !volume, |nested| {
            let format = if volume { Format::Tar } else { Format::Gzip };
            reader::tar(data, format, budget, &mut |child, body, _| {
                entries += 1;
                bytes += child.size;
                if is_project {
                    return self.application(root, child, body, nested);
                }
                if volume {
                    ensure!(
                        (child.name == "data" && child.dir) || child.name.starts_with("data/"),
                        "unexpected Docker volume root"
                    );
                }
                child.append(nested, body)
            })
        })?;
        ensure!(entries > 0, "empty project component");
        if let Some(i) = index {
            ensure!(
                self.extras.insert(i, (volume, bytes)).is_none(),
                "duplicate project component"
            );
        }
        let mut file = crate::ops::reader::open(&path)?;
        item.size = file.metadata()?.len();
        item.append(out, &mut file)?;
        fs::remove_file(path)?;
        Ok(())
    }

    fn finish(self, bundle: bool, path: &Path) -> Result<Imported> {
        ensure!(
            self.deployment.contains_key("docker-compose.yml")
                && self.deployment.contains_key(".env"),
            "missing application deployment"
        );
        let parts = if bundle {
            let sizes = self.sizes.context("missing volume size list")?;
            ensure!(
                self.project && !sizes.is_empty() && sizes.len() == self.extras.len(),
                "incomplete project backup"
            );
            let mut parts = Vec::new();
            for (i, size) in sizes.into_iter().enumerate() {
                let &(volume, bytes) = self.extras.get(&i).context("missing project component")?;
                ensure!(
                    size == if volume { bytes } else { 0 },
                    "invalid volume size"
                );
                parts.push(volume);
            }
            Some(parts)
        } else {
            None
        };
        Ok(Imported {
            deployment: self.deployment,
            parts,
            sha256: snapshots::digest(path)?,
        })
    }
}

pub(super) fn normalize(stage: &Path, format: Format, selection: &Selection) -> Result<Imported> {
    let path = stage.join("input");
    let output = stage.join("output");
    let free = ops::archive_space(stage, 0)?.payload_limit();
    let mut budget = Budget::new(selection.size, free / 2);
    let mut layout = Layout::default();
    let root = selection.name.as_str();
    let mut bundle = None;
    build(&output, true, |out| {
        let mut visit = |item: Member, data: &mut dyn Read, budget: &mut Budget| {
            if item.dir && item.name == "." {
                return Ok(());
            }
            let component = item.name.split('/').next() != Some(root);
            ensure!(
                *bundle.get_or_insert(component) == component,
                "mixed application archive roots"
            );
            if component {
                layout.component(stage, root, item, data, budget, out)
            } else {
                layout.application(root, item, data, out)
            }
        };
        match format {
            Format::Zip => reader::zip(&path, &mut budget, &mut visit),
            _ => reader::tar(
                &mut BufReader::new(crate::ops::reader::open(&path)?),
                format,
                &mut budget,
                &mut visit,
            ),
        }
    })?;
    layout.finish(bundle.context("empty application archive")?, &output)
}
