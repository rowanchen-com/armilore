import type { ReactNode } from 'react';
import { InstanceStatus } from '@/components/apps/instance-status';
import { scopeLabels } from '@/components/backups/backup-sources';
import { StatusBadge } from '@/components/common/status-badge';
import { formatDuration } from '@/components/logs/log-utils';
import type { TaskSummary } from '@/components/tasks/task-actions';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { taskAction, taskTarget } from '@/lib/tasks/actions';
import { formatAddress, formatBytes, formatTimestamp } from '@/lib/format';
import type { MessageKey } from '@/lib/i18n';
import type { JobAction } from '@/lib/schedules/jobs';

interface App {
  id: number;
  name: string;
  package: string;
  version: string;
  service_status: string;
  last_probed_at: number;
  installed_at: number;
}

export type RemoteTask = Pick<
  TaskSummary,
  'id' | 'action' | 'target' | 'package' | 'status' | 'created_at' | 'finished_at'
>;
export interface Schedule {
  id: number;
  name: string;
  expression: string;
  timezone: string;
  action: JobAction;
  enabled: boolean;
  created_at: number;
}

interface Inventory {
  websites: {
    id: number;
    name: string;
    domain: string;
    provider: string;
    site_type: string;
    enabled: boolean;
    updated_at: number;
  };
  databases: {
    name: string;
    engine: string;
    host: string;
    port: number;
    username: string;
    created_at: number;
  };
  backups: {
    id: number;
    scope: keyof typeof scopeLabels;
    target: string;
    filename: string;
    size: number;
    status: string;
    created_at: number;
  };
  apps: App;
  runtimes: App;
  schedules: Schedule;
  tasks: RemoteTask;
}

export type InventoryKind = keyof Inventory;
export type InventoryPage = {
  [K in InventoryKind]: { kind: K; items: Inventory[K][] };
}[InventoryKind] & {
  total: number;
  page: number;
  page_size: number;
  server_time: number;
  logs: boolean;
};

export function InventoryTable({
  data,
  onHistory,
  onLog,
}: {
  data: InventoryPage;
  onHistory: (schedule: Schedule) => void;
  onLog: (task: RemoteTask) => void;
}) {
  const { t } = useI18n();
  const enabled = (value: boolean) => <StatusBadge status={value ? 'enabled' : 'disabled'} />;
  const stamp = (time: number) => (
    <span className="whitespace-nowrap tabular-nums">{time ? formatTimestamp(time) : '—'}</span>
  );
  const title = (name: string, subtitle: string) => (
    <div className="min-w-32 max-w-md wrap-anywhere">
      <div className="font-medium">{name || '—'}</div>
      {subtitle && name !== subtitle && (
        <div className="mt-0.5 text-xs text-muted-foreground">{subtitle}</div>
      )}
    </div>
  );
  function table<Row>(
    items: Row[],
    key: (item: Row) => string | number,
    columns: [MessageKey, (item: Row) => ReactNode][],
  ) {
    return (
      <Table>
        <TableHeader>
          <TableRow>
            {columns.map(([label]) => (
              <TableHead key={label}>{t(label)}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((item) => (
            <TableRow key={key(item)}>
              {columns.map(([label, render]) => (
                <TableCell key={label} className="max-w-md wrap-anywhere">
                  {render(item)}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    );
  }
  switch (data.kind) {
    case 'websites':
      return table(data.items, (site) => site.id, [
        ['common.name', (site) => title(site.name, site.domain)],
        ['web.engine', (site) => site.provider],
        [
          'web.type',
          (site) =>
            site.site_type === 'static'
              ? t('web.typeStatic')
              : site.site_type === 'proxy'
                ? t('web.typeProxy')
                : site.site_type.toUpperCase(),
        ],
        ['common.status', (site) => enabled(site.enabled)],
        ['agx.modified', (site) => stamp(site.updated_at)],
      ]);
    case 'databases':
      return table(data.items, (db) => db.name, [
        ['common.name', (db) => title(db.name, db.engine)],
        ['runtime.address', (db) => <code>{formatAddress(db.host, db.port)}</code>],
        ['runtime.username', (db) => db.username || '—'],
        ['common.created', (db) => stamp(db.created_at)],
      ]);
    case 'backups':
      return table(data.items, (backup) => backup.id, [
        ['backups.fileName', (backup) => title(backup.filename, backup.target)],
        [
          'bk.scope',
          (backup) =>
            Object.hasOwn(scopeLabels, backup.scope) ? t(scopeLabels[backup.scope]) : backup.scope,
        ],
        ['backups.size', (backup) => formatBytes(backup.size)],
        ['common.status', (backup) => <StatusBadge status={backup.status} />],
        ['backups.time', (backup) => stamp(backup.created_at)],
      ]);
    case 'apps':
    case 'runtimes':
      return table(data.items, (app) => app.id, [
        ['common.name', (app) => title(app.name, app.package)],
        ['apps.version', (app) => app.version || '—'],
        ['common.status', (app) => <InstanceStatus instance={app} dot />],
        ['apps.installedAt', (app) => stamp(app.installed_at)],
      ]);
    case 'schedules':
      return table(data.items, (job) => job.id, [
        ['common.name', (job) => title(job.name, '#' + job.id)],
        ['jobs.cron', (job) => <code className="whitespace-nowrap">{job.expression}</code>],
        ['jobs.zone', (job) => job.timezone],
        ['tasks.action', (job) => t(`jobs.${job.action}`)],
        ['common.status', (job) => enabled(job.enabled)],
        ['common.created', (job) => stamp(job.created_at)],
        [
          'common.actions',
          (job) => (
            <Button variant="outline" size="sm" onClick={() => onHistory(job)}>
              {t('jobs.history')}
            </Button>
          ),
        ],
      ]);
    case 'tasks': {
      const columns: [MessageKey, (task: RemoteTask) => ReactNode][] = [
        ['tasks.id', (task) => '#' + task.id],
        ['tasks.packageTarget', (task) => title(taskTarget(task, t), task.package)],
        ['tasks.action', (task) => taskAction(task.action, t)],
        ['common.status', (task) => <StatusBadge status={task.status} />],
        ['common.created', (task) => stamp(task.created_at)],
        [
          'tasks.duration',
          (task) =>
            formatDuration(
              task.created_at,
              task.status === 'running' ? data.server_time : task.finished_at,
            ),
        ],
      ];
      if (data.logs)
        columns.push([
          'common.actions',
          (task) => (
            <Button size="sm" variant="outline" onClick={() => onLog(task)}>
              {t('tasks.log')}
            </Button>
          ),
        ]);
      return table(data.items, (task) => task.id, columns);
    }
  }
}
