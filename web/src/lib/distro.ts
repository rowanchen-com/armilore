export interface DistroProfile {
  id: string;
  pretty_name: string;
  arch: string;
  version: string;
  supported: boolean;
  supported_systems: { id: string; name: string; versions: string[]; manager: string }[];
  package_manager: string | null;
  init_system: string | null;
  selinux: string;
  apparmor: string;
}

export function seriesLabel(system: DistroProfile['supported_systems'][number]) {
  return system.versions.join(' / ') + (system.id === 'ubuntu' ? ' LTS' : '');
}
