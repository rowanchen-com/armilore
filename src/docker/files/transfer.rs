//! The only data crossing the panel/agent boundary is a bounded base64 chunk.
//! Do not unpack archives on the host, follow symlinks, or pass content via argv.
use super::{ACCESS, CHANGED, Request, TRANSFER, exec};
use anyhow::{Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};

pub(super) const CHUNK: usize = 1024 * 1024;

const READ: &str = r#"
check_revision "$1" "$2"
[ -f "$1" ] && [ ! -L "$1" ] || exit 23
dd if="$1" bs=1048576 skip="$3" count=1 2>/dev/null || exit 27
check_revision "$1" "$2"
"#;

// Prepare the replacement beside the input and re-check both identity and
// digest immediately before rename. Never silently detach an existing hardlink.
const SAVE: &str = r#"
check_revision "$1" "$2"
cd -P "$(dirname "$1")"
name=./${1##*/}
[ -f "$name" ] && [ ! -L "$name" ] && [ -w "$name" ] || exit 23
[ "$(stat -c %h "$name")" = 1 ] || exit 25
command -v sha256sum >/dev/null || exit 127
umask 077
tmp=$(mktemp ./.armilore-edit-XXXXXXXX) || exit 27
trap 'rm -f "$tmp"' EXIT
cat > "$tmp" || exit 26
[ "$(stat -c %s "$tmp")" = "$4" ] || exit 26
owner=$(stat -c '%u:%g' "$name")
if [ "$(stat -c '%u:%g' "$tmp")" != "$owner" ]; then chown "$owner" "$tmp" || exit 27; fi
mode=$(stat -c %a "$name")
[ "$mode" -lt 1000 ] || exit 25
chmod "$mode" "$tmp" || exit 27
check_revision "$1" "$2"
hash=$(sha256sum < "$name") || exit 27
[ "${hash%% *}" = "$3" ] || exit 22
check_revision "$1" "$2"
mv -fT "$tmp" "$name" || exit 27
trap - EXIT
"#;

// A random transfer ID never becomes a path supplied by the client. The
// partial file is private until the final no-clobber link and can be cancelled.
const UPLOAD: &str = r#"
parent=$(dirname "$1")
check_dir "$parent"
cd -P "$parent"
name=./${1##*/}
part=./$2
[ ! -e "$name" ] && [ ! -L "$name" ] || exit 24
umask 077
if [ "$3" = 0 ]; then
    (set -C; : > "$part") || exit 24
fi
[ -f "$part" ] && [ ! -L "$part" ] && [ "$(stat -c %h "$part")" = 1 ] || exit 23
[ "$(stat -c %s "$part")" = "$3" ] || exit 22
cat >> "$part" || exit 26
[ "$(stat -c %s "$part")" = "$4" ] || exit 26
if [ "$4" = "$5" ]; then
    ln -T "$part" "$name" || exit 27
    rm -f "$part"
fi
"#;

const CANCEL: &str = r#"
parent=$(dirname "$1")
check_dir "$parent"
cd -P "$parent"
part=./$2
[ ! -e "$part" ] || { [ ! -L "$part" ] && [ -f "$part" ] && rm -f "$part"; }
"#;

impl Request {
    fn original_size(&self) -> Result<u64> {
        self.revision
            .split(':')
            .nth(3)
            .and_then(|v| v.parse().ok())
            .ok_or_else(|| anyhow::anyhow!(CHANGED))
    }

    pub(super) async fn read_chunk(&self) -> Result<Value> {
        let size = self.original_size()?;
        ensure!(
            self.offset.is_multiple_of(CHUNK as u64) && (self.offset == 0 || self.offset < size),
            ACCESS
        );
        let block = (self.offset / CHUNK as u64).to_string();
        let bytes = exec(
            &self.target,
            READ,
            &[&self.path, &self.revision, &block],
            &[],
            CHUNK,
        )
        .await?;
        ensure!(
            bytes.len() as u64 == (size - self.offset).min(CHUNK as u64),
            CHANGED
        );
        Ok(
            json!({"data":STANDARD.encode(&bytes),"size":size,"digest":crate::auth::sha256_hex(&bytes)}),
        )
    }

    fn bytes(&self) -> Result<Vec<u8>> {
        ensure!(self.data.len() <= CHUNK.div_ceil(3) * 4, TRANSFER);
        let bytes = STANDARD.decode(&self.data)?;
        ensure!(bytes.len() <= CHUNK, TRANSFER);
        Ok(bytes)
    }

    pub(super) async fn save_text(&self) -> Result<()> {
        ensure!(
            super::super::hex_id(&self.digest) && self.original_size()? <= CHUNK as u64,
            CHANGED
        );
        let data = self.bytes()?;
        ensure!(
            !data.contains(&0) && std::str::from_utf8(&data).is_ok(),
            ACCESS
        );
        exec(
            &self.target,
            SAVE,
            &[
                &self.path,
                &self.revision,
                &self.digest,
                &data.len().to_string(),
            ],
            &data,
            0,
        )
        .await?;
        Ok(())
    }

    fn staging(&self) -> Result<String> {
        ensure!(
            self.token.len() == 32 && self.token.bytes().all(|n| n.is_ascii_hexdigit()),
            TRANSFER
        );
        let key =
            crate::auth::sha256_hex(format!("{}\n{}\n{}", self.target, self.path, self.token));
        Ok(format!(".armilore-upload-{key}"))
    }

    pub(super) async fn upload_chunk(&self) -> Result<Value> {
        let staging = self.staging()?;
        let data = self.bytes()?;
        ensure!(
            self.offset.is_multiple_of(CHUNK as u64)
                && self.offset <= self.total
                && (self.offset == 0 || self.offset < self.total)
                && (self.total - self.offset).min(CHUNK as u64) == data.len() as u64,
            TRANSFER
        );
        let next = self.offset + data.len() as u64;
        exec(
            &self.target,
            UPLOAD,
            &[
                &self.path,
                &staging,
                &self.offset.to_string(),
                &next.to_string(),
                &self.total.to_string(),
            ],
            &data,
            0,
        )
        .await?;
        Ok(json!({"received":next}))
    }

    pub(super) async fn cancel_upload(&self) -> Result<()> {
        exec(
            &self.target,
            CANCEL,
            &[&self.path, &self.staging()?],
            &[],
            0,
        )
        .await?;
        Ok(())
    }
}
