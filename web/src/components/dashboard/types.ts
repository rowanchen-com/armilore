import type { DeviceRates, MetricSample, Range } from '@/lib/monitor/metrics';
import type { InstalledAppInstance, SyncDetails } from '@/lib/apps/types';

export interface OverviewSnapshot {
  io: DeviceRates;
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
  image_tag?: string | null;
  has_logo: boolean;
  service_status?: string;
  deployment: string;
  build_method: InstalledAppInstance['build_method'];
  web_ui?: string;
  port?: string;
}

export interface CatalogSyncStatus extends SyncDetails {
  status: string;
}

interface RecentTaskItem {
  id: number;
  package: string;
  action: string;
  target: string;
  status: string;
  created_at: number;
}

export interface OverviewData {
  open_alerts: number;
  range: Range;
  snapshot: OverviewSnapshot;
  history: MetricSample[];
  summary: {
    installed_apps: number;
    catalog_apps: number | null;
    websites: number;
    databases: number | null;
    containers: number | null;
    schedules: number | null;
  };
  quick_apps: QuickAppItem[];
  recent_tasks: RecentTaskItem[];
  memo: string;
  catalog_sync?: CatalogSyncStatus | null;
}

export type InfoTab = 'info' | 'memo';
