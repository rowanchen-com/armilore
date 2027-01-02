import type { FileEntry } from './types';

export function fileKind(entry: FileEntry) {
  if (entry.is_dir) return 'directory';
  if (/\.(?:tar(?:\.(?:gz|xz|bz2|zst))?|tgz|zip|gz|7z)$/i.test(entry.name)) return 'archive';
  if (/\.(?:png|jpe?g|webp|gif|ico|avif|bmp)$/i.test(entry.name)) return 'image';
  if (
    /\.(?:rar|bz2|xz|zst|bin|pdf|woff2?|ttf|otf|sqlite3?|db|deb|rpm|exe|dll|so|o|jar|class|pyc|wasm|mp[34]|mov|webm|wav|flac|avi|m4v|ogv|ogg|oga|m4a|aac|opus|docx?|pptx?|xlsx?)$/i.test(
      entry.name,
    )
  )
    return 'binary';
  return 'text';
}

export function isLog(name: string) {
  return /(?:\.log(?:[.-]\d[\d.-]*)?|^(?:syslog|messages|auth\.log|secure|kern\.log|dmesg)(?:\.\d+)?)$/i.test(
    name,
  );
}

// Open large text in the paged reader first. The server tells the reader
// whether it can load the whole file for editing.
export function preferReader(entry: FileEntry) {
  return isLog(entry.name) || entry.size > 2 * 1024 * 1024;
}
