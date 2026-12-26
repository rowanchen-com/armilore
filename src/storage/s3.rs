//! Pure-Rust AWS Signature Version 4 (`AWS4-HMAC-SHA256`) S3-compatible object storage
//! adapter supporting AWS S3, MinIO, Cloudflare R2, Aliyun OSS (S3 endpoint), and Tencent COS.

use crate::net_http::{self, HttpRequest};
use anyhow::{Context, Result, ensure};
use hmac::{Hmac, KeyInit, Mac};
use jiff::Timestamp;
use sha2::{Digest, Sha256};

type HmacSha256 = Hmac<Sha256>;

pub struct S3Config<'a> {
    pub endpoint: &'a str,
    pub bucket: &'a str,
    pub region: &'a str,
    pub access_key: &'a str,
    pub secret_key: &'a str,
    pub virtual_host: bool,
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> Result<Vec<u8>> {
    let mut mac = HmacSha256::new_from_slice(key)?;
    mac.update(data);
    Ok(mac.finalize().into_bytes().to_vec())
}

fn uri_encode_path(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for b in path.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~' | b'/') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

/// Computes the AWS Signature V4 Authorization header value.
#[allow(clippy::too_many_arguments)]
pub fn sign_v4(
    method: &str,
    host: &str,
    canonical_uri: &str,
    canonical_query: &str,
    payload_sha256: &str,
    region: &str,
    access_key: &str,
    secret_key: &str,
    amz_date: &str,
    date_stamp: &str,
) -> Result<String> {
    let canonical_headers =
        format!("host:{host}\nx-amz-content-sha256:{payload_sha256}\nx-amz-date:{amz_date}\n");
    let signed_headers = "host;x-amz-content-sha256;x-amz-date";
    let canonical_request = format!(
        "{method}\n{canonical_uri}\n{canonical_query}\n{canonical_headers}\n{signed_headers}\n{payload_sha256}"
    );
    let canonical_hash = hex::encode(Sha256::digest(canonical_request.as_bytes()));
    let scope = format!("{date_stamp}/{region}/s3/aws4_request");
    let string_to_sign = format!("AWS4-HMAC-SHA256\n{amz_date}\n{scope}\n{canonical_hash}");

    let k_date = hmac_sha256(
        format!("AWS4{secret_key}").as_bytes(),
        date_stamp.as_bytes(),
    )?;
    let k_region = hmac_sha256(&k_date, region.as_bytes())?;
    let k_service = hmac_sha256(&k_region, b"s3")?;
    let k_signing = hmac_sha256(&k_service, b"aws4_request")?;
    let sig = hex::encode(hmac_sha256(&k_signing, string_to_sign.as_bytes())?);

    Ok(format!(
        "AWS4-HMAC-SHA256 Credential={access_key}/{scope}, SignedHeaders={signed_headers}, Signature={sig}"
    ))
}

pub fn build_url_and_host(
    endpoint: &str,
    bucket: &str,
    key: &str,
    virtual_host: bool,
) -> Result<(String, String, String)> {
    let ep = endpoint.trim().trim_end_matches('/');
    ensure!(
        ep.starts_with("https://") || ep.starts_with("http://"),
        "S3 endpoint must start with http:// or https://"
    );
    let without_scheme = ep
        .strip_prefix("https://")
        .or_else(|| ep.strip_prefix("http://"))
        .context("invalid S3 endpoint")?;
    let base_host = without_scheme
        .split('/')
        .next()
        .context("S3 endpoint missing host")?;
    let bucket_clean = bucket.trim().trim_matches('/');
    ensure!(
        base_host == without_scheme
            && !base_host.is_empty()
            && !base_host.contains(['@', '#', '?'])
            && ep.parse::<hyper::Uri>()?.host().is_some(),
        "expected an S3 endpoint without a path"
    );
    ensure!(
        !bucket_clean.is_empty()
            && bucket_clean == bucket.trim()
            && !bucket_clean.contains("..")
            && bucket_clean
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)),
        "invalid S3 bucket"
    );
    let key_clean = key.trim_start_matches('/');
    let scheme = if ep.starts_with("https://") {
        "https"
    } else {
        "http"
    };
    let (host, path) = if virtual_host {
        let vh = if base_host.starts_with(&format!("{bucket_clean}.")) {
            base_host.to_string()
        } else {
            format!("{bucket_clean}.{base_host}")
        };
        let p = if key_clean.is_empty() {
            "/".to_string()
        } else {
            format!("/{}", uri_encode_path(key_clean))
        };
        (vh, p)
    } else {
        let p = if key_clean.is_empty() {
            format!("/{bucket_clean}")
        } else {
            format!("/{bucket_clean}/{}", uri_encode_path(key_clean))
        };
        (base_host.to_string(), p)
    };
    let url = format!("{scheme}://{host}{path}");
    Ok((url, host, path))
}

