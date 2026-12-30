//! Site redirects. The same normalized rules feed the workbench inspector and Nginx.
mod nginx;
pub(crate) use nginx::render;

use super::nginx::normalize_domain;
use anyhow::{Context, Result, ensure};
use hyper::Uri;
use serde::{Deserialize, Serialize};
use std::{cmp::Reverse, collections::HashSet};

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Kind {
    Domain,
    Path,
    Directory,
    #[serde(rename = "404")]
    NotFound,
}

#[derive(Clone, Copy, PartialEq, Eq, Default, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Preserve {
    #[default]
    None,
    Query,
    Uri,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Redirect {
    #[serde(default)]
    name: String,
    pub(crate) enabled: bool,
    kind: Kind,
    #[serde(default)]
    domains: Vec<String>,
    #[serde(default)]
    path: String,
    target: String,
    code: u16,
    #[serde(default)]
    preserve: Preserve,
    #[serde(default)]
    intercept: bool,
}

#[derive(Serialize)]
pub struct Hop {
    rule: usize,
    code: u16,
    destination: String,
}

const ACME: &str = "/.well-known/acme-challenge/";

fn path_of(url: &str) -> &str {
    url.split_once('?').map_or(url, |(path, _)| path)
}

fn hostname(url: &str) -> Option<&str> {
    if url.starts_with('/') {
        return None;
    }
    let (scheme, rest) = url.split_once("://")?;
    let authority = rest.split(['/', '?']).next()?;
    // A service on another port does not share the site's listeners.
    if let Some((host, port)) = authority.rsplit_once(':') {
        if !matches!((scheme, port), ("http", "80") | ("https", "443")) {
            return Some(authority);
        }
        return Some(host.trim_end_matches('.'));
    }
    Some(authority.trim_end_matches('.'))
}

fn local_path(url: &str) -> &str {
    if url.starts_with('/') {
        return url;
    }
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    rest.find('/').map_or("/", |idx| &rest[idx..])
}

fn validate_target(raw: &str, preserve: Preserve) -> Result<String> {
    let value = raw.trim();
    ensure!(
        !value.is_empty()
            && value.len() <= 2048
            && value
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"/._~:-+,@!?=&%()[]".contains(&c)),
        "use a URL-encoded path or HTTP(S) URL without fragments or variables"
    );
    ensure!(
        preserve == Preserve::None || !value.contains('?'),
        "a fixed query cannot be combined with retained parameters"
    );
    let uri = value.parse::<Uri>().context("invalid redirect target")?;
    let path = uri.path();
    ensure!(
        !path.starts_with("//") && !path.split('/').any(|s| matches!(s, "." | "..")),
        "use a normalized destination path"
    );
    // Browsers can resolve escaped dot segments before issuing the next request.
    for part in path.split('/') {
        let normalized = part.to_ascii_lowercase().replace("%2e", ".");
        ensure!(
            !matches!(normalized.as_str(), "." | ".."),
            "invalid destination path"
        );
    }
    for part in value.split('%').skip(1) {
        ensure!(
            part.len() >= 2 && part.as_bytes()[..2].iter().all(u8::is_ascii_hexdigit),
            "invalid URL escape"
        );
    }
    if value.starts_with('/') {
        ensure!(
            !value.starts_with("//"),
            "a local redirect must begin with one slash"
        );
        return Ok(value.to_owned());
    }
    ensure!(
        matches!(uri.scheme_str(), Some("http" | "https")),
        "use HTTP or HTTPS"
    );
    let authority = uri.authority().context("redirect requires a hostname")?;
    ensure!(
        !authority.as_str().contains('@'),
        "credentials are not allowed in redirects"
    );
    let host = authority.host();
    if host.starts_with('[') && host.ends_with(']') {
        host[1..host.len() - 1]
            .parse::<std::net::Ipv6Addr>()
            .context("invalid IPv6 target")?;
    } else {
        normalize_domain(host)?;
    }
    let mut result = format!(
        "{}://{}",
        uri.scheme_str().context("missing scheme")?,
        host.to_ascii_lowercase()
    );
    if authority.as_str().len() != host.len() {
        let port = authority
            .port_u16()
            .filter(|p| *p > 0)
            .context("invalid target port")?;
        result.push_str(&format!(":{port}"));
    }
    result.push_str(if path.is_empty() { "/" } else { path });
    if let Some(query) = uri.query() {
        result.push('?');
        result.push_str(query);
    }
    Ok(result)
}

