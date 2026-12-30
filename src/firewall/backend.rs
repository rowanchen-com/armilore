//! Host commands for managed rules. Never flush INPUT, adopt an unmarked external rule,
//! or reload global firewalld state to change one port.
use super::{
    ManagedFirewallRule as Rule,
    commands::{command_status, run_cmd},
};
use anyhow::{Context, Result, bail, ensure};
use std::collections::BTreeMap;

#[derive(Default)]
pub(crate) struct Host {
    pub manager: &'static str,
    pub enabled: bool,
    pub toggle: bool,
    pub v4: bool,
    pub v6: bool,
    markers: BTreeMap<String, Vec<(bool, String)>>,
}
async fn read(binary: &str, args: &[&str]) -> Option<String> {
    let args: Vec<_> = args.iter().map(|arg| arg.to_string()).collect();
    run_cmd(binary, &args)
        .await
        .ok()
        .filter(|(ok, _)| *ok)
        .map(|(_, text)| text)
}
impl Host {
    pub async fn detect() -> Self {
        let (ufw, firewalld, v4, v6, nft) = tokio::join!(
            read("ufw", &["status"]),
            read("firewall-cmd", &["--state"]),
            read("iptables", &["-w", "2", "-S", "INPUT"]),
            read("ip6tables", &["-w", "2", "-S", "INPUT"]),
            read("nft", &["list", "tables"])
        );
        let ufw_active = ufw
            .as_ref()
            .is_some_and(|s| s.starts_with("Status: active"));
        let fw_active = firewalld.as_deref() == Some("running");
        let tables_active = [v4.as_ref(), v6.as_ref()].into_iter().flatten().any(|s| {
            s.lines()
                .any(|l| l.starts_with("-A INPUT ") || l == "-P INPUT DROP")
        });
        let external_nft = nft
            .as_ref()
            .is_some_and(|s| s.lines().any(|l| l.starts_with("table inet ")));
        let firewalld_installed = if !ufw_active && !fw_active && !tables_active && ufw.is_none() {
            read(
                "systemctl",
                &[
                    "show",
                    "--property=LoadState",
                    "--value",
                    "firewalld.service",
                ],
            )
            .await
            .as_deref()
                == Some("loaded")
        } else {
            false
        };
        let (manager, enabled) = match (ufw_active, fw_active) {
            (true, true) => ("unavailable", true),
            (true, false) => ("ufw", true),
            (false, true) => ("firewalld", true),
            (false, false) if external_nft => ("nft", true),
            (false, false) if !tables_active && ufw.is_some() => ("ufw", false),
            (false, false) if firewalld_installed => ("firewalld", false),
            (false, false) if v4.is_some() || v6.is_some() => ("iptables", tables_active),
            _ => ("unavailable", false),
        };
        let mut markers = BTreeMap::<String, Vec<(bool, String)>>::new();
        for (ipv6, rules) in [(false, v4.as_ref()), (true, v6.as_ref())] {
            let Some(rules) = rules else { continue };
            for line in rules.lines() {
                if let Some((_, rest)) = line.split_once("--comment ") {
                    let marker = rest
                        .split_whitespace()
                        .next()
                        .unwrap_or_default()
                        .trim_matches('"');
                    if marker.starts_with("armilore-") {
                        markers
                            .entry(marker.to_owned())
                            .or_default()
                            .push((ipv6, line.to_owned()));
                    }
                }
            }
        }
        Self {
            manager,
            enabled,
            toggle: matches!(manager, "ufw" | "firewalld" | "iptables"),
            v4: v4.is_some(),
            v6: v6.is_some(),
            markers,
        }
    }
    pub fn editable(&self) -> bool {
        matches!(self.manager, "ufw" | "iptables") || self.manager == "firewalld" && self.enabled
    }

    pub fn forwardable(&self) -> bool {
        self.manager == "firewalld" && self.enabled || self.manager == "iptables" && self.v4
    }

    pub fn switch_enabled(&self) -> bool {
        if self.manager == "iptables" {
            self.markers.contains_key("armilore-policy-tcp")
                || self.markers.contains_key("armilore-policy-udp")
        } else {
            self.enabled
        }
    }

