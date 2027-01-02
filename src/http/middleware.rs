//! Guards applied to every route, in request order: client-IP pinning, the Origin check,
//! the bind-domain check and the entrance check. The outer response layer also covers
//! guard rejections and fallback errors.

use super::error_page::restricted;
use crate::{auth, state::AppState};
use axum::body::Body;
use axum::extract::{ConnectInfo, Request, State};
use axum::http::{HeaderValue, Method, Response, StatusCode, Uri, header, uri::Authority};
use axum::middleware::Next;
use std::net::{Ipv6Addr, SocketAddr};

// HTTP/2 supplies :authority instead of Host. Use the same source for the
// origin check, domain binding and the browser's terminal connection policy.
fn request_authority(req: &Request) -> Option<&str> {
    req.uri()
        .authority()
        .map(Authority::as_str)
        .or_else(|| req.headers().get(header::HOST)?.to_str().ok())
}

/// Walk from the TCP peer toward the client. Never trust a hop past the first
/// untrusted address. Only the pinned result reaches downstream extractors.
#[derive(Clone)]
pub(crate) struct ClientChain {
    peer: String,
    forwarded: Vec<String>,
}
impl ClientChain {
    fn read(req: &Request) -> Self {
        let peer = req
            .extensions()
            .get::<ConnectInfo<SocketAddr>>()
            .map(|p| p.0.ip().to_canonical().to_string())
            .unwrap_or_default();
        let mut forwarded = Vec::new();
        for v in req.headers().get_all("x-forwarded-for") {
            forwarded.extend(
                v.to_str()
                    .unwrap_or("")
                    .split(',')
                    .map(|s| s.trim().to_owned()),
            );
        }
        if forwarded.is_empty()
            && let Some(v) = req.headers().get("x-real-ip")
        {
            forwarded.push(v.to_str().unwrap_or("").trim().to_owned());
        }
        Self { peer, forwarded }
    }
    fn trusted(&self, policy: &crate::config::AccessPolicy) -> bool {
        !policy.trusted_proxies.is_empty()
            && auth::tokens::permitted(&policy.trusted_proxies, &self.peer)
    }
    pub(crate) fn resolve(&self, policy: &crate::config::AccessPolicy) -> Option<String> {
        let mut ip = self.peer.clone();
        if self.trusted(policy) {
            if self.forwarded.is_empty() || self.forwarded.len() > 32 {
                return None;
            }
            for hop in self.forwarded.iter().rev() {
                if !auth::tokens::permitted(&policy.trusted_proxies, &ip) {
                    break;
                }
                ip = hop
                    .parse::<std::net::IpAddr>()
                    .ok()?
                    .to_canonical()
                    .to_string();
            }
        }
        auth::tokens::permitted(&policy.allow_ips, &ip).then_some(ip)
    }
}
pub(crate) fn secure(state: &AppState, headers: &axum::http::HeaderMap) -> bool {
    state.panel_tls.is_some()
        || headers
            .get("x-forwarded-proto")
            .is_some_and(|p| p == "https")
}
pub async fn pin_client_ip(
    State(state): State<AppState>,
    mut req: Request,
    next: Next,
) -> Response<Body> {
    let chain = ClientChain::read(&req);
    let Ok(policy) = state.config.read().map(|cfg| cfg.policy.clone()) else {
        return restricted(&req, StatusCode::FORBIDDEN);
    };
    // The local installer probes the bound listener directly, even behind a
    // reverse proxy. Never grant that exception to a page, token or session.
    let probe = || {
        let peer = chain.peer.parse::<std::net::IpAddr>().ok()?;
        (req.method() == Method::GET
            && chain.forwarded.is_empty()
            && (peer.is_loopback() || peer == state.listen_addr.ip().to_canonical())
            && req.uri().path() == format!("/{}/api/v1/health", state.entrance())
            && !req.headers().contains_key(header::COOKIE)
            && !req.headers().contains_key(header::AUTHORIZATION))
        .then(|| chain.peer.clone())
    };
    let Some(ip) = chain.resolve(&policy).or_else(probe) else {
        return super::error_page::entrance_error(&req, 403);
    };
    if !chain.trusted(&policy) || req.headers().get_all("x-forwarded-proto").iter().count() != 1 {
        req.headers_mut().remove("x-forwarded-proto");
    }
    req.headers_mut().remove("x-forwarded-for");
    req.headers_mut().remove("x-real-ip");
    if let Ok(value) = ip.parse() {
        req.headers_mut().insert("x-real-ip", value);
    }
    req.extensions_mut().insert(chain);
    next.run(req).await
}

