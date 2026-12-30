//! Bounded read-only scans. Disk work stops when the client closes the response.
use super::files::file_error;
use crate::http::error::{ApiError, ApiResult};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

pub(super) struct Events {
    tx: tokio::sync::mpsc::Sender<Value>,
    last: Instant,
}

impl Events {
    pub(super) fn closed(&self) -> bool {
        self.tx.is_closed()
    }

    pub(super) fn update(&mut self, event: impl FnOnce() -> Value) -> anyhow::Result<bool> {
        anyhow::ensure!(!self.tx.is_closed(), "cancelled");
        if self.last.elapsed() < Duration::from_millis(200) || self.tx.capacity() == 0 {
            return Ok(false);
        }
        self.last = Instant::now();
        Ok(self.tx.try_send(json!({"progress":event()})).is_ok())
    }
}

/// An explicit scan lives only as long as its response. Drop intermediate
/// updates if the client is slow, but always deliver the terminal result.
pub(super) fn scan(
    state: crate::state::AppState,
    work: impl FnOnce(&crate::state::AppState, &mut Events) -> anyhow::Result<Value> + Send + 'static,
) -> ApiResult {
    use axum::{
        body::Body,
        http::{Response, StatusCode, header},
    };
    use tokio::sync::mpsc;

    let permit = crate::files::DIRECTORY_SCANS
        .try_acquire()
        .map_err(|_| ApiError {
            status: StatusCode::TOO_MANY_REQUESTS,
            message: "File inspection busy".into(),
        })?;
    let (tx, rx) = mpsc::channel::<Value>(2);
    tokio::task::spawn_blocking(move || {
        let mut events = Events {
            tx,
            last: Instant::now(),
        };
        let result = work(&state, &mut events);
        drop(permit);
        let end = match result {
            Ok(data) => json!({"ok":true, "data":data}),
            Err(e) => {
                let error = file_error(e);
                json!({"ok":false,"status":error.status.as_u16(),"error":error.message})
            }
        };
        let _ = events.tx.blocking_send(end);
    });
    let stream = futures_util::stream::unfold(rx, |mut rx| async move {
        let item = rx.recv().await?;
        Some((Ok::<_, std::convert::Infallible>(format!("{item}\n")), rx))
    });
    Response::builder()
        .header(header::CONTENT_TYPE, "application/x-ndjson")
        .header(header::CACHE_CONTROL, "private, no-store, no-transform")
        .header(header::CONTENT_ENCODING, "identity")
        .header("x-accel-buffering", "no")
        .body(Body::from_stream(stream))
        .map_err(|e| ApiError::internal(e.to_string()))
}
