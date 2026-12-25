//! Guards applied to every route, in request order: client-IP pinning, the Origin check,
//! the bind-domain check and the entrance check. Routed responses then get the security
//! headers. Rejections from the guards carry no security headers.

use crate::state::AppState;
use axum::body::Body;
use axum::extract::{ConnectInfo, Request, State};
use axum::http::{HeaderValue, Response, StatusCode, header};
use axum::middleware::Next;
use std::net::SocketAddr;

/// Replaces any client-supplied `X-Forwarded-For` and `X-Real-IP` with the TCP peer address,
/// so audit rows and the login rate limit see the real peer.
pub async fn pin_client_ip(mut req: Request, next: Next) -> Response<Body> {
    let peer = req
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|p| p.0.ip().to_string())
        .unwrap_or_default();
    req.headers_mut().remove("x-forwarded-for");
    req.headers_mut().remove("x-real-ip");
    if let Ok(ip) = peer.parse() {
        req.headers_mut().insert("x-real-ip", ip);
    }
    next.run(req).await
}

/// When an `Origin` header is present it must be the panel's own `scheme://host`, else 403.
/// Dev mode also accepts the Vite dev server on port 5173.
pub async fn origin_check(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response<Body> {
    if let Some(origin) = req.headers().get("origin") {
        let host = req
            .headers()
            .get("host")
            .and_then(|h| h.to_str().ok())
            .or_else(|| req.uri().authority().map(|a| a.as_str()))
            .unwrap_or("");
        let scheme = if state.tls_active { "https" } else { "http" };
        let local_dev = state.dev_mode
            && matches!(
                origin.to_str().unwrap_or(""),
                "http://127.0.0.1:5173" | "http://localhost:5173"
            );
        if !local_dev
            && (host.is_empty()
                || !origin
                    .as_bytes()
                    .eq_ignore_ascii_case(format!("{scheme}://{host}").as_bytes()))
        {
            return Response::builder()
                .status(StatusCode::FORBIDDEN)
                .body(Body::empty())
                .unwrap();
        }
    }
    next.run(req).await
}

/// With a bind domain configured (and outside dev mode), the `Host` name must match it.
pub async fn bind_domain_check(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response<Body> {
    if let Ok(cfg) = state.config.read()
        && cfg.bind_domain_enabled
        && !cfg.bind_domain.is_empty()
        && !state.dev_mode
    {
        let host = req
            .headers()
            .get(header::HOST)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .split(':')
            .next()
            .unwrap_or("");
        if !host.eq_ignore_ascii_case(&cfg.bind_domain) {
            return Response::builder()
                .status(StatusCode::FORBIDDEN)
                .body(Body::from("Domain access restricted"))
                .unwrap();
        }
    }
    next.run(req).await
}

/// Serves only the configured entrance: another first path segment is a plain 404, and the
/// bare `/{entrance}` redirects to `/{entrance}/` so the SPA's relative `<base href>` works.
pub async fn entrance_guard(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response<Body> {
    let expected = state.entrance();
    let path = req.uri().path();
    let seg = path.trim_start_matches('/').split('/').next().unwrap_or("");
    if seg != expected {
        return Response::builder()
            .status(StatusCode::NOT_FOUND)
            .body(Body::from("404 Not Found"))
            .unwrap();
    }
    if path == format!("/{expected}") {
        return Response::builder()
            .status(StatusCode::MOVED_PERMANENTLY)
            .header(header::LOCATION, format!("/{expected}/"))
            .body(Body::empty())
            .unwrap();
    }
    next.run(req).await
}

pub async fn security_headers(req: Request, next: Next) -> Response<Body> {
    let mut response = next.run(req).await;
    let headers = response.headers_mut();
    headers.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    headers.insert("referrer-policy", HeaderValue::from_static("no-referrer"));
    headers.insert("x-frame-options", HeaderValue::from_static("DENY"));
    response
}
