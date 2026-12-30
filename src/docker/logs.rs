//! Container and Compose logs share one timestamped, bounded tail. Project names
//! are resolved through Docker labels, never by running a third-party Compose file.
use super::{
    compose::members::{Member, members},
    execute_cli, valid_name,
};
use anyhow::{Result, ensure};
use futures_util::{StreamExt, stream};
use serde_json::{Value, json};
use std::time::Duration;
use tokio::process::Command;

const MAX_BYTES: usize = 512 * 1024;
const MAX_DAYS: u64 = 31;
const EXPORT_LINES: u16 = 20_000;
const EXPORT_BYTES: usize = 2 * 1024 * 1024;

pub(crate) fn log_tools(kind: &str) -> Option<Value> {
    matches!(kind, "containers" | "compose").then(|| {
        json!({
            "max_days":MAX_DAYS,"export_lines":EXPORT_LINES,"export_bytes":EXPORT_BYTES
        })
    })
}

// Audit what the server returned, never the contents or a browser save event.
pub(crate) fn export_status(data: Option<&Value>) -> &'static str {
    match data {
        Some(v) if v["text"].as_str().is_some_and(|s| !s.is_empty()) && v["missing"] != true => {
            if v["truncated"] == true || v["error"].as_str().is_some_and(|e| !e.is_empty()) {
                "partial"
            } else {
                "success"
            }
        }
        _ => "failed",
    }
}

#[derive(Clone, Copy)]
pub(super) struct Window {
    lines: usize,
    bytes: usize,
    since: u32,
    range: Option<(u64, u64)>,
    export: bool,
}

impl Window {
    pub(super) fn new(
        tail: u16,
        since: u32,
        start: Option<u64>,
        end: Option<u64>,
        export: bool,
    ) -> Result<Self> {
        ensure!(
            u64::from(since) <= MAX_DAYS * 86400,
            "log interval cannot exceed {MAX_DAYS} days"
        );
        let range = match (start, end) {
            (None, None) => None,
            (Some(a), Some(b))
                if since == 0
                    && a > 0
                    && a < b
                    && b - a <= MAX_DAYS * 86400
                    && b <= 253_402_300_799 =>
            {
                Some((a, b))
            }
            _ => {
                anyhow::bail!("provide both log timestamps in order, at most {MAX_DAYS} days apart")
            }
        };
        let lines = if export {
            ensure!(
                (1..=EXPORT_LINES).contains(&tail),
                "invalid export line count"
            );
            tail
        } else {
            tail.clamp(1, 2000)
        };
        Ok(Self {
            lines: usize::from(lines),
            bytes: if export { EXPORT_BYTES } else { MAX_BYTES },
            since,
            range,
            export,
        })
    }
}

#[derive(Default)]
struct Tail {
    lines: Vec<String>,
    limited: bool,
    truncated: bool,
}

impl Tail {
    // Docker prints a UTC RFC3339Nano prefix on both streams. Compare only this
    // prefix so the original order is stable when timestamps match.
    fn trim(&mut self, window: Window) {
        let count = window.lines;
        self.lines.sort_by(|a, b| timestamp(a).cmp(timestamp(b)));
        if self.lines.len() > count {
            self.limited = true;
            self.lines.drain(..self.lines.len() - count);
        }
        let mut available = window.bytes;
        for i in (0..self.lines.len()).rev() {
            let n = self.lines[i].len() + usize::from(i + 1 < self.lines.len());
            if n > available {
                self.truncated = true;
                if i + 1 == self.lines.len() {
                    let line = &mut self.lines[i];
                    line.drain(..line.ceil_char_boundary(line.len() - available));
                    self.lines.drain(..i);
                } else {
                    self.lines.drain(..=i);
                }
                break;
            }
            available -= n;
        }
    }
}

fn timestamp(line: &str) -> &str {
    line.split_once(' ')
        .map(|(key, _)| key)
        .filter(|key| key.ends_with('Z'))
        .unwrap_or("")
}

