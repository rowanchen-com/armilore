//! Persist the ordered selection before scheduling the first statement. The
//! journal is append-only, so a restart cannot turn unstarted items into failures.
use serde::Serialize;

const QUEUED: &str = "[maintenance queued] ";

pub(crate) fn start(label: &str, tables: impl ExactSizeIterator<Item = String>) -> String {
    let mut output = format!("[maintenance start] {label} · {}\n", tables.len());
    for table in tables {
        output.push_str(QUEUED);
        output.push_str(&table);
        output.push('\n');
    }
    output
}

#[derive(Serialize)]
pub(crate) struct ResultRow<'a> {
    table: &'a str,
    status: &'static str,
    // Preserve all 64 bits in clients that use IEEE-754 JSON numbers.
    rows: Option<&'a str>,
    error: Option<&'a str>,
}

pub(crate) fn report<'a>(output: &'a str, status: &str) -> Vec<ResultRow<'a>> {
    let mut items: Vec<ResultRow<'a>> = Vec::new();
    let mut current = 0;
    for line in output.lines() {
        if let Some(table) = line.strip_prefix(QUEUED) {
            items.push(ResultRow {
                table,
                status: if status == "running" {
                    "queued"
                } else {
                    "skipped"
                },
                rows: None,
                error: None,
            });
            continue;
        }
        let Some(item) = items.get_mut(current) else {
            continue;
        };
        if line.starts_with("[maintenance running] ") {
            item.status = if status == "running" {
                "running"
            } else {
                "interrupted"
            };
            continue;
        }
        if let Some(data) = line.strip_prefix("[maintenance rows] ") {
            item.rows = data
                .strip_prefix(item.table)
                .and_then(|v| v.strip_prefix(" · "))
                .filter(|v| v.parse::<u64>().is_ok());
            item.status = if item.rows.is_some() {
                "success"
            } else {
                "interrupted"
            };
        } else if let Some(data) = line.strip_prefix("[maintenance error] ") {
            item.error = data
                .strip_prefix(item.table)
                .and_then(|v| v.strip_prefix(" · "));
            item.status = "failed";
        } else if let Some(data) = line.strip_prefix("[maintenance unknown] ") {
            item.error = data
                .strip_prefix(item.table)
                .and_then(|v| v.strip_prefix(" · "));
            item.status = "interrupted";
        } else if line.strip_prefix("[maintenance ok] ") == Some(item.table) {
            item.status = "success";
        } else {
            continue;
        }
        current += 1;
    }
    items
}
