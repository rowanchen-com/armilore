import {
  FolderOpen,
  House as Home,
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
import { apiUrl } from '@/lib/api';
import {
  pickLocalized,
  resolveMountPath,
  type AppAction,
  type HostLimits,
  type InstalledAppInstance,
  type NativeAppProfile,
} from '@/lib/app-catalog';
import { formatTimestamp } from '@/lib/format';
import { InstanceUsage } from './instance-usage';
import { DEPLOY_KEYS } from './tune-schemas';

interface WorkbenchStatusTabProps {
  instance: InstalledAppInstance;
  profile: NativeAppProfile | null;
  hostLimits: HostLimits | null;
  serviceActions: AppAction[];
  runningActionId: string | null;
  busy: boolean;
  isAdmin: boolean;
  onActionClick: (act: AppAction) => void;
  onToggleHome?: (inst: InstalledAppInstance, nextHome: boolean) => Promise<void>;
  onClose: () => void;
}

function serviceIcon(id: string) {
  if (id === 'start') return <Play className="size-3.5 text-success" />;
  if (id === 'reload') return <RefreshCw weight="regular" className="size-3.5 text-primary" />;
  if (id === 'restart') return <RotateCw weight="regular" className="size-3.5 text-warning" />;
  return <Square className="size-3 text-destructive" />;
}

export function WorkbenchStatusTab({
  instance,
  profile,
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
  const isDatabaseApp =
    !instance.adopted &&
    (instance.capabilities?.includes('database.sql') ??
      ['mysql', 'mariadb', 'percona', 'postgresql'].includes(appId));

  return (
    <>
      <div className="flex items-center gap-3.5 rounded-[10px] border border-border bg-muted/35 p-4">
        {instance.has_logo ? (
          <div className="flex size-14 shrink-0 items-center justify-center rounded-[12px] bg-card p-1.5 dark:bg-white/94">
            <img
              src={apiUrl(`/apps/${appId}/logo?v=2`)}
              alt={instance.app_name}
              className="size-full object-contain"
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
            {instance.deployment && (
              <Badge variant="secondary">
                {DEPLOY_KEYS[instance.deployment]
                  ? t(DEPLOY_KEYS[instance.deployment])
                  : instance.deployment}
              </Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {pickLocalized(instance.description, locale, appId)}
          </p>
          {instance.installed_at > 0 && (
            <div className="font-mono text-2xs text-muted-foreground tabular-nums">
              {t('apps.installedAt')}: {formatTimestamp(instance.installed_at)}
            </div>
          )}
        </div>
      </div>

      {/* Service Control Bar */}
      {serviceActions.length > 0 && (
        <div className="space-y-2">
          <div className="text-xs font-medium text-muted-foreground">
            {t('apps.serviceControl')}
          </div>
          <div className="flex flex-wrap gap-2">
            {serviceActions.map((act) => (
              <Button
                key={act.id}
                variant="outline"
                size="sm"
                disabled={!isAdmin || busy}
                onClick={() => onActionClick(act)}
              >
                {runningActionId === act.id ? <Spinner /> : serviceIcon(act.id)}
                {pickLocalized(act.label, locale, act.id)}
              </Button>
            ))}
          </div>
        </div>
      )}

      {/* Live Load Status Cards */}
      {isAdmin &&
      instance.deployment !== 'container' &&
      instance.install_id > 0 &&
      (profile?.supported || instance.adopted || serviceActions.length > 0) ? (
        <InstanceUsage key={instance.install_id} instance={instance} />
      ) : (
        profile &&
        profile.load.length > 0 && (
          <div className="space-y-2">
            <div className="text-xs font-medium text-muted-foreground">
              {t('apps.native.loadStatus')}
            </div>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              {profile.load.map((m) => (
                <div
                  key={m.name}
                  className="rounded-[8px] border border-border bg-card px-3.5 py-2.5"
                >
                  <div className="truncate text-2xs text-muted-foreground">
                    {m.name === 'Processes' ? t('apps.native.processCount') : m.name}
                  </div>
                  <div className="mt-1 font-mono text-sm font-semibold text-foreground tabular-nums">
                    {m.value}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )
      )}

      {isDatabaseApp && isAdmin && (
        <Button
          variant="outline"
          onClick={() => {
            onClose();
            navigate('/databases?instance=' + instance.install_id);
          }}
        >
          {t('nav.databases')} · {instance.app_name}
        </Button>
      )}

      {/* Pin on Home Toggle */}
      {onToggleHome && (
        <div className="flex items-center justify-between rounded-[8px] border border-border bg-card px-4 py-3">
          <span className="inline-flex items-center gap-2 text-sm text-foreground">
            <Home className="size-4 text-muted-foreground" />
            {t('apps.pinHome')}
          </span>
          <Switch
            checked={instance.home}
            disabled={!isAdmin}
            onCheckedChange={(v) => void onToggleHome(instance, v)}
          />
        </div>
      )}

      {/* Clickable Mounts */}
      {instance.mounts.length > 0 && (
        <div className="space-y-2">
          <div className="text-xs font-medium text-muted-foreground">{t('apps.mounts')}</div>
          <div className="divide-y divide-border overflow-hidden rounded-[10px] border border-border bg-card">
            {instance.mounts.map((m) => {
              const resolved = resolveMountPath(m.host, hostLimits?.root_dir);
              return (
                <div
                  key={m.host}
                  className="flex min-w-0 items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div title={resolved} className="truncate font-mono text-foreground">
                      {resolved}
                    </div>
                    {m.description && (
                      <div className="mt-0.5 truncate text-2xs text-muted-foreground">
                        {pickLocalized(m.description, locale, '')}
                      </div>
                    )}
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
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