    pub(super) fn policy_ports(&self) -> Result<Vec<u16>> {
        let line = &self
            .markers
            .get("armilore-policy-tcp")
            .and_then(|lines| lines.first())
            .context("incomplete Armilore input policy")?
            .1;
        let mut fields = line.split_whitespace();
        fields
            .find(|s| *s == "--dports")
            .context("missing input policy ports")?;
        fields
            .next()
            .context("missing port list")?
            .split(',')
            .map(|s| Ok(s.parse()?))
            .collect()
    }

    pub fn owns(&self, rule: &Rule) -> bool {
        self.manager == rule.backend && !rule.marker.is_empty()
    }
    // Return only missing protocols. A duplicate or edited marker cannot prove
    // ownership, and must never trigger a second insertion or a blind deletion.
    pub fn missing_protocols<'a>(&self, rule: &'a Rule) -> Option<Vec<&'a str>> {
        let ipv6 = rule.source.contains(':');
        if self.manager != "iptables" || !self.owns(rule) || !(if ipv6 { self.v6 } else { self.v4 })
        {
            return None;
        }
        let mut missing = Vec::new();
        for proto in protocols(rule) {
            let marker = format!("{}-{proto}", rule.marker);
            match self.markers.get(&marker).map(Vec::as_slice) {
                None => missing.push(proto),
                Some([(family, line)]) if *family == ipv6 && table_matches(line, rule, proto) => {}
                _ => return None,
            }
        }
        Some(missing)
    }
}

fn same_source(first: &str, second: &str) -> bool {
    fn normalized(input: &str) -> Option<String> {
        let cidr = super::validate_source(input).ok()?;
        let host_prefix = if cidr.contains(':') { "/128" } else { "/32" };
        Some(cidr.strip_suffix(host_prefix).unwrap_or(&cidr).to_owned())
    }
    normalized(first).is_some_and(|ip| Some(ip) == normalized(second))
}

fn table_matches(line: &str, rule: &Rule, proto: &str) -> bool {
    let mut fields = line.split_whitespace();
    if fields.next() != Some("-A") || fields.next() != Some("INPUT") {
        return false;
    }
    let mut source = if rule.source.contains(':') {
        "::/0"
    } else {
        "0.0.0.0/0"
    };
    let mut protocol = None;
    let mut port = None;
    let mut action = None;
    while let Some(key) = fields.next() {
        let Some(value) = fields.next() else {
            return false;
        };
        match key {
            "-s" => source = value,
            "-p" => protocol = Some(value),
            "--dport" => port = Some(value),
            "-j" => action = Some(value),
            "-m" if value == proto || value == "comment" => {}
            "--comment" => {}
            _ => return false,
        }
    }
    same_source(source, &rule.source)
        && protocol == Some(proto)
        && port == Some(rule.port.as_str())
        && action
            == Some(if rule.action == "allow" {
                "ACCEPT"
            } else {
                "DROP"
            })
}

pub async fn default_zone() -> Result<String> {
    let zone = read("firewall-cmd", &["--get-default-zone"])
        .await
        .context("cannot resolve firewalld zone")?;
    ensure!(
        !zone.is_empty()
            && zone
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c)),
        "invalid firewalld zone"
    );
    Ok(zone)
}
fn protocols(rule: &Rule) -> Vec<&str> {
    if rule.protocol == "any" {
        vec!["tcp", "udp"]
    } else {
        vec![rule.protocol.as_str()]
    }
}

