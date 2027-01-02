//! Only lossless conversions. Revisions and recovery payloads refer to on-disk bytes.
use super::editor::EDIT_LIMIT;
use anyhow::{Context, Result, bail, ensure};
use encoding_rs::{GB18030, GBK};

pub(super) fn decode(bytes: &[u8], encoding: &str) -> Result<(String, &'static str)> {
    let source = match encoding {
        "auto" if std::str::from_utf8(bytes).is_ok() => "UTF-8",
        "auto"
            if GB18030
                .decode_without_bom_handling_and_without_replacement(bytes)
                .is_some() =>
        {
            "GB18030"
        }
        "auto" => "ISO-8859-1",
        other => other,
    };
    let (text, name) = match source {
        "" | "UTF-8" => (
            std::str::from_utf8(bytes)
                .context("invalid text file")?
                .to_owned(),
            "UTF-8",
        ),
        "ISO-8859-1" => (
            bytes.iter().copied().map(char::from).collect(),
            "ISO-8859-1",
        ),
        "GBK" | "GB18030" => {
            let gbk = source == "GBK";
            let codec = if gbk { GBK } else { GB18030 };
            let decoded = codec
                .decode_without_bom_handling_and_without_replacement(bytes)
                .context("invalid text file")?;
            ensure!(
                encode(&decoded, source)? == bytes,
                "ambiguous text encoding"
            );
            (decoded.into_owned(), if gbk { "GBK" } else { "GB18030" })
        }
        _ => bail!("unsupported text encoding"),
    };
    ensure!(text.len() <= EDIT_LIMIT, "text editing limit exceeded");
    ensure!(!text.contains('\0'), "invalid text file");
    Ok((text, name))
}

pub(crate) fn encode(text: &str, encoding: &str) -> Result<Vec<u8>> {
    ensure!(
        text.len() <= EDIT_LIMIT && !text.contains('\0'),
        "invalid text file"
    );
    let bytes = match encoding {
        "" | "UTF-8" => text.as_bytes().to_vec(),
        "ISO-8859-1" => text
            .chars()
            .map(|c| u8::try_from(u32::from(c)))
            .collect::<Result<Vec<_>, _>>()
            .context("unrepresentable character")?,
        "GBK" | "GB18030" => {
            let codec = if encoding == "GBK" { GBK } else { GB18030 };
            let (encoded, _, errors) = codec.encode(text);
            ensure!(
                !errors
                    && codec
                        .decode_without_bom_handling_and_without_replacement(&encoded)
                        .as_deref()
                        == Some(text),
                "unrepresentable character"
            );
            encoded.into_owned()
        }
        _ => bail!("unsupported text encoding"),
    };
    ensure!(bytes.len() <= EDIT_LIMIT, "text editing limit exceeded");
    Ok(bytes)
}
