//! HTTP layer. Every route lives under the security entrance: the JSON API at
//! `/{entrance}/api/v1` and the embedded SPA at `/{entrance}/`. Anything else is a plain
//! 404.

mod download;
mod error;
mod extract;
mod handlers;
mod middleware;
mod spa;

use crate::state::AppState;
use axum::Router;
use axum::body::Body;
use axum::http::{Response, StatusCode, header};
use axum::middleware::{from_fn, from_fn_with_state};
use axum::routing::get;
use tower_http::compression::CompressionLayer;

pub fn router(state: AppState) -> Router {
    let api = handlers::routes();

    // The last layer added runs first. Security headers wrap the full router, then requests
    // pass compression, client-IP pinning, the Origin, bind-domain and entrance checks before
    // reaching the route or fallback.
    Router::new()
        .nest("/{entrance}/api/v1", api)
        .route(
            "/{entrance}/api/{*rest}",
            get(api_not_found)
                .post(api_not_found)
                .put(api_not_found)
                .delete(api_not_found),
        )
        .route("/{entrance}", get(spa::root)) // the entrance guard redirects to the trailing slash
        .route("/{entrance}/", get(spa::root))
        .route("/{entrance}/{*path}", get(spa::catchall))
        .fallback(not_found_404)
        .layer(from_fn_with_state(
            state.clone(),
            middleware::entrance_guard,
        ))
        .layer(from_fn_with_state(
            state.clone(),
            middleware::bind_domain_check,
        ))
        .layer(from_fn_with_state(state.clone(), middleware::origin_check))
        .layer(from_fn(middleware::pin_client_ip))
        .layer(CompressionLayer::new())
        .layer(from_fn_with_state(
            state.clone(),
            middleware::security_headers,
        ))
        .with_state(state)
}

async fn api_not_found() -> Response<Body> {
    Response::builder()
        .status(StatusCode::NOT_FOUND)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(r#"{"ok":false,"error":"api route not found"}"#))
        .unwrap()
}

async fn not_found_404() -> Response<Body> {
    Response::builder()
        .status(StatusCode::NOT_FOUND)
        .body(Body::from("404 Not Found"))
        .unwrap()
}
