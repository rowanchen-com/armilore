//! Percent-encode UTF-8 bytes, preserving only RFC 3986 unreserved bytes.
use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, utf8_percent_encode};

const COMPONENT: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'~');
const PATH: &AsciiSet = &COMPONENT.remove(b'/');

pub(crate) fn component(value: &str) -> String {
    utf8_percent_encode(value, COMPONENT).to_string()
}

/// A complete object key retains its path separators.
pub(crate) fn path(value: &str) -> String {
    utf8_percent_encode(value, PATH).to_string()
}
