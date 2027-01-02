//! Decode members, never filesystem paths. All readers share one budget across
//! the outer archive, project and external storage components.
use anyhow::{Context, Result, bail, ensure};
use std::{
    collections::BTreeMap,
    io::{BufReader, Read},
    path::Path,
};

const MAX_ENTRIES: usize = 50_000;
pub(super) const MAX_BYTES: u64 = 8 * 1024 * 1024 * 1024;
const MAX_NAMES: usize = 8 * 1024 * 1024;

#[derive(Clone, Copy)]
pub(super) enum Format {
    Gzip,
    Zstd,
    Zip,
    Tar,
}

impl Format {
    pub(super) fn parse(filename: &str) -> Result<Self> {
        ensure!(
            filename.len() <= 255
                && !filename.contains(['/', '\\'])
                && !filename.chars().any(char::is_control),
            "invalid application archive name"
        );
        let name = filename.to_ascii_lowercase();
        if name.ends_with(".tar.gz") {
            Ok(Self::Gzip)
        } else if name.ends_with(".tar.zst") {
            Ok(Self::Zstd)
        } else if name.ends_with(".zip") {
            Ok(Self::Zip)
        } else {
            bail!("unsupported application archive")
        }
    }
}

pub(super) struct Budget {
    entries: usize,
    names: usize,
    remaining: u64,
}

impl Budget {
    pub(super) fn new(upload: u64, free: u64) -> Self {
        Self {
            entries: MAX_ENTRIES,
            names: MAX_NAMES,
            remaining: MAX_BYTES.min(upload * 256 + 16 * 1024 * 1024).min(free),
        }
    }

    fn charge(&mut self, size: u64) -> Result<()> {
        self.entries = self
            .entries
            .checked_sub(1)
            .context("too many archive members")?;
        // Include the normalized tar header and block padding, even for empty
        // ZIP entries. Nested archives consume this same expansion allowance.
        self.spend(size.saturating_add(1024))
    }

    fn spend(&mut self, size: u64) -> Result<()> {
        self.remaining = self
            .remaining
            .checked_sub(size)
            .context("expanded application archive too large")?;
        Ok(())
    }
}

pub(super) struct Member {
    pub name: String,
    pub dir: bool,
    pub size: u64,
    pub mode: u32,
    pub owner: (u32, u32),
    pub modified: u64,
}

type Visit<'a> = dyn FnMut(Member, &mut dyn Read, &mut Budget) -> Result<()> + 'a;

#[derive(Default)]
struct Names(BTreeMap<String, bool>);

impl Names {
    fn validate(&mut self, raw: &str, dir: bool, budget: &mut Budget) -> Result<String> {
        budget.names = budget
            .names
            .checked_sub(raw.len())
            .context("archive file list too large")?;
        ensure!(
            raw.len() <= 4095 && !raw.contains(['\\', ':']) && !raw.chars().any(char::is_control),
            "invalid archive path"
        );
        crate::files::validate_archive_member_path(raw)?;
        let raw = if dir {
            raw.strip_suffix('/').unwrap_or(raw)
        } else {
            raw
        };
        let name = raw.strip_prefix("./").unwrap_or(raw);
        ensure!(
            (dir && name == ".")
                || (name.split('/').count() <= 64
                    && name
                        .split('/')
                        .all(|part| !matches!(part, "" | "." | "..") && part.len() <= 255)),
            "invalid archive path"
        );
        for (i, _) in name.match_indices('/') {
            ensure!(
                self.0.get(&name[..i]) != Some(&false),
                "archive file used as directory"
            );
        }
        if !dir {
            let prefix = format!("{name}/");
            ensure!(
                !self
                    .0
                    .range(prefix.clone()..)
                    .next()
                    .is_some_and(|(s, _)| s.starts_with(&prefix)),
                "archive directory used as file"
            );
        }
        ensure!(
            self.0.insert(name.to_owned(), dir).is_none(),
            "duplicate archive entry"
        );
        Ok(name.to_owned())
    }
}

fn visit(
    data: &mut dyn Read,
    member: Member,
    budget: &mut Budget,
    callback: &mut Visit<'_>,
) -> Result<()> {
    ensure!(
        !member.dir || member.size == 0,
        "archive directory contains data"
    );
    // Reading one byte beyond the claim also forces end-of-entry CRC checks.
    let mut limited = data.take(member.size + 1);
    callback(member, &mut limited, budget)?;
    ensure!(
        limited.read(&mut [0])? == 0 && limited.limit() == 1,
        "archive member size mismatch"
    );
    Ok(())
}

