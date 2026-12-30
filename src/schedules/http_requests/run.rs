//! Run calls in order, keeping request secrets and response bodies out of task logs.
use super::Call;
use crate::{
    http_client::{self, Failure, HttpRequest, HttpResponse},
    state::AppState,
    tasks::{Cancelled, Control},
};
use anyhow::{Result, ensure};
use rusqlite::params;
use std::time::{Duration, Instant};
use tokio::{
    sync::Semaphore,
    time::{sleep, timeout},
};

static SLOTS: Semaphore = Semaphore::const_new(8);

fn append(state: &AppState, task: i64, line: &str) -> Result<()> {
    state.db.with_conn(|db| {
        ensure!(
            db.execute(
                "UPDATE tasks SET output=output||?2 WHERE id=?1 AND status='running'",
                params![task, line]
            )? == 1,
            "schedule task stopped"
        );
        Ok(())
    })
}

// Every hop goes through the same public-address resolver. Never forward
// authentication headers to a new origin or reset the attempt deadline.
async fn send(call: &Call) -> Result<(HttpResponse, u8)> {
    let mut current = call.endpoint()?;
    let mut req =
        HttpRequest::new(&call.method, current.as_str()).body(call.body.as_bytes().to_vec());
    req.timeout_secs = call.timeout;
    req.block_private_ips = true;
    req.max_response_bytes = 1024 * 1024;
    if !call.expect.is_empty()
        && !call
            .headers
            .iter()
            .any(|h| h.name.eq_ignore_ascii_case("accept-encoding"))
    {
        req = req.header("accept-encoding", "identity");
    }
    for header in &call.headers {
        req = req.header(&header.name, &header.value);
    }
    let mut hops = 0;
    loop {
        let reply = http_client::send(&req).await?;
        if !call.follow || hops == 5 || !matches!(reply.status, 301 | 302 | 303 | 307 | 308) {
            return Ok((reply, hops));
        }
        let Some(mut next) = reply
            .header("location")
            .and_then(|value| current.join(value).ok())
        else {
            return Ok((reply, hops));
        };
        next.set_fragment(None);
        if next.scheme() != current.scheme()
            || next.origin() != current.origin()
            || !next.username().is_empty()
            || next.password().is_some()
            || next == current
            || next.as_str().len() > 4096
        {
            return Ok((reply, hops));
        }
        current = next;
        req.url = current.to_string();
        hops += 1;
    }
}

async fn invoke(state: &AppState, task: i64, call: &Call, position: &str) -> Result<bool> {
    let label = call.label()?;
    for attempt in 0..=call.retries {
        if attempt > 0 {
            sleep(Duration::from_secs(1 << (attempt - 1))).await;
        }
        let permit = SLOTS.acquire().await?;
        append(
            state,
            task,
            &format!(
                "[http start] {position} · {label} · {}/{}\n",
                attempt + 1,
                call.retries + 1
            ),
        )?;
        let start = Instant::now();
        let response = timeout(Duration::from_secs(call.timeout), send(call)).await;
        drop(permit);
        let elapsed = start.elapsed().as_millis();
        let (outcome, success, retryable) = match response {
            Ok(Ok((reply, hops))) => {
                let code = reply.status;
                let ok = (200..300).contains(&code);
                let mismatch = ok
                    && !call.expect.is_empty()
                    && !String::from_utf8_lossy(&reply.body).contains(call.expect.as_str());
                let redirects = if hops == 0 {
                    String::new()
                } else {
                    format!(" · ↪ {hops}")
                };
                let verdict = if call.follow && matches!(code, 301 | 302 | 303 | 307 | 308) {
                    "[http redirect]"
                } else if mismatch {
                    "[http mismatch]"
                } else if ok {
                    "[http ok]"
                } else {
                    "[http error]"
                };
                (
                    format!("{verdict} HTTP {code} · {} B{redirects}", reply.body.len()),
                    ok && !mismatch,
                    matches!(code, 408 | 429 | 500 | 502 | 503 | 504),
                )
            }
            Err(_) => ("[http timeout]".to_owned(), false, true),
            Ok(Err(error)) => {
                let (code, retryable) = match error.downcast_ref::<Failure>() {
                    Some(Failure::Lookup(_)) => ("dns", true),
                    Some(Failure::Tls(_)) => ("tls", false),
                    Some(Failure::Blocked(_)) => ("blocked", false),
                    Some(Failure::TooLarge(_)) => ("large", false),
                    None if error.is::<tokio::time::error::Elapsed>() => ("timeout", true),
                    None => ("network", true),
                };
                (format!("[http {code}]"), false, retryable)
            }
        };
        append(state, task, &format!("{outcome} · {elapsed} ms\n"))?;
        if !retryable || attempt == call.retries {
            return Ok(success);
        }
    }
    Ok(false)
}

pub(crate) async fn execute(
    state: &AppState,
    id: i64,
    task: i64,
    payload: String,
    partial: &mut bool,
) -> Result<String> {
    let mut control = Control::register(task)?;
    let calls = super::open(&state.layout, id, &payload)?;
    let total = calls.len();
    let mut passed = 0;
    for (index, call) in calls.iter().enumerate() {
        let position = format!("{}/{}", index + 1, total);
        let success = tokio::select! {
            biased;
            _=control.requested()=>return Err(anyhow::Error::new(Cancelled).context("[http cancelled]")),
            result=invoke(state,task,call,&position)=>result?,
        };
        if success {
            passed += 1;
            *partial = true;
        }
        append(
            state,
            task,
            &format!("[progress] {}\n", (index + 1) * 100 / total),
        )?;
    }
    if control.close().is_some() {
        return Err(anyhow::Error::new(Cancelled).context("[http cancelled]"));
    }
    let result = format!("[http summary] {passed}/{total}");
    ensure!(passed == total, "{result}");
    Ok(result)
}
