export interface MetricSample {
  time: number;
  cpu: number;
  memory: number;
  load: number;
  download: number;
  upload: number;
  read: number;
  write: number;
}

export interface OverviewSnapshot {
  top_cpu: { pid: number; name: string; cpu: number }[];
  top_memory: { pid: number; name: string; rss: number }[];
  host: {
    hostname: string;
    platform: string;
    platform_version: string;
    kernel_version: string;
    kernel_arch: string;
    uptime: number;
    procs: number;
    ips: string[];
  };
  cpu: { model_name: string; cores: number; per_core: number[] };
  memory: { total: number; used: number; available: number; used_percent: number };
  swap: { total: number; used: number };
  load: { load1: number; load5: number; load15: number };
  disks: {
    path: string;
    device: string;
    fs_type: string;
    size: number;
    used: number;
    free: number;
    percent: number;
  }[];
}

export interface QuickAppItem {
  install_id: number;
  id: string;
  name: string;
  instance_name?: string;
  version: string;
  has_logo: boolean;
  service_status?: string;
  deployment?: string;
  web_ui?: string;
  port?: string;
}

export interface RecentTaskItem {
  id: number;
  package: string;
  action: string;
  target: string;
  status: string;
  created_at: number;
}

export interface OverviewData {
  snapshot: OverviewSnapshot;
  history: MetricSample[];
  summary: {
    installed_apps: number;
    catalog_apps: number;
    websites: number;
    databases: number;
    containers: number;
    schedules: number;
  };
  quick_apps: QuickAppItem[];
  recent_tasks: RecentTaskItem[];
  memo: string;
}

export type Range = '15m' | '1h' | '6h' | '24h' | '7d' | '30d';
export type ChartTab = 'cpuMem' | 'network' | 'disk' | 'load';
export type InfoTab = 'info' | 'memo';

export const CPU_COLOR_LIGHT = '#2563eb';
export const CPU_COLOR_DARK = '#3b82f6';
export const MEMORY_COLOR_LIGHT = '#10b981';
export const MEMORY_COLOR_DARK = '#34d399';
