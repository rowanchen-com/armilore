//! Current-hour counters from the same per-site access logs used by the log
//! viewer. Keep counts and a cursor only. Never retain IPs, URLs or headers.
use super::{Readings, Rule};
use crate::{sites::engine, state::AppState};
use anyhow::{Context, Result, ensure};
use jiff::{Timestamp, tz::TimeZone};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{File, OpenOptions},
    hash::{DefaultHasher, Hasher},
    io::{BufRead, BufReader, Read, Seek, SeekFrom},
    path::Path,
};

const CHUNK: u64 = 16 * 1024 * 1024;
const LINE: u64 = 128 * 1024;

pub(super) type Traffic = BTreeMap<i64, Cursor>;

#[derive(Default, Clone, Copy)]
pub(super) struct Cursor {
    hour: i64,
    offset: u64,
    reading_previous: bool,
    checkpoint: u64,
    identity: (u64, u64),
    requests: u64,
    errors: u64,
    server_errors: u64,
    invalid: bool,
}

// Recreating the same domain must never transfer a previous incident, its
// confirmation samples, acknowledgement or pending deliveries to a new site.
fn identity(id: i64, domain: &str) -> String {
    format!("#{id} · {domain}")
}

pub(crate) struct Site {
    pub target: String,
    pub expires: i64,
    pub enabled: bool,
    revision: i64,
}

pub(crate) fn inventory(c: &rusqlite::Connection) -> rusqlite::Result<Vec<Site>> {
    let mut stmt=c.prepare_cached("SELECT id,primary_domain,expires_at,enabled,revision FROM websites ORDER BY primary_domain")?;
    let rows = stmt.query_map([], |r| {
        Ok(Site {
            target: identity(r.get(0)?, &r.get::<_, String>(1)?),
            expires: r.get(2)?,
            enabled: r.get(3)?,
            revision: r.get(4)?,
        })
    })?;
    rows.collect()
}

fn hour_start() -> i64 {
    let now = Timestamp::now();
    let local = TimeZone::system().to_datetime(now);
    now.as_second() - i64::from(local.minute()) * 60 - i64::from(local.second())
}

pub(super) async fn collect(
    state: &AppState,
    rules: &[Rule],
    traffic: &mut Traffic,
    readings: &mut Readings,
) -> Result<()> {
    let rows = state.db.with_conn(|c| {
        let mut stmt = c.prepare_cached(
            "SELECT id,primary_domain,spec_json,revision,provider FROM websites WHERE enabled=1 ORDER BY id",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, String>(4)?,
            ))
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    let mut logs = Vec::new();
    let mut directories = std::collections::HashMap::new();
    for (id, domain, raw, revision, provider) in rows {
        let target = identity(id, &domain);
        if !rules
            .iter()
            .any(|r| r.target.is_empty() || r.target == target)
        {
            continue;
        }
        let Ok(spec) = serde_json::from_str::<serde_json::Value>(&raw) else {
            continue;
        };
        let Some(install_id) = spec["provider_install_id"].as_i64() else {
            continue;
        };
        let Some(directory) = directories
            .entry((provider.clone(), install_id))
            .or_insert_with(|| {
                engine::managed_paths(state, &provider, install_id)
                    .ok()
                    .map(|paths| paths.logs)
            })
        else {
            continue;
        };
        readings.sites.insert(target.clone(), revision);
        logs.push((id, target, directory.join(format!("site-{id}.access.log"))));
    }
    let hour = hour_start();
    let mut previous = std::mem::take(traffic);
    let (current, observed) = tokio::task::spawn_blocking(move || {
        let mut current = Traffic::new();
        let mut observed = Vec::new();
        for (id, target, path) in logs {
            let mut cursor = previous.remove(&id).unwrap_or_default();
            match cursor.read(&path, hour) {
                Ok(true) => observed.push((target, cursor)),
                Ok(_) => {}
                Err(e) => tracing::debug!("site {id} access statistics: {e}"),
            }
            current.insert(id, cursor);
        }
        (current, observed)
    })
    .await?;
    *traffic = current;
    if hour_start() != hour {
        return Ok(());
    }
    for (name, counters) in observed {
        readings.insert("website_5xx", name.clone(), counters.server_errors as f64);
        if counters.requests > 0 {
            let percent = 100.0 * counters.errors as f64 / counters.requests as f64;
            readings.insert("website_error", name, (percent * 10000.0).round() / 10000.0);
        }
    }
    Ok(())
}

// Re-check identity and revision inside the same transaction as the alert.
// A replacement website can immediately reuse the previous primary domain.
pub(super) fn reconcile(c: &rusqlite::Connection, readings: &mut Readings) -> rusqlite::Result<()> {
    let mut known = BTreeSet::new();
    let mut valid = BTreeSet::new();
    for site in inventory(c)? {
        if site.enabled && readings.sites.get(&site.target) == Some(&site.revision) {
            valid.insert(site.target.clone());
        }
        known.insert(site.target);
    }
    for metric in ["website_5xx", "website_error"] {
        readings.retain(metric, &valid);
        super::health::close_removed(c, metric, &known)?;
    }
    Ok(())
}

struct LogFile {
    file: File,
    end: u64,
    identity: (u64, u64),
}

impl LogFile {
    fn open(path: &Path) -> std::io::Result<Self> {
        let mut options = OpenOptions::new();
        options.read(true);
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        }
        let file = options.open(path)?;
        let meta = file.metadata()?;
        if !meta.is_file() {
            return Err(std::io::Error::other("not a regular log"));
        }
        let identity = {
            use std::os::unix::fs::MetadataExt;
            (meta.dev(), meta.ino())
        };
        Ok(Self {
            file,
            end: meta.len(),
            identity,
        })
    }

    fn continues(&mut self, cursor: &Cursor) -> Result<bool> {
        Ok(cursor.offset <= self.end
            && (cursor.offset == 0
                || fingerprint(&mut self.file, cursor.offset)? == cursor.checkpoint))
    }

    fn rotated(&mut self, cursor: &Cursor) -> Result<bool> {
        if cursor.identity != self.identity {
            return Ok(true);
        }
        Ok(!self.continues(cursor)?)
    }
}

