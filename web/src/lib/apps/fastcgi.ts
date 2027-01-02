export const runtimeOptionsPath = '/websites/php-runtimes';

export function runtimeLink(instance?: number | null) {
  return instance ? `/runtimes?tab=php&instance=${instance}` : '/runtimes?tab=php';
}

export interface FastCgiRuntime {
  binding: string;
  install_id: number;
  package: string;
  name: string;
  version: string;
  ready: boolean;
  pools: FastCgiPool[];
}

interface FastCgiPool {
  name: string;
  owner_id: number | null;
  ready: boolean;
}

export function runtimeLabel(binding?: string, label?: string | null) {
  return label || ('PHP ' + (binding?.split(':')[1] ?? '')).trim();
}