pub(crate) struct Step {
    pub(super) tool: &'static str,
    pub(super) add: Vec<String>,
    pub(super) remove: Vec<String>,
    pub(super) check: Vec<String>,
}
impl Step {
    pub(super) async fn exists(&self) -> Result<bool> {
        if self.tool == "ufw" {
            let current = read("ufw", &["show", "added"])
                .await
                .context("cannot read UFW rules")?;
            let [action, address, marker] = self.check.as_slice() else {
                bail!("invalid UFW IP check")
            };
            let mut owned = false;
            for line in current.lines() {
                let words = line
                    .trim()
                    .strip_prefix("ufw ")
                    .unwrap_or(line)
                    .split(" comment ")
                    .next()
                    .unwrap_or_default()
                    .split_whitespace()
                    .collect::<Vec<_>>();
                let matching = matches!(words.as_slice(),[verb,"from",source]|[verb,"from",source,"to","any"] if *verb==action && same_source(source,address));
                let marked = has_marker(line, marker);
                if matching || marked {
                    ensure!(
                        !owned && matching && marked,
                        "conflicting or modified UFW rule"
                    );
                    owned = true;
                }
            }
            return Ok(owned);
        }
        let (status, text) = command_status(self.tool, &self.check).await?;
        if status.success() {
            return Ok(true);
        }
        if self.tool == "firewall-cmd" && text.trim() == "no" {
            return Ok(false);
        }
        if matches!(self.tool, "iptables" | "ip6tables")
            && status.code() == Some(1)
            && (text.is_empty()
                || text.contains("Bad rule")
                || text.contains("does a matching rule exist"))
        {
            return Ok(false);
        }
        bail!("{} query failed: {}", self.tool, text)
    }
    pub(super) async fn change(&self, delete: bool) -> Result<()> {
        let (ok, result) =
            run_cmd(self.tool, if delete { &self.remove } else { &self.add }).await?;
        ensure!(
            ok && !result.contains("Skipping adding existing rule")
                && !result.contains("ALREADY_ENABLED")
                && !result.contains("NOT_ENABLED"),
            "{}: {result}",
            self.tool
        );
        Ok(())
    }
}

fn table_step(rule: &Rule, proto: &str) -> Step {
    let tool = if rule.source.contains(':') {
        "ip6tables"
    } else {
        "iptables"
    };
    let command = |verb: &str| {
        let mut args: Vec<String> = vec!["-w".into(), "2".into(), verb.into(), "INPUT".into()];
        if verb == "-I" {
            args.push("1".into());
        }
        args.extend([
            "-s".into(),
            rule.source.clone(),
            "-p".into(),
            proto.into(),
            "--dport".into(),
            rule.port.clone(),
            "-m".into(),
            "comment".into(),
            "--comment".into(),
            format!("{}-{proto}", rule.marker),
            "-j".into(),
            if rule.action == "allow" {
                "ACCEPT".into()
            } else {
                "DROP".into()
            },
        ]);
        args
    };
    Step {
        tool,
        add: command("-I"),
        remove: command("-D"),
        check: command("-C"),
    }
}

fn zone_step(rule: &Rule, proto: &str, permanent: bool) -> Step {
    let family = if rule.source.contains(':') {
        "ipv6"
    } else {
        "ipv4"
    };
    let port = rule.port.replace(':', "-");
    let verdict = if rule.action == "allow" {
        "accept"
    } else {
        "drop"
    };
    let text = format!(
        "rule family=\"{family}\" source address=\"{}\" port port=\"{port}\" protocol=\"{proto}\" {verdict}",
        rule.source
    );
    let command = |op: &str| {
        let mut args = vec![format!("--zone={}", rule.zone)];
        if permanent {
            args.push("--permanent".into());
        }
        args.push(format!("--{op}-rich-rule={text}"));
        args
    };
    Step {
        tool: "firewall-cmd",
        add: command("add"),
        remove: command("remove"),
        check: command("query"),
    }
}

fn ufw_step(rule: &Rule, proto: &str) -> Step {
    // Keep the explicit source even for 0.0.0.0/0, matching the rule used for deletion.
    let mut add = vec![
        rule.action.clone(),
        "from".into(),
        rule.source.clone(),
        "to".into(),
        "any".into(),
        "port".into(),
        rule.port.clone(),
        "proto".into(),
        proto.into(),
    ];
    let mut remove = vec!["--force".to_owned(), "delete".to_owned()];
    remove.extend(add.clone());
    add.extend(["comment".into(), format!("{}-{proto}", rule.marker)]);
    Step {
        tool: "ufw",
        add,
        remove,
        check: vec!["show".into(), "added".into()],
    }
}