pub(super) fn zip(path: &Path, budget: &mut Budget, callback: &mut Visit<'_>) -> Result<()> {
    use zip::{
        ZipReadOptions,
        read::{ArchiveOffset, Config},
        unstable::read::ZipIterable,
    };
    let mut archive = ZipIterable::try_new(
        crate::ops::reader::open(path)?,
        Config {
            archive_offset: ArchiveOffset::Known(0),
        },
    )?
    .enforce_header_consistency(true);
    ensure!(archive.len() <= budget.entries, "too many ZIP entries");
    let mut files =
        archive.files_with_reader(crate::ops::reader::open(path)?, ZipReadOptions::new())?;
    let mut names = Names::default();
    let mut ranges = BTreeMap::new();
    while let Some(file) = files.next() {
        let mut file = file?;
        let start = file.header_start();
        let end = file
            .data_start()
            .and_then(|n| n.checked_add(file.compressed_size()))
            .context("invalid ZIP offset")?;
        ensure!(
            end > start
                && ranges
                    .range(..end)
                    .next_back()
                    .is_none_or(|(_, &prev)| prev <= start),
            "overlapping ZIP entries"
        );
        ranges.insert(start, end);
        let dir = file.is_dir();
        let mode = file.unix_mode().unwrap_or(if dir { 0o755 } else { 0o644 });
        let kind = mode & 0o170000;
        ensure!(
            !file.encrypted()
                && !file.is_symlink()
                && (kind == 0 || kind == if dir { 0o040000 } else { 0o100000 }),
            "unsupported ZIP entry type"
        );
        let size = file.size();
        budget.charge(size)?;
        let name = names.validate(&file.name()?, dir, budget)?;
        let member = Member {
            name,
            dir,
            size,
            mode,
            owner: (0, 0),
            modified: jiff::Timestamp::now().as_second() as u64,
        };
        visit(&mut file, member, budget, callback)?;
    }
    Ok(())
}

/// Visit an in-memory archive without interpreting member names as paths or
/// restoring archive ownership and permissions. Consumers choose a smaller budget.
pub(crate) fn visit_gzip(
    mut input: &[u8],
    max_bytes: u64,
    mut visit: impl FnMut(&str, bool, u64, &mut dyn Read) -> Result<()>,
) -> Result<()> {
    let mut budget = Budget::new(input.len() as u64, max_bytes);
    tar(
        &mut input,
        Format::Gzip,
        &mut budget,
        &mut |member, data, _| visit(&member.name, member.dir, member.size, data),
    )
}

