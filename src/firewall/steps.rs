//! Firewall changes applied as a group, with reverse-order undo on failure.
use super::backend::{Host, Step};
use anyhow::{Result, bail, ensure};

fn iptables_step(table: &str, chain: &str, args: &str, marker: &str) -> Step {
    let cmd = |op: &str| {
        let mut a = vec![
            "-w".into(),
            "2".into(),
            "-t".into(),
            table.to_string(),
            op.to_owned(),
            chain.to_owned(),
        ];
        a.extend([
            "-m".into(),
            "comment".into(),
            "--comment".into(),
            marker.to_owned(),
        ]);
        a.extend(args.split_ascii_whitespace().map(str::to_string));
        a
    };
    Step {
        tool: "iptables",
        add: cmd(if table == "filter" { "-I" } else { "-A" }),
        remove: cmd("-D"),
        check: cmd("-C"),
    }
}

fn zone_rule(zone: &str, kind: &str, value: &str, permanent: bool) -> Step {
    let cmd = |op: &str| {
        let mut args = vec![format!("--zone={zone}")];
        if permanent {
            args.push("--permanent".into());
        }
        args.push(format!("--{op}-{kind}={value}"));
        args
    };
    Step {
        tool: "firewall-cmd",
        add: cmd("add"),
        remove: cmd("remove"),
        check: cmd("query"),
    }
}

pub(crate) fn forward_steps(
    proto: &str,
    src: u16,
    ip: &str,
    dst: u16,
    marker: &str,
    zone: &str,
) -> Vec<Step> {
    if !zone.is_empty() {
        let spec = format!("port={src}:proto={proto}:toport={dst}:toaddr={ip}");
        return [true, false]
            .into_iter()
            .map(|p| zone_rule(zone, "forward-port", &spec, p))
            .collect();
    }
    // Limit reverse traffic and SNAT to this DNAT flow, including the original
    // destination port. Two mappings to the same upstream are independent.
    let conn = format!("-m conntrack --ctstate DNAT --ctorigdstport {src}");
    let dest = format!("-p {proto} -d {ip} --dport {dst} {conn}");
    vec![
        iptables_step(
            "filter",
            "FORWARD",
            &format!("{dest} --ctdir ORIGINAL -j ACCEPT"),
            marker,
        ),
        iptables_step(
            "filter",
            "FORWARD",
            &format!("-p {proto} -s {ip} --sport {dst} {conn} --ctdir REPLY -j ACCEPT"),
            marker,
        ),
        iptables_step(
            "nat",
            "POSTROUTING",
            &format!("{dest} --ctdir ORIGINAL -j MASQUERADE"),
            marker,
        ),
        iptables_step(
            "nat",
            "PREROUTING",
            &format!(
                "-p {proto} --dport {src} -m addrtype --dst-type LOCAL -j DNAT --to-destination {ip}:{dst}"
            ),
            marker,
        ),
    ]
}

pub(crate) async fn apply_steps<T>(
    steps: &[Step],
    delete: bool,
    commit: impl FnOnce() -> Result<T>,
) -> Result<T> {
    let mut changed: Vec<&Step> = Vec::new();
    let result = async {
        for step in steps {
            let present = step.exists().await?;
            if delete && !present {
                continue;
            }
            ensure!(delete || !present, "a matching rule already exists");
            step.change(delete).await?;
            changed.push(step);
            ensure!(step.exists().await? != delete, "host did not apply rule");
        }
        commit()
    }
    .await;
    if let Err(e) = result {
        let mut incomplete = false;
        for step in changed.into_iter().rev() {
            if step.change(!delete).await.is_err()
                || !matches!(step.exists().await, Ok(v) if v==delete)
            {
                incomplete = true;
            }
        }
        if incomplete {
            bail!("{e}; incomplete rollback, inspect host firewall");
        }
        return Err(e);
    }
    result
}

pub(crate) fn ip_steps(
    host: &Host,
    addr: &str,
    action: &str,
    marker: &str,
    zone: &str,
) -> Result<Vec<Step>> {
    let allow = action == "allow";
    let ipv6 = addr.contains(':');
    match host.manager {
        "iptables" => {
            ensure!(
                if ipv6 { host.v6 } else { host.v4 },
                "requested address family is unavailable"
            );
            let jump = if allow { "ACCEPT" } else { "DROP" };
            let mut step =
                iptables_step("filter", "INPUT", &format!("-s {addr} -j {jump}"), marker);
            if ipv6 {
                step.tool = "ip6tables";
            }
            Ok(vec![step])
        }
        "firewalld" => {
            ensure!(!zone.is_empty(), "firewalld zone required");
            let family = if ipv6 { "ipv6" } else { "ipv4" };
            let verdict = if allow { "accept" } else { "drop" };
            let rich = format!("rule family=\"{family}\" source address=\"{addr}\" {verdict}");
            Ok([true, false]
                .into_iter()
                .map(|p| zone_rule(zone, "rich-rule", &rich, p))
                .collect())
        }
        "ufw" => Ok(vec![Step {
            tool: "ufw",
            add: vec![
                action.into(),
                "from".into(),
                addr.into(),
                "comment".into(),
                marker.into(),
            ],
            remove: vec![
                "--force".into(),
                "delete".into(),
                action.into(),
                "from".into(),
                addr.into(),
            ],
            check: vec![action.into(), addr.into(), marker.into()],
        }]),
        _ => bail!("unsupported or ambiguous firewall backend"),
    }
}