fn has_marker(line: &str, marker: &str) -> bool {
    line.split_whitespace()
        .any(|word| word.trim_matches(['\'', '"']) == marker)
}

// UFW may print the protocol before the source or use a short port/proto form.
fn ufw_matches(line: &str, rule: &Rule, proto: &str) -> bool {
    let text = line
        .trim()
        .strip_prefix("ufw ")
        .unwrap_or(line)
        .split(" comment ")
        .next()
        .unwrap_or_default();
    let mut words = text.split_whitespace();
    if words.next() != Some(rule.action.as_str()) {
        return false;
    }
    let mut source = "0.0.0.0/0";
    let mut port = None;
    let mut protocol = None;
    while let Some(field) = words.next() {
        match field {
            "from" => source = words.next().unwrap_or_default(),
            "to" if words.next() == Some("any") => {}
            "port" => port = words.next(),
            "proto" => protocol = words.next(),
            short => {
                let Some((p, pr)) = short.split_once('/') else {
                    return false;
                };
                port = Some(p);
                protocol = Some(pr);
            }
        }
    }
    same_source(source, &rule.source) && port == Some(rule.port.as_str()) && protocol == Some(proto)
}

fn ufw_verified(text: &str, rule: &Rule, proto: &str) -> bool {
    let marker = format!("{}-{proto}", rule.marker);
    let mut marked = text.lines().filter(|l| has_marker(l, &marker));
    marked
        .next()
        .is_some_and(|line| ufw_matches(line, rule, proto))
        && marked.next().is_none()
}

pub(super) async fn refresh(host: &Host, rules: &mut [Rule]) {
    let ufw = if host.manager == "ufw" {
        read("ufw", &["show", "added"]).await
    } else {
        None
    };
    let mut zones = std::collections::HashMap::new();
    for rule in rules {
        rule.forgettable = rule.marker.is_empty();
        if !host.owns(rule) {
            continue;
        }
        rule.verified = match host.manager {
            "iptables" => {
                let Some(missing) = host.missing_protocols(rule) else {
                    continue;
                };
                let absent = missing.len();
                rule.restorable = absent > 0;
                rule.forgettable = absent == protocols(rule).len();
                absent == 0
            }
            "ufw" => {
                let Some(text) = ufw.as_deref() else {
                    continue;
                };
                rule.forgettable = !text.contains(&rule.marker);
                protocols(rule)
                    .into_iter()
                    .all(|p| ufw_verified(text, rule, p))
            }
            "firewalld" => {
                let zone = &rule.zone;
                if !zones.contains_key(zone) {
                    let flag = format!("--zone={zone}");
                    let active = read("firewall-cmd", &[&flag, "--list-rich-rules"]).await;
                    let persistent =
                        read("firewall-cmd", &["--permanent", &flag, "--list-rich-rules"]).await;
                    zones.insert(zone.clone(), (active, persistent));
                }
                let Some((Some(active), Some(persistent))) = zones.get(zone) else {
                    continue;
                };
                let mut count = 0;
                let expected = {
                    let protocols = protocols(rule);
                    for proto in &protocols {
                        let probe = zone_step(rule, proto, false);
                        let wanted = probe
                            .check
                            .last()
                            .and_then(|arg| arg.split_once('='))
                            .map(|(_, s)| s)
                            .unwrap_or_default();
                        for text in [active, persistent] {
                            if text.lines().any(|line| line == wanted) {
                                count += 1;
                            }
                        }
                    }
                    protocols.len() * 2
                };
                rule.forgettable = count == 0;
                count == expected
            }
            _ => false,
        }
    }
}

pub(super) async fn verify_absent(rule: &Rule) -> Result<()> {
    if !rule.marker.is_empty() && rule.backend == "firewalld" {
        for proto in protocols(rule) {
            for permanent in [true, false] {
                ensure!(
                    !zone_step(rule, proto, permanent).exists().await?,
                    "firewalld rule is still present"
                );
            }
        }
    }
    Ok(())
}