impl Cursor {
    // Finish the previous file after a rename or copytruncate before following
    // the new one. A missing tail must never look like an improvement.
    fn read(&mut self, path: &Path, hour: i64) -> Result<bool> {
        let mut live = LogFile::open(path)?;
        let fresh = self.hour != hour;
        let mut next = if fresh {
            Self {
                hour,
                ..Self::default()
            }
        } else {
            *self
        };
        if next.invalid {
            return Ok(false);
        }
        if fresh || next.reading_previous || live.rotated(&next)? {
            let archive = path.with_extension("log.1");
            match LogFile::open(&archive) {
                Ok(mut old) => {
                    ensure!(old.identity != live.identity, "duplicate access log");
                    let relevant = !fresh
                        || old
                            .file
                            .metadata()?
                            .modified()?
                            .duration_since(std::time::UNIX_EPOCH)
                            .is_ok_and(|span| span.as_secs() >= hour as u64);
                    if !fresh && !old.continues(&next)? {
                        next.invalid = true;
                    } else if relevant && !next.scan(old)? {
                        next.reading_previous = true;
                        *self = next;
                        return Ok(false);
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    next.invalid |= !fresh;
                }
                Err(error) => return Err(error.into()),
            }
            next.reading_previous = false;
            next.offset = 0;
        }
        if next.invalid {
            *self = next;
            return Ok(false);
        }
        let complete = next.scan(live)?;
        *self = next;
        Ok(complete && !self.invalid)
    }

    fn scan(&mut self, log: LogFile) -> Result<bool> {
        let mut file = log.file;
        let end = log.end;
        let hour = self.hour;
        {
            self.identity = log.identity;
        }
        if self.offset == 0 && end > CHUNK {
            self.offset = find_hour(&mut file, end, hour)?;
        }
        file.seek(SeekFrom::Start(self.offset))?;
        let mut reader = BufReader::with_capacity(65536, (&mut file).take(end - self.offset));
        let mut line = Vec::new();
        let limit = self.offset.saturating_add(CHUNK);
        let mut complete = true;
        let mut stamp = LogClock::default();
        let mut unknown_time = false;
        while self.offset < end {
            if self.offset >= limit {
                complete = false;
                break;
            }
            line.clear();
            let n = (&mut reader).take(LINE).read_until(b'\n', &mut line)? as u64;
            ensure!(n > 0, "log changed during read");
            if !line.ends_with(b"\n") {
                ensure!(n < LINE, "oversized access log record");
                // Retry an incomplete final line on the next pass.
                complete = false;
                break;
            }
            self.offset += n;
            let Some((time, start)) = record_time(&line, &mut stamp) else {
                unknown_time = true;
                continue;
            };
            // The search below assumes chronological records. An undated row
            // followed by an older timestamp cannot affect the current hour.
            if time < hour {
                unknown_time = false;
                continue;
            }
            if unknown_time || time >= hour + 3600 {
                self.invalid = true;
                break;
            }
            let Some(code) = status(&line[start..]) else {
                self.invalid = true;
                break;
            };
            self.requests += 1;
            self.errors += u64::from((400..600).contains(&code));
            self.server_errors += u64::from((500..600).contains(&code));
        }
        self.invalid |= unknown_time;
        self.checkpoint = fingerprint(&mut file, self.offset)?;
        Ok(complete)
    }
}

fn fingerprint(file: &mut File, offset: u64) -> Result<u64> {
    let begin = offset.saturating_sub(64);
    file.seek(SeekFrom::Start(begin))?;
    let mut tail = [0u8; 64];
    let bytes = &mut tail[..(offset - begin) as usize];
    file.read_exact(bytes)?;
    let mut hash = DefaultHasher::new();
    hash.write(bytes);
    Ok(hash.finish())
}

// On restart or a new hour skip old records by bisecting newline boundaries.
// A partial backfill never produces an alarm or a recovery.
fn find_hour(file: &mut File, end: u64, hour: i64) -> Result<u64> {
    let mut reader = BufReader::new(file);
    let (mut lo, mut hi) = (0, end);
    let mut line = Vec::new();
    while hi - lo > LINE * 4 {
        let middle = lo + (hi - lo) / 2;
        reader.seek(SeekFrom::Start(middle))?;
        line.clear();
        let n = (&mut reader).take(LINE).read_until(b'\n', &mut line)? as u64;
        ensure!(line.ends_with(b"\n"), "no record boundary");
        line.clear();
        let size = (&mut reader).take(LINE).read_until(b'\n', &mut line)? as u64;
        ensure!(line.ends_with(b"\n"), "incomplete access log");
        let (time, _) = record_time(&line, &mut LogClock::default())
            .context("unsupported access log format")?;
        if time < hour {
            lo = middle + n + size;
        } else {
            hi = middle;
        }
    }
    Ok(lo)
}

// Busy sites have thousands of lines with exactly the same timestamp.
#[derive(Default)]
struct LogClock {
    raw: [u8; 26],
    seconds: Option<i64>,
}
impl LogClock {
    fn read(&mut self, raw: &[u8; 26]) -> Option<i64> {
        if &self.raw != raw {
            self.raw.copy_from_slice(raw);
            self.seconds = Timestamp::strptime("%d/%b/%Y:%H:%M:%S %z", raw)
                .ok()
                .map(|t| t.as_second());
        }
        self.seconds
    }
}

// Parse only the date and the status immediately following the request in
// Nginx combined format. The timezone offset belongs to the record.
fn record_time(line: &[u8], stamp: &mut LogClock) -> Option<(i64, usize)> {
    let bracket = line.windows(3).position(|s| s == b"] \"")?;
    let start = bracket.checked_sub(27)?;
    if line[start] != b'[' {
        return None;
    }
    let time = stamp.read(line[start + 1..bracket].try_into().ok()?)?;
    Some((time, bracket + 3))
}

fn status(request: &[u8]) -> Option<u16> {
    let quote = request.iter().position(|&c| c == b'"')?;
    let field = request.get(quote + 1..quote + 6)?;
    if field[0] != b' ' || field[4] != b' ' {
        return None;
    }
    let code = std::str::from_utf8(&field[1..4])
        .ok()?
        .parse::<u16>()
        .ok()?;
    (100..600).contains(&code).then_some(code)
}