pub(super) fn tar(
    input: &mut dyn Read,
    format: Format,
    budget: &mut Budget,
    callback: &mut Visit<'_>,
) -> Result<()> {
    let decoded: Box<dyn Read + '_> = match format {
        Format::Gzip => Box::new(flate2::read::MultiGzDecoder::new(input)),
        Format::Zstd => {
            let mut reader = zstd::Decoder::new(input)?;
            reader.window_log_max(26)?;
            Box::new(reader)
        }
        Format::Tar => Box::new(input),
        Format::Zip => bail!("expected a tar archive"),
    };
    let mut archive = tar::Archive::new(BufReader::new(decoded).take(budget.remaining + 1));
    let mut names = Names::default();
    let mut extended = None;
    let mut pax = false;
    let (mut uid, mut gid) = (None, None);
    // Raw iteration avoids unbounded allocation for PAX, GNU names or sparse maps.
    for entry in archive.entries()?.raw(true) {
        let mut entry = entry?;
        let kind = entry.header().entry_type();
        let size = entry.size();
        budget.charge(size)?;
        if kind.is_gnu_longname() {
            ensure!(
                size <= 4096 && extended.is_none() && !pax,
                "invalid GNU filename"
            );
            let mut path = String::new();
            entry.read_to_string(&mut path)?;
            extended = Some(path.trim_end_matches('\0').to_owned());
            continue;
        }
        if kind.is_pax_local_extensions() {
            ensure!(
                size <= 65536 && extended.is_none() && !pax,
                "invalid PAX metadata"
            );
            pax = true;
            for field in entry.pax_extensions()?.context("missing PAX fields")? {
                let field = field?;
                match field.key()? {
                    "path" if extended.is_none() => extended = Some(field.value()?.to_owned()),
                    "uid" if uid.is_none() => uid = Some(field.value()?.parse::<u32>()?),
                    "gid" if gid.is_none() => gid = Some(field.value()?.parse::<u32>()?),
                    "mtime" | "atime" | "ctime" | "uname" | "gname" => {}
                    _ => bail!("unsupported PAX metadata"),
                }
            }
            continue;
        }
        ensure!(
            kind.is_file() || kind.is_dir(),
            "archive contains a link or special file"
        );
        let header = entry.header();
        pax = false;
        let path = match extended.take() {
            Some(path) => path,
            None => String::from_utf8(entry.path_bytes().into_owned())?,
        };
        let dir = kind.is_dir();
        let name = names.validate(&path, dir, budget)?;
        let owner = (
            uid.take().unwrap_or(u32::try_from(header.uid()?)?),
            gid.take().unwrap_or(u32::try_from(header.gid()?)?),
        );
        ensure!(
            owner.0 != u32::MAX && owner.1 != u32::MAX,
            "invalid tar owner"
        );
        let member = Member {
            name,
            dir,
            size,
            mode: header.mode()?,
            owner,
            modified: header.mtime().unwrap_or_default(),
        };
        visit(&mut entry, member, budget, callback)?;
    }
    ensure!(extended.is_none() && !pax, "incomplete tar metadata");
    // Consume the footer and compression checksums without accepting an
    // unbounded zero stream or a second archive after the end marker.
    const TAIL_LIMIT: u64 = 1024 * 1024 + 1;
    let mut rest = archive.into_inner().take(TAIL_LIMIT);
    // Archive::entries stops on the first zero header, or on an unexpected
    // EOF between members. Require the second end marker as well.
    let mut end = [0; 512];
    rest.read_exact(&mut end).context("incomplete tar footer")?;
    ensure!(end == [0; 512], "invalid tar footer");
    let mut tail = [0; 8192];
    loop {
        let n = rest.read(&mut tail)?;
        if n == 0 {
            break;
        }
        ensure!(
            tail[..n].iter().all(|&b| b == 0),
            "unexpected trailing archive data"
        );
    }
    budget.spend(512 + TAIL_LIMIT - rest.limit())?;
    ensure!(
        rest.limit() > 0 && rest.into_inner().limit() > 0,
        "tar exceeds expansion limit"
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{Compression, write::GzEncoder};
    use std::io::Write;

    #[test]
    fn upload_formats_and_member_names_are_unambiguous() -> Result<()> {
        assert!(matches!(Format::parse("backup.TAR.GZ")?, Format::Gzip));
        assert!(matches!(Format::parse("backup.tar.zst")?, Format::Zstd));
        assert!(matches!(Format::parse("backup.zip")?, Format::Zip));
        for invalid in ["backup.tar", "archive.zip.tmp", "folder/backup.zip"] {
            assert!(Format::parse(invalid).is_err());
        }
        let mut budget = Budget::new(1024, MAX_BYTES);
        let mut names = Names::default();
        assert_eq!(
            names.validate("./app/data", false, &mut budget)?,
            "app/data"
        );
        for invalid in ["app/data", "app/data/file", "app", "app/../file", "/file"] {
            assert!(names.validate(invalid, false, &mut budget).is_err());
        }
        Ok(())
    }

    fn project_tar() -> Result<Vec<u8>> {
        let mut builder = tar::Builder::new(Vec::new());
        let mut header = tar::Header::new_gnu();
        header.set_mode(0o600);
        header.set_uid(1000);
        header.set_gid(1001);
        header.set_size(4);
        builder.append_data(&mut header, "app/.env", &b"A=1\n"[..])?;
        Ok(builder.into_inner()?)
    }

    #[test]
    fn compressed_projects_preserve_contents_and_ownership() -> Result<()> {
        let archive = project_tar()?;
        let mut gzip = GzEncoder::new(Vec::new(), Compression::fast());
        gzip.write_all(&archive)?;
        let zstd = zstd::encode_all(&archive[..], 1)?;
        for (format, bytes) in [(Format::Gzip, gzip.finish()?), (Format::Zstd, zstd)] {
            let mut budget = Budget::new(bytes.len() as u64, MAX_BYTES);
            let mut contents = Vec::new();
            tar(
                &mut &bytes[..],
                format,
                &mut budget,
                &mut |member, data, _| {
                    assert_eq!(member.name, "app/.env");
                    assert_eq!(member.owner, (1000, 1001));
                    data.read_to_end(&mut contents)?;
                    Ok(())
                },
            )?;
            assert_eq!(contents, b"A=1\n");
        }
        Ok(())
    }

    #[test]
    fn incomplete_or_over_budget_projects_are_rejected() -> Result<()> {
        let archive = project_tar()?;
        let read = |mut bytes: &[u8], free| {
            let mut budget = Budget::new(bytes.len() as u64, free);
            tar(&mut bytes, Format::Tar, &mut budget, &mut |_, data, _| {
                std::io::copy(data, &mut std::io::sink())?;
                Ok(())
            })
        };
        assert!(read(&archive, 1024).is_err());
        assert!(read(&archive[..archive.len() - 512], MAX_BYTES).is_err());
        Ok(())
    }
}
