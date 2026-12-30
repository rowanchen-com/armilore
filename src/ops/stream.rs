//! Bounded file streams for uploads and HTTP attachments.
use hyper::body::Bytes;

pub(crate) enum FileRead {
    /// Signed uploads and versioned downloads must stop on any modification.
    Snapshot(std::fs::Metadata),
    /// Read a fixed prefix from an open descriptor while new records arrive.
    AppendOnly,
}

pub(crate) fn file_chunks(
    file: tokio::fs::File,
    length: u64,
    expected: FileRead,
) -> impl futures_util::Stream<Item = std::io::Result<Bytes>> {
    use tokio::io::AsyncReadExt;
    futures_util::stream::try_unfold(
        (file.take(length), expected, 0u64),
        |(mut file, expected, mut checked)| async move {
            if file.limit() == 0 {
                return Ok::<_, std::io::Error>(None);
            }
            // read_buf initializes only the bytes actually returned. Take still
            // limits the last read to the requested range.
            let mut buffer = Vec::<u8>::with_capacity(file.limit().min(128 * 1024) as usize);
            let count = file.read_buf(&mut buffer).await?;
            if count == 0 {
                return Err(std::io::ErrorKind::UnexpectedEof.into());
            }
            checked += count as u64;
            if (file.limit() == 0 || checked >= 8 * 1024 * 1024)
                && let FileRead::Snapshot(meta) = &expected
            {
                let current = file.get_ref().metadata().await?;
                if !crate::ops::metadata_unchanged(meta, &current).map_err(std::io::Error::other)? {
                    return Err(std::io::Error::other("file changed during transfer"));
                }
                checked = 0;
            }
            Ok(Some((Bytes::from(buffer), (file, expected, checked))))
        },
    )
}
