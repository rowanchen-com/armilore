// A blank field is optional. Never guess which entry of a checksum list to use.
export function expectedSha256(input: string) {
  const value = input.trim();
  if (!value) return '';
  if (/[\r\n]/.test(value)) return null;
  // Accept a raw digest, sha256sum or OpenSSL output.
  const line = value.match(
    /^(?:SHA(?:2-|-)?256\s*(?:\(.+\)\s*=\s*|:\s*))?([a-f\d]{64})(?:[ \t]+\*?.+)?$/i,
  );
  return line?.[1].toLowerCase() ?? null;
}