impl Redirect {
    pub(crate) fn redirects_host(&self, host: &str) -> bool {
        self.enabled && self.kind == Kind::Domain && self.matches(host, "/", false)
    }

    fn normalize(&mut self, bound: &[&str]) -> Result<()> {
        self.name = self.name.trim().into();
        ensure!(
            self.name.chars().count() <= 64 && !self.name.chars().any(char::is_control),
            "invalid rule name"
        );
        ensure!(
            matches!(self.code, 301 | 302 | 307 | 308),
            "invalid redirect status"
        );
        self.target = validate_target(&self.target, self.preserve)?;
        self.intercept &= self.kind == Kind::NotFound;
        if self.kind == Kind::Domain {
            ensure!(
                !self.domains.is_empty() && self.domains.len() <= 65,
                "select source domains"
            );
            ensure!(
                !self.target.starts_with('/'),
                "domain redirects need an absolute URL"
            );
            for domain in &mut self.domains {
                *domain = normalize_domain(domain)?;
                ensure!(
                    !self.enabled || bound.contains(&domain.as_str()),
                    "domain is not bound to this site: {domain}"
                );
            }
            self.domains.sort();
            self.domains.dedup();
        } else {
            self.domains.clear();
        }
        if matches!(self.kind, Kind::Path | Kind::Directory) {
            self.path = self.path.trim().to_owned();
            ensure!(
                self.path.starts_with('/')
                    && self.path.len() <= 512
                    && self
                        .path
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"/._~-".contains(&c))
                    && !self.path.contains("//")
                    && !self.path.contains("/."),
                "use a literal path without wildcards, hidden files or query parameters"
            );
            if self.kind == Kind::Directory {
                self.path = self.path.trim_end_matches('/').into();
                ensure!(
                    !self.path.is_empty(),
                    "use a domain rule to redirect an entire site"
                );
            }
        } else {
            self.path.clear();
        }
        if self.enabled && self.kind == Kind::NotFound && self.preserve == Preserve::Uri {
            ensure!(
                hostname(&self.target).is_some_and(|h| !bound.contains(&h)),
                "retaining the missing URI requires a target outside this site"
            );
        }
        Ok(())
    }

    fn matches(&self, host: &str, path: &str, missing: bool) -> bool {
        match self.kind {
            Kind::Domain => self.domains.iter().any(|d| d == host),
            Kind::Path => path == self.path,
            Kind::Directory => path
                .strip_prefix(self.path.as_str())
                .is_some_and(|rest| rest.is_empty() || rest.starts_with('/')),
            Kind::NotFound => missing && !path.contains("/."),
        }
    }

    fn destination(&self, uri: &str) -> String {
        let base = self.target.trim_end_matches('/');
        let query = uri
            .get(path_of(uri).len()..)
            .filter(|s| s.len() > 1)
            .unwrap_or("");
        match self.preserve {
            Preserve::None => self.target.clone(),
            Preserve::Query => format!("{}{query}", self.target),
            Preserve::Uri if self.kind == Kind::Directory => {
                let suffix = path_of(uri)[self.path.len()..].trim_start_matches('/');
                format!("{base}/{suffix}{query}")
            }
            Preserve::Uri => format!("{base}{uri}"),
        }
    }
}

// Host selection precedes exact paths, then the longest matching directory,
// with an optional error handler last. Preserve input order for editing.
fn ordered(rules: &[Redirect]) -> Vec<(usize, &Redirect)> {
    let mut sorted: Vec<_> = rules
        .iter()
        .enumerate()
        .filter(|(_, rule)| rule.enabled)
        .collect();
    sorted.sort_by_key(|(_, rule)| {
        let priority = match rule.kind {
            Kind::Domain => 0,
            Kind::Path => 1,
            Kind::Directory => 2,
            Kind::NotFound => 3,
        };
        (priority, Reverse(rule.path.len()))
    });
    sorted
}

