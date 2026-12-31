export function validUpstream(value: string) {
  if (
    !/^https?:\/\/[^/]/.test(value) ||
    /[\s;"'{}\\#$\x60]/.test(value) ||
    new TextEncoder().encode(value).length > 2048
  )
    return false;
  try {
    const url = new URL(value);
    const authority = value.split('/')[2].split('?')[0];
    return (
      !url.username &&
      !url.password &&
      !url.hash &&
      url.port !== '0' &&
      !authority.includes('@') &&
      !authority.endsWith(':')
    );
  } catch {
    return false;
  }
}

export function validSiteFolder(value: string) {
  return /^[a-z0-9_][a-z0-9_.-]{0,254}$/i.test(value);
}

function validPart(value: string) {
  return /^[a-z0-9_-][a-z0-9_.-]{0,127}$/i.test(value);
}

export function validRunDir(value: string) {
  return !value || (value.length <= 512 && value.split('/').every(validPart));
}

export function validIndexes(value: string) {
  return (
    !value || (new TextEncoder().encode(value).length <= 512 && value.split(/\s+/).every(validPart))
  );
}
