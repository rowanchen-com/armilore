//! The React SPA, embedded from `web/dist` at build time. Unknown paths get `index.html`
//! with a `<base href="/{entrance}/">`, so client-side routes work under the entrance.

use crate::state::AppState;
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{HeaderValue, Response, StatusCode, header};
use rust_embed::Embed;

#[derive(Embed)]
#[folder = "web/dist"]
struct WebAssets;

pub async fn root(State(state): State<AppState>) -> Response<Body> {
    serve_spa(&state.entrance(), "")
}

pub async fn catchall(
    State(state): State<AppState>,
    Path((_entrance, path)): Path<(String, String)>,
) -> Response<Body> {
    serve_spa(&state.entrance(), &path)
}

fn serve_spa(entrance: &str, rel_path: &str) -> Response<Body> {
    let trimmed = rel_path.trim_start_matches('/');

    // Strict 404 for missing static assets so the browser never parses HTML as JS or CSS.
    if trimmed.starts_with("assets/")
        || trimmed.ends_with(".js")
        || trimmed.ends_with(".css")
        || trimmed.ends_with(".map")
    {
        return match WebAssets::get(trimmed) {
            Some(file) => asset_response(trimmed, file.data.into_owned()),
            None => Response::builder()
                .status(StatusCode::NOT_FOUND)
                .body(Body::from("asset not found"))
                .unwrap(),
        };
    }

    if !trimmed.is_empty()
        && let Some(file) = WebAssets::get(trimmed)
    {
        return asset_response(trimmed, file.data.into_owned());
    }

    match WebAssets::get("index.html") {
        Some(file) => {
            let html = String::from_utf8_lossy(file.data.as_ref());
            let base_tag = format!("<base href=\"/{entrance}/\" />");
            let injected = if html.contains("<head>") {
                html.replacen("<head>", &format!("<head>\n    {base_tag}"), 1)
            } else {
                html.into_owned()
            };
            Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
                .header(header::CACHE_CONTROL, "no-store")
                .body(Body::from(injected))
                .unwrap()
        }
        None => Response::builder()
            .status(StatusCode::SERVICE_UNAVAILABLE)
            .body(Body::from("Armilore UI bundle missing"))
            .unwrap(),
    }
}

/// Hashed files under `assets/` are cached for a year; other files for an hour.
fn asset_response(path: &str, bytes: Vec<u8>) -> Response<Body> {
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    let cache = if path.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "public, max-age=3600"
    };
    Response::builder()
        .status(StatusCode::OK)
        .header(
            header::CONTENT_TYPE,
            HeaderValue::from_str(mime.as_ref())
                .unwrap_or(HeaderValue::from_static("application/octet-stream")),
        )
        .header(header::CACHE_CONTROL, cache)
        .body(Body::from(bytes))
        .unwrap()
}
