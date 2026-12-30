// Linux limits one filename component to 255 bytes on common filesystems.
// Shorten only the stem, without splitting a UTF-8 code point.
const encoder = new TextEncoder();

export function validFileName(name: string) {
  return (
    !!name.trim() &&
    name !== '.' &&
    name !== '..' &&
    !/[\\/:\p{Cc}]/u.test(name) &&
    encoder.encode(name).length <= 255
  );
}

export function validUploadName(name: string) {
  return name === name.trim() && validFileName(name);
}

function fit(stem: string, bytes: number) {
  if (encoder.encode(stem).length <= bytes) return stem;
  const target = new Uint8Array(bytes);
  return stem.slice(0, encoder.encodeInto(stem, target).read);
}

// Reserve the chosen name immediately so a batch cannot collide with itself.
export function copyNameSequence(name: string, reserved: Set<string>, directory = false) {
  const compound = name.match(/\.tar\.(?:gz|bz2|xz|zst)$/i);
  const dot = directory ? -1 : (compound?.index ?? name.lastIndexOf('.'));
  const suffix = dot > 0 ? name.slice(dot) : '';
  const budget = 255 - encoder.encode(suffix).length;
  const base = suffix ? name.slice(0, dot) : name;
  let index = 1;
  return () => {
    let candidate: string;
    do {
      const marker = ' (' + index++ + ')';
      const stem = budget > marker.length ? fit(base, budget - marker.length) : '';
      candidate = stem ? stem + marker + suffix : fit(name, 255 - marker.length) + marker;
    } while (reserved.has(candidate));
    reserved.add(candidate);
    return candidate;
  };
}

export function reserveCopyName(name: string, reserved: Set<string>) {
  return copyNameSequence(name, reserved)();
}
