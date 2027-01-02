import { useCallback, useState } from 'react';
import {
  FolderOpen,
  House as Home,
  FileMagnifyingGlass,
  Wrench,
  Play,
  ArrowsClockwise as RefreshCw,
  ArrowClockwise as RotateCw,
  Stop as Square,
  Storefront as Store,
} from '@phosphor-icons/react';
import { useNavigate } from 'react-router';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { AppLogo } from '@/components/apps/app-logo';
import { RefreshButton } from '@/components/common/refresh-button';
import { ContainerUsageCell } from '@/components/containers/container-usage';
import type { ContainerUsage } from '@/lib/docker/api';
import { instancePorts, isLocalSql, resolveMountPath, seriesRuntime } from '@/lib/apps/instances';
import { pickLocalized } from '@/lib/apps/fields';
import type {
  AppAction,
  ConnectionMetrics,
  HostLimits,
  InstalledAppInstance,
} from '@/lib/apps/types';
import { formatTimestamp } from '@/lib/format';

interface WorkbenchStatusTabProps {
  instance: InstalledAppInstance;
  hostLimits: HostLimits | null;
  serviceActions: AppAction[];
  runningActionId: string | null;
  busy: boolean;
  isAdmin: boolean;
  onActionClick: (act: AppAction) => void;
  onToggleHome: (nextHome: boolean) => void;
  onClose: () => void;
}

function serviceIcon(id: string) {
  if (id === 'test') return <FileMagnifyingGlass className="size-3.5 text-primary" />;
  if (id === 'rebuild') return <Wrench className="size-3.5 text-warning" />;
  if (id === 'start') return <Play className="size-3.5 text-success" />;
  if (id === 'reload') return <RefreshCw weight="regular" className="size-3.5 text-primary" />;
  if (id === 'restart') return <RotateCw weight="regular" className="size-3.5 text-warning" />;
  return <Square className="size-3 text-destructive" />;
}

interface InstanceUsage {
  container_name: string;
  container_id: string;
  sample: ContainerUsage | null;
}

function ContainerSummary({ installId, busy }: { installId: number; busy: boolean }) {
  const { t } = useI18n();
  const [usage, setUsage] = useState<InstanceUsage>();
  const readUsage = useCallback(
    async (read: PollFetcher) => {
      if (!busy) setUsage(await read<InstanceUsage>(`/apps/installed/${installId}/usage`, null));
    },
    [installId, busy],
  );
  const { loading, loadError, refresh } = usePolling(readUsage, { pollMs: 15000, paused: busy });
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3">
      {loadError ? (
        <p role="status" className="min-w-0 flex-1 text-sm text-muted-foreground wrap-anywhere">
          {loadError}
        </p>
      ) : (
        <>
          <div className="min-w-0 flex-1 basis-44 space-y-1">
            <div className="text-sm text-muted-foreground">{t('apps.containerName')}</div>
            <div className="truncate font-mono text-sm" title={usage?.container_name}>
              {usage?.container_name ?? '—'}
              {usage && (
                <span className="ml-2 text-xs text-muted-foreground" title={usage.container_id}>
                  {usage.container_id.slice(0, 12)}
                </span>
              )}
            </div>
          </div>
          {usage?.sample && (
            <div className="w-44">
              <ContainerUsageCell sample={usage.sample} loading={loading} />
            </div>
          )}
        </>
      )}
      <RefreshButton compact disabled={busy} loading={loading} onClick={refresh} />
    </div>
  );
}

const metricLabels = {
  active: 'apps.metrics.active',
  accepts: 'apps.metrics.accepts',
  handled: 'apps.metrics.handled',
  requests: 'apps.metrics.requests',
  reading: 'apps.metrics.reading',
  writing: 'apps.metrics.writing',
  waiting: 'apps.metrics.waiting',
} as const;

