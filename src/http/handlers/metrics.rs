//! Opt-in Prometheus endpoint. The sampler is shared with the overview and alerts.
use crate::{
    config::VERSION,
    http::{error::ApiResult, extract::MetricsToken},
    state::AppState,
    telemetry::{DiskItem, MetricSample, Snapshot},
};
use axum::{extract::State, http::header, response::IntoResponse};
use std::{
    collections::BTreeMap,
    fmt::{Display, Write},
};

pub(super) fn routes() -> axum::Router<AppState> {
    axum::Router::new().route("/metrics", axum::routing::get(prometheus))
}

async fn prometheus(State(state): State<AppState>, _: MetricsToken) -> ApiResult {
    let (snapshot, sample) = state.telemetry.current();
    let inventory = state.telemetry.inventory()?;
    let mut out = String::with_capacity(4096);
    family(&mut out, "build_info", "Armilore panel version.");
    labeled(&mut out, "build_info", "version", VERSION, 1);
    host_metrics(&mut out, &snapshot, &sample);
    if let Some(count) = state.telemetry.container_count() {
        gauge(
            &mut out,
            "host_containers",
            "Docker containers visible to the panel.",
            count,
        );
    }
    gauge(
        &mut out,
        "websites",
        "Managed websites.",
        inventory.websites,
    );
    gauge(
        &mut out,
        "database_profiles",
        "Configured database connections.",
        inventory.databases,
    );
    gauge(
        &mut out,
        "schedules",
        "Configured scheduled jobs.",
        inventory.schedules,
    );
    gauge(
        &mut out,
        "installed_apps",
        "Installed application instances.",
        inventory.installed,
    );
    gauge(
        &mut out,
        "alerts_open",
        "Unresolved monitoring alerts.",
        inventory.open_alerts,
    );

    Ok((
        [(
            header::CONTENT_TYPE,
            "text/plain; version=0.0.4; charset=utf-8",
        )],
        out,
    )
        .into_response())
}

fn host_metrics(out: &mut String, host: &Snapshot, sample: &MetricSample) {
    gauge(
        out,
        "host_sample_timestamp_seconds",
        "Unix time of the latest host sample.",
        sample.time,
    );
    gauge(
        out,
        "host_uptime_seconds",
        "Time since host boot.",
        host.host.uptime,
    );
    gauge(out, "host_cpu_cores", "Logical CPU cores.", host.cpu.cores);
    gauge(
        out,
        "host_cpu_usage_ratio",
        "Fraction of CPU capacity in use.",
        sample.cpu / 100.,
    );
    gauge(
        out,
        "host_memory_usage_ratio",
        "Fraction of host memory in use.",
        sample.memory / 100.,
    );
    gauge(
        out,
        "host_memory_bytes",
        "Host memory capacity.",
        host.memory.total,
    );
    gauge(
        out,
        "host_memory_used_bytes",
        "Host memory in use.",
        host.memory.used,
    );
    gauge(
        out,
        "host_memory_available_bytes",
        "Memory available to applications.",
        host.memory.available,
    );
    gauge(
        out,
        "host_swap_bytes",
        "Host swap capacity.",
        host.swap.total,
    );
    gauge(
        out,
        "host_swap_used_bytes",
        "Host swap in use.",
        host.swap.used,
    );
    gauge(out, "host_load1", "One-minute load average.", sample.load);
    gauge(
        out,
        "host_load5",
        "Five-minute load average.",
        host.load.load5,
    );
    gauge(
        out,
        "host_load15",
        "Fifteen-minute load average.",
        host.load.load15,
    );
    gauge(
        out,
        "host_network_receive_bytes_per_second",
        "Network receive rate.",
        sample.download,
    );
    gauge(
        out,
        "host_network_transmit_bytes_per_second",
        "Network transmit rate.",
        sample.upload,
    );
    gauge(
        out,
        "host_disk_read_bytes_per_second",
        "Host disk read rate.",
        sample.read,
    );
    gauge(
        out,
        "host_disk_write_bytes_per_second",
        "Host disk write rate.",
        sample.write,
    );

    // A mount point may occur more than once. Emit one series per visible
    // path and keep the members of each metric family contiguous.
    let mounts: BTreeMap<&str, &DiskItem> =
        host.disks.iter().map(|d| (d.path.as_str(), d)).collect();
    if mounts.is_empty() {
        return;
    }
    family(
        out,
        "host_disk_usage_ratio",
        "Fraction of filesystem capacity in use.",
    );
    for (path, disk) in &mounts {
        labeled(
            out,
            "host_disk_usage_ratio",
            "path",
            path,
            disk.percent / 100.,
        );
    }
    family(out, "host_disk_bytes", "Filesystem capacity.");
    for (path, disk) in &mounts {
        labeled(out, "host_disk_bytes", "path", path, disk.size);
    }
    family(
        out,
        "host_disk_available_bytes",
        "Filesystem capacity available to users.",
    );
    for (path, disk) in &mounts {
        labeled(out, "host_disk_available_bytes", "path", path, disk.free);
    }
}

// Names and help strings are constants. Only label values come from the host.
fn family(out: &mut String, name: &str, help: &str) {
    let _ = writeln!(
        out,
        "# HELP armilore_{name} {help}\n# TYPE armilore_{name} gauge"
    );
}

fn gauge(out: &mut String, name: &str, help: &str, value: impl Display) {
    family(out, name, help);
    let _ = writeln!(out, "armilore_{name} {value}");
}

fn labeled(out: &mut String, name: &str, label: &str, text: &str, value: impl Display) {
    let _ = write!(out, "armilore_{name}{{{label}=\"");
    for ch in text.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            _ => out.push(ch),
        }
    }
    let _ = writeln!(out, "\"}} {value}");
}
