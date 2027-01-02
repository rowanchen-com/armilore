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

// Canonicalize bare IP literals without accepting URL shorthand such as 127.1.
export function canonicalIp(value: string): string | undefined {
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(value)) {
    if (value.split('.').every((part) => String(+part) === part && +part <= 255)) return value;
    return;
  }
  if (!value.includes(':') || !/^[a-fA-F0-9:.]+$/.test(value)) return;
  const url = 'http://[' + value + ']/';
  if (URL.canParse(url)) return new URL(url).hostname.slice(1, -1);
}

export function validSystemIp(value: string) {
  if (!value) return true;
  const ip = canonicalIp(value);
  return (
    !!ip &&
    !['0.0.0.0', '::', '::1', '::ffff:0:0'].includes(ip) &&
    !ip.startsWith('127.') &&
    !/^::ffff:7f[\da-f]{2}:/.test(ip)
  );
}

// A panel listener is an IP socket, not a URL or a DNS name.
export function validListener(value: string): boolean {
  const match = /^(\[[a-f0-9:.]+\]|(?:\d{1,3}\.){3}\d{1,3}):(\d{1,5})$/i.exec(value);
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 65535) return false;
  const host = match[1];
  return !!canonicalIp(host.startsWith('[') ? host.slice(1, -1) : host);
}
