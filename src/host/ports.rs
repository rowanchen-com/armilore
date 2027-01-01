//! Read-only TCP listener snapshot for installation forms.
use std::fs::File;
use std::io::{BufRead, BufReader};

pub(crate) fn listening_tcp_ports() -> Vec<u16> {
    if !cfg!(target_os = "linux") {
        return Vec::new();
    }
    let tables = ["/proc/net/tcp", "/proc/net/tcp6"]
        .into_iter()
        .filter_map(|path| File::open(path).ok())
        .map(BufReader::new);
    collect_ports(tables)
}

fn collect_ports<R: BufRead>(tables: impl IntoIterator<Item = R>) -> Vec<u16> {
    let mut ports = Vec::new();
    let mut line = String::new();
    for mut table in tables {
        let start = ports.len();
        loop {
            line.clear();
            match table.read_line(&mut line) {
                Ok(0) => break,
                Ok(_) => ports.extend(listener_port(&line)),
                Err(_) => {
                    // Discard only the unreadable table, keeping the other address family.
                    ports.truncate(start);
                    break;
                }
            }
        }
    }
    ports.sort_unstable();
    ports.dedup();
    ports
}

fn listener_port(line: &str) -> Option<u16> {
    let mut fields = line.split_ascii_whitespace();
    let slot = fields.next()?;
    let local = fields.next()?;
    let remote = fields.next()?;
    if fields.next()? != "0A" || local.len() != remote.len() {
        return None;
    }
    slot.strip_suffix(':')?.parse::<u32>().ok()?;
    endpoint_port(remote)?;
    endpoint_port(local).filter(|&p| p != 0)
}

fn endpoint_port(endpoint: &str) -> Option<u16> {
    let (address, port) = endpoint.split_once(':')?;
    if !matches!(address.len(), 8 | 32)
        || !address.bytes().all(|b| b.is_ascii_hexdigit())
        || port.len() != 4
        || !port.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return None;
    }
    u16::from_str_radix(port, 16).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merges_only_listeners_across_ipv4_and_ipv6() {
        let tcp = "sl local_address rem_address st tx_queue\n\
                   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000\n\
                   1: 0100007F:0016 0100007F:01BB 01\n\
                   2: 00000000:0050 00000000:0000 0A\n";
        let tcp6 = "0: 00000000000000000000000000000000:01BB 00000000000000000000000000000000:0000 0A\n\
                    1: 00000000000000000000000001000000:0050 00000000000000000000000000000000:0000 0A\n";
        assert_eq!(
            collect_ports([tcp.as_bytes(), tcp6.as_bytes()]),
            [80, 443, 8080]
        );
    }

    #[test]
    fn skips_malformed_rows() {
        let tcp = "truncated\n\
                   0: 00000000:0050 00000000:0000\n\
                   1: 00000000 00000000:0000 0A\n\
                   2: XXXXXXXX:0016 00000000:0000 0A\n\
                   3: 00000000:FFFFF 00000000:0000 0A\n\
                   4: 00000000:ZZZZ 00000000:0000 0A\n\
                   5: 00000000:0000 00000000:0000 0A\n\
                   6: 00000000:0016 X0000000:0000 0A\n\
                   7: 00000000:FFFF 00000000:0000 0A\n";
        assert_eq!(collect_ports([tcp.as_bytes()]), [65535]);
    }

    #[test]
    fn read_failure_is_local_to_one_table() {
        let bad = b"0: 00000000:0016 00000000:0000 0A\n\xFF".as_slice();
        let good = b"0: 00000000:0050 00000000:0000 0A".as_slice();
        assert_eq!(collect_ports([good, bad]), [80]);
        assert_eq!(collect_ports([bad, good]), [80]);
        assert!(collect_ports([bad, bad]).is_empty());
    }
}