function StatusMetrics({ installId, busy }: { installId: number; busy: boolean }) {
  const { t, locale } = useI18n();
  const [metrics, setMetrics] = useState<ConnectionMetrics>();
  const readMetrics = useCallback(
    async (read: PollFetcher) => {
      if (!busy)
        setMetrics(
          await read<ConnectionMetrics>(`/apps/installed/${installId}/status-metrics`, null),
        );
    },
    [busy, installId],
  );
  const { loading, loadError, refresh } = usePolling(readMetrics, {
    pollMs: 5000,
    paused: busy,
    timeoutMs: 15000,
  });
  return (
    <section className="space-y-2" aria-busy={loading}>
      <header className="flex items-center justify-between gap-2">
        <h3 className="font-medium">{t('apps.metrics.title')}</h3>
        <RefreshButton compact loading={loading} disabled={busy} onClick={refresh} />
      </header>
      {loadError ? (
        <p role="status" className="text-sm text-muted-foreground wrap-anywhere">
          {loadError}
        </p>
      ) : (
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {(Object.keys(metricLabels) as (keyof ConnectionMetrics)[]).map((key) => (
            <div key={key} className="rounded-lg border bg-muted/25 px-3 py-2.5">
              <dt className="text-xs text-muted-foreground wrap-anywhere">
                {t(metricLabels[key])}
              </dt>
              <dd className="mt-1 text-xl font-medium tabular-nums wrap-anywhere">
                {metrics?.[key].toLocaleString(locale) ?? '—'}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

export function WorkbenchStatusTab({
  instance,
  hostLimits,
  serviceActions,
  runningActionId,
  busy,
  isAdmin,
  onActionClick,
  onToggleHome,
  onClose,
}: WorkbenchStatusTabProps) {
  const { locale, t } = useI18n();
  const navigate = useNavigate();
  const appId = instance.package;

  return (
    <>
      <div className="flex items-center gap-3.5 rounded-[10px] border border-border bg-muted/35 p-4">
        {instance.has_logo ? (
          <div className="flex size-14 shrink-0 items-center justify-center rounded-[12px] bg-card p-1.5 dark:bg-white/94">
            <AppLogo
              appId={appId}
              alt={instance.app_name}
              className="size-full object-contain"
              fallback={<Store className="size-6 text-primary" />}
            />
          </div>
        ) : (
          <div className="flex size-14 shrink-0 items-center justify-center rounded-[12px] bg-muted text-primary">
            <Store className="size-6" />
          </div>
        )}
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-foreground">{instance.app_name}</span>
            {instancePorts(instance).map((port) => (
              <Badge key={port} variant="secondary" className="font-mono">
                {t('apps.port')} {port}
              </Badge>
            ))}
          </div>
          <p className="text-sm text-muted-foreground">
            {pickLocalized(instance.description, locale, appId)}
          </p>
          {seriesRuntime(instance) && (
            <p className="text-sm text-muted-foreground">{t('apps.seriesRebuild')}</p>
          )}
          {instance.installed_at > 0 && (
            <div className="font-mono text-sm text-muted-foreground tabular-nums">
              {t('apps.installedAt')}: {formatTimestamp(instance.installed_at)}
            </div>
          )}
        </div>
      </div>

      {isAdmin && <ContainerSummary installId={instance.install_id} busy={busy} />}

      {isAdmin && instance.capabilities.includes('web.stub_status') && (
        <StatusMetrics installId={instance.install_id} busy={busy} />
      )}

      {/* Service Control Bar */}
      {serviceActions.length > 0 && (
        <div className="space-y-2">
          <div className="text-sm font-medium text-muted-foreground">
            {t('apps.serviceControl')}
          </div>
          <div className="flex flex-wrap gap-2">
            {serviceActions.map((act) => (
              <Button
                key={act.id}
                variant="outline"
                size="default"
                disabled={!isAdmin || busy || !instance.runner_available}
                onClick={() => onActionClick(act)}
              >
                {runningActionId === act.id ? <Spinner /> : serviceIcon(act.id)}
                {pickLocalized(act.label, locale, act.id)}
              </Button>
            ))}
          </div>
        </div>
      )}

      {isAdmin &&
        (isLocalSql(instance) ||
          instance.capabilities.includes('database.redis') ||
          instance.capabilities.includes('database.mongo')) && (
          <Button
            variant="outline"
            onClick={() => {
              onClose();
              navigate('/databases?instance=' + instance.install_id);
            }}
          >
            {t('nav.databases')} / {instance.app_name}
          </Button>
        )}

      {/* Pin on Home Toggle */}
      {isAdmin && (
        <div className="flex items-center justify-between rounded-[8px] border border-border bg-card px-4 py-3">
          <span className="inline-flex items-center gap-2 text-sm text-foreground">
            <Home className="size-4 text-muted-foreground" />
            {t('apps.pinHome')}
          </span>
          <Switch checked={instance.home} disabled={busy} onCheckedChange={onToggleHome} />
        </div>
      )}

      {/* Clickable Mounts */}
      {instance.mounts.length > 0 && (
        <div className="space-y-2">
          <div className="text-sm font-medium text-muted-foreground">{t('apps.mounts')}</div>
          <div className="divide-y divide-border overflow-hidden rounded-[10px] border border-border bg-card">
            {instance.mounts.map((m) => {
              const resolved = resolveMountPath(m.host, hostLimits?.root_dir, instance.name);
              return (
                <div
                  key={m.host}
                  className="flex min-w-0 items-center justify-between gap-3 px-3.5 py-2.5 text-sm"
                >
                  <div className="min-w-0 flex-1">
                    <div title={resolved} className="truncate font-mono text-foreground">
                      {resolved}
                    </div>
                    {m.description && (
                      <div className="mt-0.5 truncate text-sm text-muted-foreground">
                        {pickLocalized(m.description, locale, '')}
                      </div>
                    )}
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="default"
                    className="shrink-0"
                    onClick={() => {
                      onClose();
                      navigate(`/files?path=${encodeURIComponent(resolved)}`);
                    }}
                  >
                    <FolderOpen className="size-3.5" />
                    {t('apps.openFolder')}
                  </Button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
}
