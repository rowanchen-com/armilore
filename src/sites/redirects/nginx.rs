//! Only fixed templates and validated literals become Nginx directives.
//! Use the original request URI so internal rewrites to index.php are not redirects.
use super::{Kind, Preserve, Redirect, local_path, ordered, path_of};
use std::fmt::Write;

fn literal(path: &str) -> String {
    // Source paths allow only ASCII letters, digits, slashes and . _ - ~.
    path.replace('.', "[.]")
}

fn location(rule: &Redirect) -> String {
    let base = rule.target.trim_end_matches('/');
    match rule.preserve {
        Preserve::None => rule.target.clone(),
        Preserve::Query => format!("{}$is_args$args", rule.target),
        Preserve::Uri if rule.kind == Kind::Directory => format!("{base}/$1$is_args$args"),
        Preserve::Uri => format!("{base}$request_uri"),
    }
}

fn fallback(out: &mut String, rule: &Redirect, local: bool) {
    if rule.intercept {
        writeln!(out, "    proxy_intercept_errors on;").unwrap();
        writeln!(out, "    fastcgi_intercept_errors on;").unwrap();
    }
    writeln!(out, "    error_page 404 = @armilore_missing;").unwrap();
    writeln!(out, "    location @armilore_missing {{").unwrap();
    // Failed ACME challenges and protected dotfiles must keep returning 404.
    writeln!(out, r#"        if ($uri ~ "/[.]" ) {{ return 404; }}"#).unwrap();
    if local {
        // Match the original URL, not a front controller's rewritten PHP script.
        let path = path_of(local_path(&rule.target));
        let (variable, prefix) = if let Some(host) = super::hostname(&rule.target) {
            // An alias may still need to redirect to this path on the primary host.
            writeln!(
                out,
                r#"        set $armilore_missing_url "$host$request_uri";"#
            )
            .unwrap();
            ("$armilore_missing_url", literal(host))
        } else {
            ("$request_uri", String::new())
        };
        let escaped = path
            .chars()
            .map(|ch| match ch {
                '.' | '+' | '(' | ')' | '[' | ']' | '?' => format!(r"\x{:02x}", ch as u32),
                _ => ch.to_string(),
            })
            .collect::<String>();
        writeln!(
            out,
            r#"        if ({variable} ~ "^{prefix}{escaped}(?:[?]|$)" ) {{ return 404; }}"#
        )
        .unwrap();
    }
    if rule.preserve == Preserve::Query {
        // A front controller can add internal arguments to $args before the 404.
        writeln!(
            out,
            r#"        if ($request_uri ~ "^[^?]*([?].+)$" ) {{ return {} "{}$1"; }}"#,
            rule.code, rule.target
        )
        .unwrap();
        writeln!(out, "        return {} \"{}\";", rule.code, rule.target).unwrap();
    } else {
        writeln!(out, "        return {} \"{}\";", rule.code, location(rule)).unwrap();
    }
    writeln!(out, "    }}").unwrap();
}

pub(crate) fn render(out: &mut String, rules: &[Redirect], domain: &str, aliases: &[String]) {
    for (idx, rule) in ordered(rules) {
        writeln!(out, "    # Redirect {}", idx + 1).unwrap();
        let destination = location(rule);
        let code = rule.code;
        match rule.kind {
            Kind::Domain => {
                for source in &rule.domains {
                    writeln!(
                        out,
                        "    if ($host = {source}) {{ return {code} \"{destination}\"; }}"
                    )
                    .unwrap();
                }
            }
            Kind::Path | Kind::Directory => {
                let source = literal(&rule.path);
                let suffix = match (rule.kind, rule.preserve) {
                    (Kind::Directory, Preserve::Uri) => "(?:/+([^?]*))?(?:[?].*)?$",
                    (Kind::Directory, _) => "(?:[/?]|$)",
                    _ => "(?:[?]|$)",
                };
                writeln!(out, "    if ($request_uri ~ \"^{source}{suffix}\" ) {{ return {code} \"{destination}\"; }}").unwrap();
            }
            Kind::NotFound => {
                let local = super::hostname(&rule.target).is_none_or(|target| {
                    target == domain || aliases.iter().any(|name| name == target)
                });
                fallback(out, rule, local);
            }
        }
    }
}
