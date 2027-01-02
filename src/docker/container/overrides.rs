//! Merge validated fields into the pinned engine spec. Never send existing
//! commands, labels or environment contents back to the editor.
use super::{CreateOptions, HealthCheck};
use anyhow::{Context, Result};
use serde_json::{Value, json};

impl CreateOptions {
    pub(in crate::docker) fn apply_overrides(&self, spec: &mut Value) -> Result<()> {
        for (key, value) in [
            ("Hostname", &self.hostname),
            ("User", &self.user),
            ("WorkingDir", &self.workdir),
            ("StopSignal", &self.stop_signal),
        ] {
            if !value.is_empty() {
                spec[key] = json!(value);
            }
        }
        if let Some(seconds) = self.stop_timeout {
            spec["StopTimeout"] = json!(seconds);
        }
        if !self.entrypoint.is_empty() {
            spec["Entrypoint"] = json!([self.entrypoint]);
        }
        if !self.command.is_empty() {
            spec["Cmd"] = json!(self.command);
        }
        for pair in &self.labels {
            let (key, value) = pair.split_once('=').context("invalid label")?;
            spec["Labels"][key] = json!(value);
        }
        spec["Tty"] = json!(self.tty);
        spec["OpenStdin"] = json!(self.open_stdin);
        if let Some(health) = &self.health {
            spec["Healthcheck"] = match health {
                HealthCheck::Disabled => json!({"Test":["NONE"]}),
                HealthCheck::Custom {
                    command,
                    interval,
                    timeout,
                    start_period,
                    retries,
                } => {
                    let ns = |seconds: &u32| u64::from(*seconds) * 1_000_000_000;
                    json!({"Test":["CMD-SHELL",command],"Interval":ns(interval),"Timeout":ns(timeout),"StartPeriod":ns(start_period),"Retries":retries})
                }
            };
        }
        let host = &mut spec["HostConfig"];
        host["ReadonlyRootfs"] = json!(self.read_only);
        host["Privileged"] = json!(self.privileged);
        if self.init || !host["Init"].is_null() {
            host["Init"] = json!(self.init);
        }
        if let Some(shm) = self.shm {
            host["ShmSize"] = json!(u64::from(shm) * 1024 * 1024);
        }
        if self.no_new_privileges {
            let mut opts = host["SecurityOpt"].as_array().cloned().unwrap_or_default();
            opts.retain(|v| {
                !v.as_str()
                    .is_some_and(|s| s.starts_with("no-new-privileges"))
            });
            opts.push(json!("no-new-privileges=true"));
            host["SecurityOpt"] = json!(opts);
        }
        if !self.cap_add.is_empty() || self.drop_caps {
            host["CapAdd"] = json!(self.cap_add);
        }
        if self.drop_caps {
            host["CapDrop"] = json!(["ALL"]);
        } else if !self.cap_drop.is_empty() {
            host["CapDrop"] = json!(self.cap_drop);
        }
        if !self.devices.is_empty() {
            host["Devices"] = json!(self.devices_json()?);
        }
        if !self.dns.is_empty() {
            host["Dns"] = json!(self.dns);
        }
        if !self.ulimits.is_empty() {
            let mut limits = host["Ulimits"].as_array().cloned().unwrap_or_default();
            for lim in &self.ulimits {
                limits.retain(|v| v["Name"] != lim.name);
                limits.push(json!({"Name":lim.name,"Soft":lim.soft,"Hard":lim.hard}));
            }
            host["Ulimits"] = json!(limits);
        }
        if !self.log_driver.is_empty() || self.log_size.is_some() {
            let driver = if self.log_driver.is_empty() {
                "json-file"
            } else {
                &self.log_driver
            };
            let mut options = json!({});
            if let Some(size) = self.log_size {
                options["max-size"] = json!(format!("{size}m"));
                options["max-file"] = json!(self.log_files.unwrap_or(3).to_string());
            }
            host["LogConfig"] = json!({"Type":driver,"Config":options});
        }
        Ok(())
    }
}
