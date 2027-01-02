export const registryPath = '/containers/registries';

export interface Registry {
  id: number;
  name: string;
  download_url: string;
  protocol: 'https' | 'http';
  auth_enabled: boolean;
  username: string;
  status: 'unknown' | 'online' | 'failed';
  last_checked_at: number | null;
  created_at: number;
  updated_at: number;
}

export type RegistryList = { registries: Registry[] };

// Docker treats an initial path component as a registry only if it looks like
// a host. Never strip a namespace such as "library/" or a tag on a short name.
export function registryHost(image: string) {
  const slash = image.indexOf('/');
  const first = image.slice(0, slash);
  return slash > 0 && (first === 'localhost' || /[.:]/.test(first)) ? first : '';
}

export function withRegistry(image: string, registry: string) {
  const ref = image.trim();
  if (!registry) return ref;
  const previous = registryHost(ref);
  const path = previous ? ref.slice(previous.length + 1) : ref.replace(/^\/+/, '');
  return registry + '/' + path;
}