/// When an `Origin` header is present it must be the panel's own `scheme://host`, else 403.
pub async fn origin_check(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response<Body> {
    if let Some(origin) = req.headers().get("origin") {
        let host = request_authority(&req).unwrap_or("");
        let scheme = if secure(&state, req.headers()) {
            "https"
        } else {
            "http"
        };
        if host.is_empty()
            || !origin
                .as_bytes()
                .eq_ignore_ascii_case(format!("{scheme}://{host}").as_bytes())
        {
            return Response::builder()
                .status(StatusCode::FORBIDDEN)
                .body(Body::empty())
                .unwrap();
        }
    }
    next.run(req).await
}

/// With a bind domain configured, the `Host` name must match it.
pub async fn bind_domain_check(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response<Body> {
    let allowed = state.config.read().is_ok_and(|cfg| {
        !cfg.bind_domain_enabled
            || cfg.bind_domain.is_empty()
            || request_authority(&req)
                .and_then(|raw| raw.parse::<Authority>().ok())
                .is_some_and(|a| {
                    !a.as_str().contains('@') && a.host().eq_ignore_ascii_case(&cfg.bind_domain)
                })
    });
    if !allowed {
        return restricted(&req, StatusCode::FORBIDDEN);
    }
    next.run(req).await
}

fn entrance_location(tail: &str, query: Option<&str>) -> String {
    // Browsers can treat a backslash as a slash in a redirect. Emit exactly
    // one leading slash, even for a malformed bookmark.
    let mut location = format!("/{}", tail.trim_start_matches(['/', '\\']));
    if let Some(query) = query {
        location.push('?');
        location.push_str(query);
    }
    location
}

fn prefixed_api_uri(uri: &Uri, entrance: &str) -> Option<Uri> {
    let mut parts = uri.clone().into_parts();
    let target = parts.path_and_query.as_ref()?.as_str();
    parts.path_and_query = Some(format!("/{entrance}{target}").parse().ok()?);
    Uri::from_parts(parts).ok()
}

/// Admit browsers before routing while preserving the original path parameters
/// for external API, metrics and MCP clients.
pub async fn entrance_guard(
    State(state): State<AppState>,
    mut req: Request,
    next: Next,
) -> Response<Body> {
    let expected = state.entrance();
    let tls = secure(&state, req.headers());
    let denial = state
        .config
        .read()
        .map(|cfg| cfg.policy.entrance_response)
        .unwrap_or(1);
    let Some(path) = req.uri().path().strip_prefix('/') else {
        return super::error_page::entrance_error(&req, denial);
    };
    let (first, tail) = path.split_once('/').unwrap_or((path, ""));
    let prefixed_api = tail == "api" || tail.starts_with("api/");
    if first == expected {
        if prefixed_api {
            return next.run(req).await;
        }
        if !matches!(*req.method(), Method::GET | Method::HEAD) {
            return super::error_page::entrance_error(&req, denial);
        }
        return Response::builder()
            .status(StatusCode::FOUND)
            .header(header::LOCATION, entrance_location(tail, req.uri().query()))
            .header(header::CACHE_CONTROL, "no-store")
            .header(header::SET_COOKIE, auth::entrance_cookie(&expected, tls))
            .body(Body::empty())
            .unwrap();
    }

    // Never let the dynamic API route accept an obsolete or arbitrary prefix.
    if first != "api" && prefixed_api {
        return super::error_page::entrance_error(&req, denial);
    }
    let needs_cookie = !auth::has_entrance_cookie(req.headers(), &expected);
    if needs_cookie && auth::session_user(&state.db, req.headers()).is_none() {
        return super::error_page::entrance_error(&req, denial);
    }
    if first == "api" {
        let Some(uri) = prefixed_api_uri(req.uri(), &expected) else {
            return super::error_page::entrance_error(&req, denial);
        };
        *req.uri_mut() = uri;
        return next.run(req).await;
    }

    // Restore the gate on the first page load with a pre-upgrade session.
    // Subsequent asset requests and the login page after logout can use it.
    let mut response = next.run(req).await;
    if needs_cookie
        && response.status().is_success()
        && response
            .headers()
            .get(header::CONTENT_TYPE)
            .is_some_and(|v| v.as_bytes().starts_with(b"text/html"))
    {
        response
            .headers_mut()
            .append(header::SET_COOKIE, auth::entrance_cookie(&expected, tls));
    }
    response
}

// Some browsers do not include WebSockets in 'self'. Add the panel's exact
// host and port, never a scheme-wide ws: or wss: source or an unchecked Host.
fn page_policy(authority: Option<&str>, tls: bool) -> HeaderValue {
    const POLICY: &str = "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; frame-src 'self' blob:; connect-src 'self'";
    let Some(raw) = authority else {
        return HeaderValue::from_static(POLICY);
    };
    let Ok(parsed) = raw.parse::<Authority>() else {
        return HeaderValue::from_static(POLICY);
    };
    let host = parsed.host();
    let ipv6 = host
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .is_some_and(|ip| ip.parse::<Ipv6Addr>().is_ok());
    if !ipv6 && !crate::config::valid_bind_domain(host) {
        return HeaderValue::from_static(POLICY);
    }
    let scheme = if tls { "wss" } else { "ws" };
    let port = parsed.port_u16().unwrap_or(if tls { 443 } else { 80 });
    HeaderValue::from_str(&format!("{POLICY} {scheme}://{host}:{port}"))
        .unwrap_or_else(|_| HeaderValue::from_static(POLICY))
}

pub async fn security_headers(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response<Body> {
    let authority = request_authority(&req).map(str::to_owned);
    let tls = state.panel_tls.is_some()
        || (req.headers().get_all("x-forwarded-proto").iter().count() == 1
            && secure(&state, req.headers())
            && state
                .config
                .read()
                .is_ok_and(|cfg| ClientChain::read(&req).trusted(&cfg.policy)));
    let mut response = next.run(req).await;
    let headers = response.headers_mut();
    // Keep the explicit cache policy of versioned assets, logos and downloads.
    headers
        .entry(header::CACHE_CONTROL)
        .or_insert(HeaderValue::from_static("private, no-store"));
    headers.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    headers.insert("referrer-policy", HeaderValue::from_static("no-referrer"));
    headers.insert("x-frame-options", HeaderValue::from_static("DENY"));
    headers.insert(
        "cross-origin-opener-policy",
        HeaderValue::from_static("same-origin"),
    );
    headers.insert(
        "cross-origin-resource-policy",
        HeaderValue::from_static("same-origin"),
    );
    headers.insert(
        "x-permitted-cross-domain-policies",
        HeaderValue::from_static("none"),
    );
    headers.insert(
        "permissions-policy",
        HeaderValue::from_static("camera=(), geolocation=(), microphone=()"),
    );
    let html = headers
        .get(header::CONTENT_TYPE)
        .is_some_and(|value| value.as_bytes().starts_with(b"text/html"));
    // In particular, preserve the sandbox set by the application logo handler.
    headers.entry(header::CONTENT_SECURITY_POLICY).or_insert_with(|| {
        if html {
            page_policy(authority.as_deref(), tls)
        } else {
            HeaderValue::from_static("default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
        }
    });
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redirects_stay_local_and_preserve_the_query() {
        assert_eq!(entrance_location("", None), "/");
        assert_eq!(entrance_location("", Some("tab=1")), "/?tab=1");
        assert_eq!(
            entrance_location("websites", Some("q=a%2Fb&tab=1")),
            "/websites?q=a%2Fb&tab=1"
        );
        for tail in ["/example.org", "//example.org", r"\example.org"] {
            assert_eq!(entrance_location(tail, None), "/example.org");
        }
    }

    #[test]
    fn api_prefix_preserves_authority_params_and_raw_query() {
        let uri = "https://panel.example/api/v1/files/42?q=a%2Fb&n=2"
            .parse()
            .unwrap();
        let rewritten = prefixed_api_uri(&uri, "my-panel").unwrap();
        assert_eq!(
            rewritten.to_string(),
            "https://panel.example/my-panel/api/v1/files/42?q=a%2Fb&n=2"
        );
    }
}
