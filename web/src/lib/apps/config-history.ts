export interface Entry {
  install_id: number;
  package: string;
  instance_name: string;
  name: string;
  version: string;
  revision: string;
  created_at: number;
  size: number;
  files: number;
  task_id: number | null;
  origin: 'upgrade' | 'manual' | 'restore' | 'reconfigure' | 'edit';
}

export interface History {
  entries: Entry[];
  unavailable: number;
}

export function snapshotUrl(entry: Entry) {
  return (
    '/config-snapshots/' +
    encodeURIComponent(entry.package) +
    '/' +
    entry.install_id +
    '/' +
    encodeURIComponent(entry.name) +
    '?revision=' +
    entry.revision
  );
}
