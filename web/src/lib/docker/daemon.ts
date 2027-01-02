export const daemonEndpoint = '/containers/daemon';
export const defaultSocket = 'unix:///var/run/docker.sock';

export type DaemonAction = 'start' | 'stop' | 'restart' | 'reload';

export interface DaemonConfig {
  registry_mirrors: string[];
  insecure_registries: string[];
  log_driver: string;
  log_max_size: string;
  log_max_file: string;
  data_root: string;
  live_restore: boolean;
  ipv6: boolean;
  fixed_cidr_v6: string;
  ip6tables: boolean;
  iptables: boolean;
  debug: boolean;
  nvidia: boolean;
  cgroup_driver: '' | 'cgroupfs' | 'systemd';
  socket: string;
}

export interface DaemonState {
  revision: string;
  config: DaemonConfig;
  raw: string;
  nvidia_runtime: boolean;
  nvidia_ctk: boolean;
  service: string;
  server_version?: string | null;
  compose_version?: string | null;
  storage_driver?: string | null;
  cgroup_driver?: string | null;
  cgroup_version?: string | null;
  docker_root_dir?: string | null;
}

export function rotatesLogs(config: DaemonConfig) {
  // The local driver rotates by default. json-file needs an explicit size limit.
  const size = config.log_max_size.trim();
  return (
    size !== '-1' &&
    (config.log_driver === 'local' || (config.log_driver === 'json-file' && !!size))
  );
}

// Inspect only the values that determine the confirmation. Send the original
// text to the daemon so large numbers and masked settings round-trip unchanged.
export function inspectDaemonJson(raw: string, original: string) {
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    if ('data-root' in value && typeof value['data-root'] !== 'string') return;
    return {
      root: (value['data-root'] ?? '').trim() as string,
      socketChanged: JSON.stringify(value.hosts) !== JSON.stringify(JSON.parse(original).hosts),
    };
  } catch {
    // Syntax errors can include surrounding text, including newly typed secrets.
    return;
  }
}