async fn container(id: &str, label: Option<&str>, window: Window) -> Result<Tail> {
    ensure!(valid_name(id), "invalid container ID");
    // A historical end can precede the newest N records. Apply the time window
    // before limiting rows. CLI pipes still retain only the bounded byte tail.
    let n = if window.range.is_some() {
        "all".to_owned()
    } else {
        (window.lines + 1).to_string()
    };
    let mut args = vec!["logs", "--timestamps", "--tail", n.as_str()];
    let (since, until);
    if let Some((start, end)) = window.range {
        since = start.to_string();
        until = end.to_string();
        args.extend(["--since", since.as_str(), "--until", until.as_str()]);
    } else if window.since > 0 {
        since = format!("{}s", window.since);
        args.extend(["--since", since.as_str()]);
    }
    args.push(id);
    let result = execute_cli(Command::new("docker"), &args, 12, window.bytes, "", None).await?;
    let mut tail = Tail {
        truncated: result.truncated,
        ..Tail::default()
    };
    // Retain only candidates for the merged tail, even for a stream of empty lines.
    for line in [&result.err, &result.out]
        .into_iter()
        .flat_map(|text| text.lines().rev().take(window.lines + 1))
    {
        let rendered = match (label, line.split_once(' ')) {
            (Some(name), Some((time, body))) if time.ends_with('Z') => {
                format!("{time} [{name}] {body}")
            }
            (Some(name), _) => format!("[{name}] {line}"),
            _ => line.to_owned(),
        };
        tail.lines.push(rendered);
    }
    tail.lines.reverse();
    tail.trim(window);
    Ok(tail)
}

async fn merged(list: Vec<Member>, window: Window) -> (Tail, Vec<String>) {
    let mut combined = Tail::default();
    let mut errors = Vec::new();
    let mut pending =
        std::collections::BTreeSet::from_iter(list.iter().map(|item| item.name.clone()));
    let mut requests = stream::iter(list)
        .map(|member| async move {
            let logs = container(&member.id, Some(&member.name), window).await;
            (member.name, logs)
        })
        .buffer_unordered(if window.export { 2 } else { 4 });
    // The agent RPC also needs time to enumerate containers and deliver the reply.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(17);
    while let Ok(Some((name, result))) = tokio::time::timeout_at(deadline, requests.next()).await {
        pending.remove(&name);
        match result {
            Ok(tail) => {
                combined.limited |= tail.limited;
                combined.truncated |= tail.truncated;
                combined.lines.extend(tail.lines);
                combined.trim(window);
            }
            Err(e) => errors.push(format!(
                "{name}: {}",
                e.to_string().chars().take(512).collect::<String>()
            )),
        }
    }
    errors.extend(pending.into_iter().map(|name| format!("{name}: timeout")));
    errors.sort();
    (combined, errors)
}

pub(super) async fn read(
    target: &str,
    project: bool,
    service: Option<&str>,
    member: Option<&str>,
    window: Window,
) -> Result<Value> {
    ensure!(
        member.is_none() || (project && service.is_none() && member.is_some_and(super::hex_id)),
        "invalid Compose log member"
    );
    let mut missing = false;
    let (data, containers, errors) = if project {
        let list = members(target).await?;
        // Resolve each request, including exports, against the current project.
        let selected: Vec<_> = list
            .iter()
            .filter(|m| {
                service.is_none_or(|s| m.service == s) && member.is_none_or(|id| m.id == id)
            })
            .cloned()
            .collect();
        missing = selected.is_empty() && (service.is_some() || member.is_some());
        let (data, errors) = merged(selected, window).await;
        (data, list, errors)
    } else {
        (
            container(target, None, window).await?,
            Vec::new(),
            Vec::new(),
        )
    };
    let mut reply = json!({"text":data.lines.join("\n"),"truncated":data.truncated,"limited":data.limited,
        "missing":missing,"error":errors.join("\n")});
    if project && !window.export {
        reply["containers"] = json!(containers);
    }
    Ok(reply)
}

pub async fn app_logs(project: &str) -> Result<String> {
    let list = members(project).await?;
    ensure!(!list.is_empty(), "no containers found for {project}");
    let count = list.len();
    let (data, errors) = merged(list, Window::new(250, 0, None, None, false)?).await;
    ensure!(errors.len() != count, "{}", errors.join("\n"));
    let mut output = errors;
    if data.truncated {
        output.push("[truncated]".to_owned());
    }
    output.extend(data.lines);
    Ok(output.join("\n"))
}
