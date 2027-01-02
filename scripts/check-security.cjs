// Static regression tripwires for file, export and archive boundaries.
// These checks supplement source review. They do not execute the panel or any SQL.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "../src");
function source(file) {
  return fs
    .readFileSync(path.join(root, file), "utf8")
    .replaceAll("\r\n", "\n")
    .split(/\n#\[cfg\(test\)\]\nmod /)[0];
}

let sqlite = 0;
let reads = 0;
let exportsChecked = 0;
for (const file of fs.readdirSync(root, { recursive: true }).filter((f) => f.endsWith(".rs"))) {
  const code = source(file);
  assert.doesNotMatch(code, /\b(?:fs::read(?:_to_string)?|File::open|Connection::open)\s*\(/, file);
  for (const match of code.matchAll(/\bConnection::open_with_flags\s*\(/g)) {
    const call = code.slice(match.index).split(";")[0];
    assert.match(call, /\bSQLITE_OPEN_NOFOLLOW\b/, file);
    sqlite++;
  }
  for (const match of code.matchAll(/\.read\(true\)/g)) {
    const options = code.slice(Math.max(0, match.index - 135), match.index + 200);
    assert.match(options, /\bO_NOFOLLOW\b|\.create_new\(true\)/, file);
    reads++;
  }
  // Inspect the body of each attachment handler, not just imports in the same file.
  for (const block of code.split(/^(?:pub(?:\(.+?\))? )?async fn /m).slice(1)) {
    const handler = block.split("\n}")[0];
    if (!handler.includes("header::CONTENT_DISPOSITION")) continue;
    assert(/Admin(?:User|Session)\(/.test(handler), file);
    assert.match(handler, /log_operation\(/, file);
    assert.match(handler, /no-store/, file);
    exportsChecked++;
  }
}
function requireGuards(file, ...guards) {
  const code = source(file);
  for (const pattern of guards) assert.match(code, pattern, file);
}
requireGuards("ops/reader.rs", /O_NOFOLLOW/, /O_DIRECTORY/, /is_file\(\)/, /take\(LIMIT \+ 1\)/);
requireGuards("http/middleware.rs", /CACHE_CONTROL/, /private, no-store/);
requireGuards("http/download.rs", /Audit \{/, /no-store/, /reader::open/);
requireGuards(
  "http/handlers/apps.rs",
  /import_store\).layer\(axum::extract::DefaultBodyLimit::max/,
);
requireGuards(
  "catalog/sync/checkout.rs",
  /visit_gzip\(/,
  /count <=/,
  /size <=/,
  /create_new\(true\)/,
);
requireGuards("backups/app_import.rs", /1\.\.=MAX_UPLOAD/);
requireGuards("backups/app_import/reader.rs", /MAX_ENTRIES/, /MAX_BYTES\.min/, /MAX_NAMES/);
requireGuards(
  "backups/database/import/packed.rs",
  /take\(limit\.saturating_add\(1\)\)/,
  /n <= limit/,
);
requireGuards("files/archive/extract.rs", /payload_limit\(\)/, /count <= MAX_ARCHIVE_ENTRIES/);
requireGuards(
  "tls/publish.rs",
  /args\.as_slice\(\)/,
  /invalid reload command/,
  /is_ascii_alphanumeric/,
);
assert(sqlite > 0 && reads > 0 && exportsChecked >= 4);
console.log("Static guards", { sqlite, reads, exportsChecked });
