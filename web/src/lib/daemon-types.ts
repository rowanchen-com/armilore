export interface GitRevision {
  url: string;
  branch: string;
  commit: string;
  subdirectory?: string;
}

export interface ProjectHealth {
  host: string;
  status: number;
  checked_at: number;
  duration_ms: number;
}

export interface ProjectSite {
  id: number;
  domain: string;
  enabled: boolean;
  revision: number;
  previous_id: string | null;
}

export interface DaemonItem {
  name: string;
  unit: string;
  project: {
    id: string;
    origin?: { id: string; name: string };
    git?: GitRevision;
    dynamic_user: boolean;
    settings: { port: number; health_path: string };
  } | null;
  websites: ProjectSite[];
  revision: string;
  memory_limit_mb: number | null;
  restart_max: number | null;
  description: string;
  exec_start: string;
  runtime?: string;
  working_dir: string;
  user: string;
  status: string;
  status_error?: string | null;
  pid?: number | null;
  memory_current_mb?: number | null;
  restarts?: number | null;
  enabled?: boolean | null;
}

export function daemonPath(item: DaemonItem) {
  return '/toolbox/daemons/' + encodeURIComponent(item.name);
}
