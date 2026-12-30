export const runtimeOptionsPath = '/websites/php-runtimes';

export interface FastCgiRuntime {
  binding: string;
  install_id: number;
  package: string;
  name: string;
  version: string;
  ready: boolean;
  pools: FastCgiPool[];
}

export interface FastCgiPool {
  name: string;
  owner_id: number | null;
  ready: boolean;
}

export function runtimeLabel(binding?: string, label?: string | null) {
  return label || ('PHP ' + (binding?.split(':')[1] ?? '')).trim();
}