fn trace(
    active: &[(usize, &Redirect)],
    bound: &[&str],
    host: &str,
    uri: &str,
    mut missing: bool,
) -> Result<Vec<Hop>> {
    let mut host = host.to_owned();
    let mut uri = uri.to_owned();
    let mut hops = Vec::new();
    let mut visited = HashSet::new();
    loop {
        let path = path_of(&uri);
        if path.strip_prefix(ACME).is_some_and(|token| {
            !token.is_empty()
                && token
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        }) {
            break;
        }
        let Some(&(idx, rule)) = active.iter().find(|(_, r)| r.matches(&host, path, missing))
        else {
            break;
        };
        if rule.kind == Kind::NotFound
            && hostname(&rule.target).is_none_or(|h| h == host)
            && path == path_of(local_path(&rule.target))
        {
            break;
        }
        // A directory rule can run twice while stripping one directory at a time.
        ensure!(
            visited.insert((host.clone(), path.to_owned())),
            "redirect loop at rule {}",
            idx + 1
        );
        ensure!(
            hops.len() < 64 && uri.len() <= 16_384,
            "redirect chain keeps growing at rule {}",
            idx + 1
        );
        let destination = rule.destination(&uri);
        hops.push(Hop {
            rule: idx + 1,
            code: rule.code,
            destination: destination.clone(),
        });
        if let Some(name) = hostname(&destination) {
            if !bound.contains(&name) {
                break;
            }
            host = name.to_owned();
        }
        uri = local_path(&destination).to_owned();
        missing = false;
    }
    Ok(hops)
}

pub fn validate(rules: &mut [Redirect], domain: &str, aliases: &[String]) -> Result<()> {
    ensure!(rules.len() <= 64, "at most 64 redirect rules");
    let bound: Vec<_> = std::iter::once(domain)
        .chain(aliases.iter().map(String::as_str))
        .collect();
    let mut sources = HashSet::new();
    for (idx, rule) in rules.iter_mut().enumerate() {
        rule.normalize(&bound)
            .with_context(|| format!("redirect rule {} is invalid", idx + 1))
            .map_err(|error| anyhow::anyhow!("{error:#}"))?;
        if !rule.enabled {
            continue;
        }
        let unique = match rule.kind {
            Kind::Domain => rule
                .domains
                .iter()
                .all(|d| sources.insert(format!("host:{d}"))),
            Kind::Path => sources.insert(format!("exact:{}", rule.path)),
            Kind::Directory => sources.insert(format!("prefix:{}", rule.path)),
            Kind::NotFound => sources.insert("404".to_owned()),
        };
        ensure!(unique, "duplicate redirect source in rule {}", idx + 1);
    }
    let active = ordered(rules);
    if active.is_empty() {
        return Ok(());
    }
    for host in &bound {
        trace(&active, &bound, host, "/", false)?;
    }
    // Path rules are identical across hosts not redirected as a whole.
    if let Some(host) = bound
        .iter()
        .find(|host| !active.iter().any(|(_, r)| r.redirects_host(host)))
    {
        for (_, rule) in &active {
            match rule.kind {
                Kind::Path => {
                    trace(&active, &bound, host, &rule.path, false)?;
                }
                Kind::Directory => {
                    // An exact rule at /docs/ can mask a loop at /docs/page.
                    // '!' cannot occur in configured source paths.
                    for suffix in ["", "/", "/!"] {
                        trace(
                            &active,
                            &bound,
                            host,
                            &format!("{}{suffix}", rule.path),
                            false,
                        )?;
                    }
                }
                Kind::NotFound => {
                    if hostname(&rule.target).is_none_or(|name| bound.contains(&name)) {
                        let dest = local_path(&rule.target);
                        let hops = trace(
                            &active,
                            &bound,
                            hostname(&rule.target).unwrap_or(host),
                            dest,
                            false,
                        )?;
                        ensure!(
                            hops.is_empty(),
                            "choose a direct destination for 404 responses"
                        );
                    }
                }
                Kind::Domain => {}
            }
        }
    }
    Ok(())
}

pub fn inspect(
    rules: &[Redirect],
    domain: &str,
    aliases: &[String],
    host: &str,
    uri: &str,
    missing: bool,
) -> Result<Vec<Hop>> {
    let bound: Vec<_> = std::iter::once(domain)
        .chain(aliases.iter().map(String::as_str))
        .collect();
    let host = normalize_domain(host)?;
    ensure!(bound.contains(&host.as_str()), "choose a bound domain");
    ensure!(
        uri.starts_with('/')
            && !uri.starts_with("//")
            && uri.len() <= 4096
            && !uri.contains(['#', '\\'])
            && !uri.chars().any(|c| c.is_whitespace() || c.is_control()),
        "enter a path and optional query"
    );
    trace(&ordered(rules), &bound, &host, uri, missing)
}
