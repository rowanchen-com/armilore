//! Minute averages use only intervals observed for that device. The device
//! dictionary keeps repeated names out of the 30-day sample table.
use super::super::io::Rates;
use rusqlite::{Connection, params};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Default)]
struct Total {
    count: u64,
    input: f64,
    output: f64,
}

#[derive(Default)]
pub(super) struct Totals {
    minute: i64,
    devices: BTreeMap<(&'static str, String), Total>,
}

impl Totals {
    pub(super) fn observe(&mut self, io: &Rates) {
        let minute = io.time.div_euclid(60) * 60;
        if self.minute != minute {
            self.minute = minute;
            self.devices.clear();
        }
        for (kind, rates) in [("network", &io.network), ("disk", &io.disk)] {
            for (name, rate) in rates {
                let Some(rate) = rate else { continue };
                let row = self.devices.entry((kind, name.clone())).or_default();
                row.count += 1;
                row.input += rate.input;
                row.output += rate.output;
            }
        }
    }

    pub(super) fn persist(&self, c: &Connection, time: i64) -> rusqlite::Result<()> {
        if self.minute != time || self.devices.is_empty() {
            return Ok(());
        }
        let mut register =
            c.prepare_cached("INSERT OR IGNORE INTO metric_devices(kind,name) VALUES(?1,?2)")?;
        let mut insert = c.prepare_cached(
            "INSERT INTO device_samples(device_id,ts,input,output)
          SELECT id,?3,?4,?5 FROM metric_devices WHERE kind=?1 AND name=?2",
        )?;
        for ((kind, name), sum) in &self.devices {
            register.execute(params![kind, name])?;
            let n = sum.count as f64;
            insert.execute(params![kind, name, time, sum.input / n, sum.output / n])?;
        }
        Ok(())
    }
}

#[derive(Serialize)]
pub(crate) struct Device {
    pub kind: String,
    pub name: String,
}

pub(super) fn list(c: &Connection) -> rusqlite::Result<Vec<Device>> {
    let mut stmt = c.prepare("SELECT kind,name FROM metric_devices ORDER BY kind,name")?;
    let rows = stmt.query_map([], |r| {
        Ok(Device {
            kind: r.get(0)?,
            name: r.get(1)?,
        })
    })?;
    rows.collect()
}

pub(super) fn archive(
    c: &Connection,
    target: &Device,
    start: i64,
    end: i64,
    step: i64,
) -> rusqlite::Result<Vec<Value>> {
    let mut stmt = c.prepare(
        "SELECT ?1 + ((ts - ?1) / ?3) * ?3 AS slot,COUNT(*),
            AVG(input),AVG(output),MAX(input),MAX(output)
         FROM device_samples
         WHERE device_id=(SELECT id FROM metric_devices WHERE kind=?4 AND name=?5)
            AND ts>=?1 AND ts<?2
         GROUP BY slot ORDER BY slot",
    )?;
    let rows = stmt.query_map(params![start, end, step, target.kind, target.name], |r| {
        let time = r.get::<_, i64>(0)?;
        let point = |i: usize| -> rusqlite::Result<Value> {
            let input = r.get::<_, f64>(i)?;
            let output = r.get::<_, f64>(i + 1)?;
            Ok(if target.kind == "network" {
                json!({"time":time,"download":input,"upload":output})
            } else {
                json!({"time":time,"read":input,"write":output})
            })
        };
        Ok(json!({"count":r.get::<_,i64>(1)?,"mean":point(2)?,"peak":point(4)?}))
    })?;
    rows.collect()
}
