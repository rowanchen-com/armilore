//! RFC 8555 ACME cryptography: ECDSA P-256 account key generation (PKCS#8 PEM),
//! RFC 7638 JWK thumbprint, flattened JSON Web Signatures (JWS), and External Account
//! Binding (EAB HMAC-SHA256) for ZeroSSL / commercial ACME CAs.

use anyhow::{Context, Result, ensure};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use hmac::{Hmac, KeyInit, Mac};
use ring::rand::SystemRandom;
use ring::signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

type HmacSha256 = Hmac<Sha256>;

pub struct AcmeKey {
    keypair: EcdsaKeyPair,
    pub pem: String,
}

impl AcmeKey {
    /// Generates a fresh ECDSA P-256 account key and serializes it as PKCS#8 PEM.
    pub fn generate() -> Result<Self> {
        let rng = SystemRandom::new();
        let doc = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng)
            .map_err(|_| anyhow::anyhow!("failed to generate ECDSA P-256 ACME key"))?;
        let der = doc.as_ref();
        let b64 = base64::engine::general_purpose::STANDARD.encode(der);
        let mut pem = String::from("-----BEGIN PRIVATE KEY-----\n");
        for chunk in b64.as_bytes().chunks(64) {
            pem.push_str(std::str::from_utf8(chunk).unwrap_or(""));
            pem.push('\n');
        }
        pem.push_str("-----END PRIVATE KEY-----\n");
        let keypair = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, der, &rng)
            .map_err(|_| anyhow::anyhow!("failed to parse generated PKCS#8 key"))?;
        Ok(Self { keypair, pem })
    }

    pub fn from_pem(pem: &str) -> Result<Self> {
        let body: String = pem
            .lines()
            .filter(|l| !l.starts_with("-----") && !l.trim().is_empty())
            .collect();
        let der = base64::engine::general_purpose::STANDARD
            .decode(body.as_bytes())
            .context("invalid ACME key base64")?;
        let rng = SystemRandom::new();
        let keypair = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &der, &rng)
            .map_err(|_| anyhow::anyhow!("invalid ECDSA P-256 PKCS#8 key"))?;
        Ok(Self {
            keypair,
            pem: pem.to_string(),
        })
    }

    /// Returns the uncompressed EC public key coordinates `(x, y)` in base64url.
    pub fn jwk(&self) -> Result<Value> {
        let pub_bytes = self.keypair.public_key().as_ref();
        // SEC1 uncompressed point: 0x04 || 32-byte X || 32-byte Y
        ensure!(
            pub_bytes.len() == 65 && pub_bytes[0] == 0x04,
            "unexpected ECDSA P-256 public key encoding"
        );
        let x = URL_SAFE_NO_PAD.encode(&pub_bytes[1..33]);
        let y = URL_SAFE_NO_PAD.encode(&pub_bytes[33..65]);
        Ok(json!({
            "crv": "P-256",
            "kty": "EC",
            "x": x,
            "y": y
        }))
    }

    /// RFC 7638 canonical JWK SHA-256 thumbprint (base64url).
    pub fn thumbprint(&self) -> Result<String> {
        let jwk = self.jwk()?;
        // Keys MUST be in lexicographical order with no whitespace: crv, kty, x, y.
        let canonical = format!(
            r#"{{"crv":"{}","kty":"{}","x":"{}","y":"{}"}}"#,
            jwk["crv"].as_str().unwrap_or(""),
            jwk["kty"].as_str().unwrap_or(""),
            jwk["x"].as_str().unwrap_or(""),
            jwk["y"].as_str().unwrap_or(""),
        );
        let digest = Sha256::digest(canonical.as_bytes());
        Ok(URL_SAFE_NO_PAD.encode(digest))
    }

    /// RFC 8555 keyAuthorization (`token.thumbprint`) for HTTP-01, and its SHA-256 digest
    /// (`base64url(sha256(keyAuthorization))`) for DNS-01 TXT records.
    pub fn key_authorization(&self, token: &str) -> Result<String> {
        Ok(format!("{token}.{}", self.thumbprint()?))
    }

    pub fn dns01_txt_value(&self, token: &str) -> Result<String> {
        let ka = self.key_authorization(token)?;
        Ok(URL_SAFE_NO_PAD.encode(Sha256::digest(ka.as_bytes())))
    }

    /// Signs a flattened JWS body for an ACME POST request (`payload: None` for POST-as-GET).
    pub fn sign_jws(
        &self,
        url: &str,
        nonce: &str,
        kid: Option<&str>,
        payload: Option<&Value>,
    ) -> Result<Vec<u8>> {
        let protected = match kid {
            Some(k) => json!({
                "alg": "ES256",
                "kid": k,
                "nonce": nonce,
                "url": url
            }),
            None => json!({
                "alg": "ES256",
                "jwk": self.jwk()?,
                "nonce": nonce,
                "url": url
            }),
        };
        let protected_b64 = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&protected)?);
        let payload_b64 = match payload {
            Some(v) => URL_SAFE_NO_PAD.encode(serde_json::to_vec(v)?),
            None => String::new(),
        };
        let signing_input = format!("{protected_b64}.{payload_b64}");
        let rng = SystemRandom::new();
        let sig = self
            .keypair
            .sign(&rng, signing_input.as_bytes())
            .map_err(|_| anyhow::anyhow!("ES256 signing failed"))?;
        let body = json!({
            "protected": protected_b64,
            "payload": payload_b64,
            "signature": URL_SAFE_NO_PAD.encode(sig.as_ref())
        });
        Ok(serde_json::to_vec(&body)?)
    }

    /// Builds an RFC 8555 Section 7.3.4 External Account Binding JWS (for ZeroSSL / Google Trust).
    pub fn build_eab(
        &self,
        new_account_url: &str,
        eab_kid: &str,
        eab_hmac_b64: &str,
    ) -> Result<Value> {
        let hmac_key = URL_SAFE_NO_PAD
            .decode(eab_hmac_b64.trim().trim_end_matches('='))
            .context("invalid base64url EAB HMAC key")?;
        let protected = json!({
            "alg": "HS256",
            "kid": eab_kid.trim(),
            "url": new_account_url
        });
        let protected_b64 = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&protected)?);
        let payload_b64 = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&self.jwk()?)?);
        let signing_input = format!("{protected_b64}.{payload_b64}");
        let mut mac = HmacSha256::new_from_slice(&hmac_key)
            .map_err(|_| anyhow::anyhow!("invalid HMAC key length"))?;
        mac.update(signing_input.as_bytes());
        let sig = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
        Ok(json!({
            "protected": protected_b64,
            "payload": payload_b64,
            "signature": sig
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_reloads_and_signs_rfc8555_jws_and_eab() {
        let key = AcmeKey::generate().unwrap();
        let reloaded = AcmeKey::from_pem(&key.pem).unwrap();
        assert_eq!(key.thumbprint().unwrap(), reloaded.thumbprint().unwrap());

        let txt = key.dns01_txt_value("token123").unwrap();
        assert_eq!(txt.len(), 43); // 32-byte SHA-256 base64url no-pad

        let jws_bytes = key
            .sign_jws(
                "https://acme-v02.api.letsencrypt.org/acme/new-acct",
                "nonce-abc",
                None,
                Some(&json!({"termsOfServiceAgreed": true})),
            )
            .unwrap();
        let jws: Value = serde_json::from_slice(&jws_bytes).unwrap();
        assert!(jws["protected"].as_str().is_some_and(|s| !s.is_empty()));
        assert!(jws["signature"].as_str().is_some_and(|s| s.len() == 86)); // 64-byte P-256 sig

        let eab = key
            .build_eab(
                "https://acme.zerossl.com/v2/DV90/newAccount",
                "kid-123",
                "c2VjcmV0LWhtYWMta2V5LWZvci10ZXN0",
            )
            .unwrap();
        assert!(eab["signature"].as_str().is_some_and(|s| s.len() == 43));
    }
}
