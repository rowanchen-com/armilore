//! Native Rust RFC 8555 ACME client (Let's Encrypt / ZeroSSL) with HTTP-01 webroot and
//! Cloudflare / Aliyun / Tencent DNSPod DNS-01 automation.

pub mod client;
pub(crate) mod deployment;
pub mod dns;
mod http_challenge;
pub mod jws;

pub(crate) mod orders;
pub use client::directory_for_provider;
pub use jws::AcmeKey;
