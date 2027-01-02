//! Optional local IP ranges. Never send visitor IP addresses to a remote lookup service.
use std::{
    io::{BufRead, BufReader, Read},
    net::IpAddr,
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    sync::OnceLock,
};

struct Range {
    start: IpAddr,
    end: IpAddr,
    label: String,
}
fn load() -> Option<Vec<Range>> {
    const LIMIT: u64 = 32 * 1024 * 1024;
    let file = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open("/etc/armilore-geoip.csv")
        .ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.uid() != 0 || meta.mode() & 0o022 != 0 || meta.len() > LIMIT {
        return None;
    }
    let mut ranges = vec![];
    for line in BufReader::new(file.take(LIMIT)).lines() {
        let line = line.ok()?;
        if line.starts_with('#') || line.trim().is_empty() {
            continue;
        }
        let mut fields = line.splitn(3, ',').map(str::trim);
        let start = fields.next()?.parse::<IpAddr>().ok()?;
        let end = fields.next()?.parse::<IpAddr>().ok()?;
        let label = fields.next()?;
        if start.is_ipv4() != end.is_ipv4()
            || start > end
            || label.is_empty()
            || label.len() > 128
            || label.chars().any(char::is_control)
            || ranges.len() >= 500_000
        {
            return None;
        }
        ranges.push(Range {
            start,
            end,
            label: label.to_owned(),
        });
    }
    ranges.sort_unstable_by_key(|r| r.start);
    if ranges.windows(2).any(|p| p[0].end >= p[1].start) {
        return None;
    }
    Some(ranges)
}
pub(super) fn lookup(ip: IpAddr) -> String {
    static RANGES: OnceLock<Vec<Range>> = OnceLock::new();
    let ranges = RANGES.get_or_init(|| load().unwrap_or_default());
    let index = ranges.partition_point(|r| r.end < ip);
    ranges
        .get(index)
        .filter(|r| r.start <= ip)
        .map(|r| r.label.clone())
        .unwrap_or_default()
}