pub(super) async fn change(host: &Host, rule: &Rule, delete: bool) -> Result<()> {
    ensure!(
        host.owns(rule),
        "firewall manager changed or this record has no ownership information"
    );
    ensure!(
        rule.marker.starts_with("armilore-")
            && rule
                .marker
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-'),
        "invalid firewall rule identifier"
    );
    if host.manager == "iptables" {
        ensure!(
            if rule.source.contains(':') {
                host.v6
            } else {
                host.v4
            },
            "requested IP family is unavailable"
        );
    }
    let mut steps = Vec::new();
    for proto in protocols(rule) {
        match host.manager {
            "iptables" => steps.push(table_step(rule, proto)),
            "firewalld" => {
                ensure!(!rule.zone.is_empty(), "unknown firewalld zone");
                steps.push(zone_step(rule, proto, true));
                steps.push(zone_step(rule, proto, false));
            }
            "ufw" => steps.push(ufw_step(rule, proto)),
            _ => bail!("no unambiguous firewall manager available"),
        }
    }
    if host.manager == "ufw" {
        let current = read("ufw", &["show", "added"])
            .await
            .context("cannot read UFW rule ownership")?;
        for proto in protocols(rule) {
            if delete {
                ensure!(
                    ufw_verified(&current, rule, proto),
                    "UFW ownership changed; refusing to remove a different rule"
                );
            } else {
                let marker = format!("{}-{proto}", rule.marker);
                ensure!(
                    !current
                        .lines()
                        .any(|line| ufw_matches(line, rule, proto) || has_marker(line, &marker)),
                    "matching UFW rule already exists"
                );
            }
        }
    } else {
        for step in &steps {
            ensure!(
                step.exists().await? == delete,
                "rule already present or absent; refresh before retrying"
            );
        }
    }
    let mut completed: Vec<&Step> = Vec::new();
    let result = async {
        for step in &steps {
            step.change(delete).await?;
            completed.push(step);
            if step.tool != "ufw" {
                ensure!(step.exists().await? != delete, "rule verification failed");
            }
        }
        if host.manager == "ufw" {
            let current = read("ufw", &["show", "added"])
                .await
                .context("could not verify UFW rules")?;
            ensure!(
                if delete {
                    !current.contains(&rule.marker)
                } else {
                    protocols(rule)
                        .into_iter()
                        .all(|p| ufw_verified(&current, rule, p))
                },
                "UFW did not apply all requested rules"
            );
        }
        Ok::<_, anyhow::Error>(())
    }
    .await;
    if let Err(err) = result {
        let mut incomplete = false;
        for step in completed.into_iter().rev() {
            incomplete |= step.change(!delete).await.is_err();
        }
        if incomplete {
            bail!("{err}; partial rollback, inspect host rules");
        }
        return Err(err);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{Rule, ufw_step};

    #[test]
    fn builds_safe_ufw_arguments() {
        let mut rule = Rule {
            id: 1,
            port: "443".into(),
            protocol: "tcp".into(),
            action: "allow".into(),
            source: "0.0.0.0/0".into(),
            comment: "HTTPS".into(),
            created_at: 0,
            backend: "ufw".into(),
            zone: String::new(),
            marker: "armilore-1".into(),
            verified: false,
            restorable: false,
            forgettable: false,
        };
        let add = ufw_step(&rule, "tcp").add;
        assert_eq!(
            add,
            vec![
                "allow",
                "from",
                "0.0.0.0/0",
                "to",
                "any",
                "port",
                "443",
                "proto",
                "tcp",
                "comment",
                "armilore-1-tcp"
            ]
        );
        rule.action = "deny".into();
        rule.port = "3306".into();
        rule.source = "10.0.0.0/8".into();
        let remove = ufw_step(&rule, "tcp").remove;
        assert_eq!(
            remove,
            vec![
                "--force",
                "delete",
                "deny",
                "from",
                "10.0.0.0/8",
                "to",
                "any",
                "port",
                "3306",
                "proto",
                "tcp"
            ]
        );
    }
}