pub async fn put_object(
    cfg: &S3Config<'_>,
    key: &str,
    file: &std::path::Path,
    payload_hash: &str,
) -> Result<()> {
    let (url, host, path) = build_url_and_host(cfg.endpoint, cfg.bucket, key, cfg.virtual_host)?;
    let region = if cfg.region.trim().is_empty() {
        "us-east-1"
    } else {
        cfg.region.trim()
    };
    let now = Timestamp::now();
    let amz_date = now.strftime("%Y%m%dT%H%M%SZ").to_string();
    let date_stamp = now.strftime("%Y%m%d").to_string();
    ensure!(
        payload_hash.len() == 64 && payload_hash.bytes().all(|c| c.is_ascii_hexdigit()),
        "invalid backup digest"
    );
    let auth = sign_v4(
        "PUT",
        &host,
        &path,
        "",
        payload_hash,
        region,
        cfg.access_key.trim(),
        cfg.secret_key.trim(),
        &amz_date,
        &date_stamp,
    )?;
    let mut req = HttpRequest::new("PUT", url)
        .header("x-amz-content-sha256", payload_hash)
        .header("x-amz-date", amz_date)
        .header("Authorization", auth);
    req.timeout_secs = 120;
    let resp = net_http::send_file(&req, file).await?;
    ensure!(
        resp.status < 300,
        "S3 PUT failed (HTTP {}): {}",
        resp.status,
        resp.text()
    );
    Ok(())
}

fn object_request(cfg: &S3Config<'_>, method: &str, key: &str) -> Result<HttpRequest> {
    let (url, host, path) = build_url_and_host(cfg.endpoint, cfg.bucket, key, cfg.virtual_host)?;
    let region = if cfg.region.trim().is_empty() {
        "us-east-1"
    } else {
        cfg.region.trim()
    };
    let now = Timestamp::now();
    let amz_date = now.strftime("%Y%m%dT%H%M%SZ").to_string();
    let date_stamp = now.strftime("%Y%m%d").to_string();
    let empty_hash = hex::encode(Sha256::digest(b""));
    let auth = sign_v4(
        method,
        &host,
        &path,
        "",
        &empty_hash,
        region,
        cfg.access_key.trim(),
        cfg.secret_key.trim(),
        &amz_date,
        &date_stamp,
    )?;
    let req = HttpRequest::new(method, url)
        .header("x-amz-content-sha256", empty_hash)
        .header("x-amz-date", amz_date)
        .header("Authorization", auth);
    Ok(req)
}

pub async fn download(
    cfg: &S3Config<'_>,
    key: &str,
    dest: &std::path::Path,
    size: u64,
) -> Result<()> {
    let mut request = object_request(cfg, "GET", key)?;
    request.timeout_secs = 90;
    net_http::download_file(&request, dest, size).await
}

pub async fn delete_object(cfg: &S3Config<'_>, key: &str) -> Result<()> {
    let req = object_request(cfg, "DELETE", key)?;
    let resp = net_http::send(&req).await?;
    ensure!(
        resp.status < 300 || resp.status == 404,
        "S3 DELETE failed (HTTP {}): {}",
        resp.status,
        resp.text()
    );
    Ok(())
}

pub async fn test_connection(cfg: &S3Config<'_>) -> Result<()> {
    let (base_url, host, path) =
        build_url_and_host(cfg.endpoint, cfg.bucket, "", cfg.virtual_host)?;
    let query = "list-type=2&max-keys=1";
    let url = format!("{base_url}?{query}");
    let region = if cfg.region.trim().is_empty() {
        "us-east-1"
    } else {
        cfg.region.trim()
    };
    let now = Timestamp::now();
    let amz_date = now.strftime("%Y%m%dT%H%M%SZ").to_string();
    let date_stamp = now.strftime("%Y%m%d").to_string();
    let empty_hash = hex::encode(Sha256::digest(b""));
    let auth = sign_v4(
        "GET",
        &host,
        &path,
        query,
        &empty_hash,
        region,
        cfg.access_key.trim(),
        cfg.secret_key.trim(),
        &amz_date,
        &date_stamp,
    )?;
    let req = HttpRequest::new("GET", url)
        .header("x-amz-content-sha256", empty_hash)
        .header("x-amz-date", amz_date)
        .header("Authorization", auth);
    let resp = net_http::send(&req).await?;
    ensure!(
        resp.status < 300,
        "S3 bucket check failed (HTTP {}): {}",
        resp.status,
        resp.text()
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_deterministic_aws_sigv4_header() {
        let payload_hash = hex::encode(Sha256::digest(b"hello"));
        let auth = sign_v4(
            "PUT",
            "s3.us-east-1.amazonaws.com",
            "/armilore-backups/test.tar.gz",
            "",
            &payload_hash,
            "us-east-1",
            "AKIAIOSFODNN7EXAMPLE",
            "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
            "20261226T000000Z",
            "20261226",
        )
        .unwrap();
        assert!(auth.starts_with(
            "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20261226/us-east-1/s3/aws4_request"
        ));
        assert!(auth.contains("SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature="));
        assert_eq!(auth.split("Signature=").nth(1).unwrap().len(), 64);

        let (v_url, v_host, v_path) = build_url_and_host(
            "https://oss-cn-hangzhou.aliyuncs.com",
            "prod-backups",
            "armilore/db.sql.gz",
            true,
        )
        .unwrap();
        assert_eq!(
            v_url,
            "https://prod-backups.oss-cn-hangzhou.aliyuncs.com/armilore/db.sql.gz"
        );
        assert_eq!(v_host, "prod-backups.oss-cn-hangzhou.aliyuncs.com");
        assert_eq!(v_path, "/armilore/db.sql.gz");

        let (p_url, p_host, p_path) = build_url_and_host(
            "http://127.0.0.1:9000",
            "prod-backups",
            "armilore/db.sql.gz",
            false,
        )
        .unwrap();
        assert_eq!(
            p_url,
            "http://127.0.0.1:9000/prod-backups/armilore/db.sql.gz"
        );
        assert_eq!(p_host, "127.0.0.1:9000");
        assert_eq!(p_path, "/prod-backups/armilore/db.sql.gz");
    }
}
