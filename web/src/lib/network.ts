export function validDomain(name: string) {
  return (
    name.length > 0 &&
    name.length <= 253 &&
    name
      .split('.')
      .every(
        (part) => /^[a-z0-9-]{1,63}$/.test(part) && !part.startsWith('-') && !part.endsWith('-'),
      )
  );
}

// A panel listener is an IP socket, not a URL or a DNS name.
export function validListener(value: string): boolean {
  const match = /^(\[[a-f0-9:.]+\]|(?:\d{1,3}\.){3}\d{1,3}):(\d{1,5})$/i.exec(value);
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 65535) return false;
  const host = match[1];
  if (host.startsWith('[')) return URL.canParse('http://' + host);
  return host.split('.').every((octet) => String(Number(octet)) === octet && Number(octet) <= 255);
}
