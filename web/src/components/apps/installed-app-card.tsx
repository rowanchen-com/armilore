import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Cube,
  DotsSixVertical,
  DotsThree,
  FileText,
  FolderOpen,
  Storefront,
  TerminalWindow,
  type Icon,
} from '@phosphor-icons/react';
import { useNavigate } from 'react-router';
import { StatusBadge } from '@/components/common/status-badge';
import { canBackUpApp } from '@/components/backups/backup-sources';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useI18n } from '@/hooks/use-i18n';
import { instanceVersionLabel, runtimePatches } from '@/lib/apps/instances';
import { hasUpdate } from '@/lib/apps/updates';
import type { HostLimits, InstalledAppInstance } from '@/lib/apps/types';
import { formatTimestamp, formatUptime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { AppLogo } from './app-logo';
import { InstanceStatus } from './instance-status';
import { InstanceEndpoints } from './instance-endpoints';

export type CardAction =
  | 'start'
  | 'stop'
  | 'restart'
  | 'reload'
  | 'test'
  | 'rebuild'
  | 'home'
  | 'ignore';
export type CardDialog = 'import' | 'backup' | 'terminal' | 'rollback';

interface InstalledAppCardProps {
  now: number;
  instance: InstalledAppInstance;
  hostLimits: HostLimits | null;
  isAdmin: boolean;
  sortMode: boolean;
  index: number;
  total: number;
  busy: boolean;
  focused?: boolean;
  cardRef?: React.Ref<HTMLDivElement>;
  onDragStart: () => void;
  onDrop: () => void;
  onMove: (delta: number) => void;
  onOpenDetail: () => void;
  onOpenParams: () => void;
  onOpenInstance: (view: 'status' | 'logs') => void;
  onOpenUpgrade: () => void;
  onOpenUninstall: () => void;
  onOpenTaskLog: (taskId: number) => void;
  onQuickOperate: (action: CardAction) => void;
  onDialog: (dialog: CardDialog) => void;
}

function Shortcut({
  icon: Icon,
  label,
  disabled,
  onClick,
}: {
  icon: Icon;
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex" tabIndex={disabled ? 0 : undefined}>
          <Button
            size="icon-xs"
            variant="ghost"
            disabled={disabled}
            onClick={onClick}
            aria-label={label}
          >
            <Icon className="size-4" />
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export function InstalledAppCard({
  now,
  instance,
  hostLimits,
  isAdmin,
  sortMode,
  index,
  total,
  busy,
  focused,
  cardRef,
  onDragStart,
  onDrop,
  onMove,
  onOpenDetail,
  onOpenParams,
  onOpenInstance,
  onOpenUpgrade,
  onOpenUninstall,
  onOpenTaskLog,
  onQuickOperate,
  onDialog,
}: InstalledAppCardProps) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const taskId = instance.running_task_id;
  const running = instance.service_status === 'running';
  const locked = busy || !!taskId;
  const admin = isAdmin && !sortMode;
  const operate = !sortMode && (isAdmin || instance.can_operate);
  const has = (id: string) =>
    instance.runner_available && instance.actions.some((a) => a.id === id);
  const canBackup = canBackUpApp(instance) && !locked;
  const canRebuild = admin && instance.capabilities.includes('container.rebuild') && has('rebuild');
  const patch = canRebuild && runtimePatches(instance).includes(instance.latest_version);
  const update =
    admin && hasUpdate(instance) && !instance.update.ignored && has('upgrade')
      ? instance.update
      : null;
  const container = instance.container_name;
  const canExec = !!container && running && !locked;
  const version = instanceVersionLabel(instance, t);
  const hasMore = admin || (operate && has('reload'));
  const services = [
    ['restart', 'apps.restart', false],
    ['start', 'apps.start', running],
    ['stop', 'apps.stop', !running],
  ] as const;

  return (
    <Card
      ref={cardRef}
      draggable={sortMode}
      onDragStart={() => {
        if (sortMode) onDragStart();
      }}
      onDragOver={(event) => {
        if (sortMode) event.preventDefault();
      }}
      onDrop={() => {
        if (sortMode) onDrop();
      }}
      className={cn(
        'flex min-w-0 flex-col gap-3 p-4 transition-[border-color,box-shadow] hover:border-border-strong hover:shadow-sm',
        sortMode && 'cursor-grab border-dashed hover:border-primary',
        focused && 'border-primary ring-2 ring-primary/25',
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 basis-56 items-start gap-3">
          <button
            type="button"
            onClick={onOpenDetail}
            title={t('apps.detail')}
            aria-label={t('apps.detail') + ' · ' + instance.app_name}
            className="flex size-12 shrink-0 cursor-pointer items-center justify-center rounded-[10px] border bg-muted/40 p-1.5 hover:border-border-strong dark:bg-white/95"
          >
            <AppLogo
              appId={instance.has_logo ? instance.package : null}
              alt={instance.app_name}
              className="size-full object-contain"
              fallback={<Storefront className="size-6 text-primary" />}
            />
          </button>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                className="cursor-pointer truncate text-title font-semibold hover:text-primary"
                onClick={() =>
                  admin && instance.deep_manage ? onOpenInstance('status') : onOpenDetail()
                }
              >
                {instance.app_name}
              </button>
              {instance.name && instance.name !== instance.package && (
                <code
                  className="max-w-full truncate rounded-md bg-muted px-1.5 py-0.5 text-xs"
                  title={instance.name}
                >
                  {instance.name}
                </code>
              )}
              {taskId && admin ? (
                <button
                  type="button"
                  className="cursor-pointer"
                  onClick={() => onOpenTaskLog(taskId)}
                >
                  <StatusBadge status="app.busy" />
                </button>
              ) : (
                <InstanceStatus instance={instance} />
              )}
              {(!instance.runner_available || instance.catalog_missing) && (
                <Badge variant="warning">
                  {t(
                    !instance.runner_available
                      ? 'apps.status.offlineReadOnly'
                      : 'apps.status.offlineManaged',
                  )}
                </Badge>
              )}
            </div>
            {admin && (
              <div className="mt-1 flex flex-wrap items-center gap-0.5">
                <Shortcut
                  icon={FolderOpen}
                  label={t('apps.openFolder')}
                  disabled={!instance.install_dir}
                  onClick={() =>
                    navigate('/files?path=' + encodeURIComponent(instance.install_dir))
                  }
                />
                <Shortcut
                  icon={FileText}
                  label={t('apps.openLogs')}
                  disabled={!instance.deep_manage && !has('logs')}
                  onClick={() => onOpenInstance('logs')}
                />
                <Shortcut
                  icon={TerminalWindow}
                  label={
                    canExec
                      ? t('apps.openTerminal')
                      : locked
                        ? t('apps.status.busy')
                        : t('apps.terminalUnavailable')
                  }
                  disabled={!canExec}
                  onClick={() => onDialog('terminal')}
                />
                <Shortcut
                  icon={Cube}
                  label={t('apps.locateContainer')}
                  disabled={!container}
                  onClick={() =>
                    navigate('/containers?tab=containers&q=' + encodeURIComponent(container))
                  }
                />
              </div>
            )}
          </div>
        </div>
        {admin && (
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <Button
              variant="outline"
              size="xs"
              disabled={!canBackup}
              onClick={() => onDialog('import')}
            >
              {t('bk.importApp')}
            </Button>
            <Button
              variant="outline"
              size="xs"
              disabled={!canBackup}
              onClick={() => onDialog('backup')}
            >
              {t('jobs.backup')}
            </Button>
          </div>
        )}
        {sortMode && (
          <div className="flex items-center gap-1">
            <DotsSixVertical className="mr-1 size-4 text-muted-foreground" />
            <Button
              variant="outline"
              size="icon-sm"
              onClick={() => onMove(-1)}
              disabled={index <= 0}
              aria-label={t('common.moveLeft')}
            >
              <ArrowLeft />
            </Button>
            <Button
              variant="outline"
              size="icon-sm"
              onClick={() => onMove(1)}
              disabled={index >= total - 1}
              aria-label={t('common.moveRight')}
            >
              <ArrowRight />
            </Button>
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        {update || patch ? (
          <Button
            variant="outline"
            size="xs"
            disabled={locked}
            onClick={() => (patch ? onQuickOperate('rebuild') : onOpenUpgrade())}
            title={
              (patch ? t('apps.rebuild') : t('apps.upgrade')) +
              ' · ' +
              (update?.version ?? instance.latest_version)
            }
          >
            {t('apps.version')} {version}
            <span className="size-1.5 rounded-full bg-primary" />
          </Button>
        ) : (
          <span className="inline-flex h-7 items-center rounded-[7px] border px-2.5 tabular-nums">
            {t('apps.version')} {version}
          </span>
        )}
        <InstanceEndpoints
          instance={instance}
          host={hostLimits?.host_ip || window.location.hostname}
        />
        {instance.installed_at > 0 && (
          <span
            className="ml-auto text-muted-foreground tabular-nums"
            title={formatTimestamp(instance.installed_at)}
          >
            {t('apps.installed')} · {formatUptime(Math.max(1, now - instance.installed_at), t, 2)}
          </span>
        )}
      </div>
      {operate && (
        <div className="mt-auto flex flex-wrap items-center gap-1.5 border-t pt-3">
          {update && (
            <Button
              variant="outline"
              size="xs"
              disabled={locked}
              className="border-primary/50 text-primary"
              onClick={onOpenUpgrade}
            >
              <ArrowUp />
              {t('apps.upgrade')} {update.version}
            </Button>
          )}
          {admin && instance.deep_manage && (
            <Button variant="outline" size="xs" onClick={() => onOpenInstance('status')}>
              {t('apps.manage')}
            </Button>
          )}
          {canRebuild && (
            <Button
              variant="outline"
              size="xs"
              disabled={locked}
              onClick={() => onQuickOperate('rebuild')}
            >
              {t('apps.rebuild')}
              {patch && ' ' + instance.latest_version}
            </Button>
          )}
          {services.map(
            ([id, label, disabled]) =>
              has(id) && (
                <Button
                  key={id}
                  variant="outline"
                  size="xs"
                  disabled={locked || disabled}
                  onClick={() => onQuickOperate(id)}
                >
                  {t(label)}
                </Button>
              ),
          )}
          {admin && has('uninstall') && (
            <Button variant="outline" size="xs" disabled={locked} onClick={onOpenUninstall}>
              {t('apps.uninstall')}
            </Button>
          )}
          {admin && (
            <Button variant="outline" size="xs" disabled={locked} onClick={onOpenParams}>
              {t('apps.params')}
            </Button>
          )}
          {hasMore && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="ml-auto"
                  aria-label={t('common.moreActions')}
                  title={t('common.moreActions')}
                >
                  <DotsThree weight="bold" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {has('reload') && (
                  <DropdownMenuItem
                    disabled={locked || !running}
                    onSelect={() => onQuickOperate('reload')}
                  >
                    {t('apps.reload')}
                  </DropdownMenuItem>
                )}
                {admin && has('test') && (
                  <DropdownMenuItem
                    disabled={locked || !running}
                    onSelect={() => onQuickOperate('test')}
                  >
                    {t('apps.checkConfig')}
                  </DropdownMenuItem>
                )}
                {admin && has('rollback') && (
                  <DropdownMenuItem disabled={locked} onSelect={() => onDialog('rollback')}>
                    {t('apps.rollback')}
                  </DropdownMenuItem>
                )}
                {admin && hasUpdate(instance) && (
                  <DropdownMenuItem disabled={locked} onSelect={() => onQuickOperate('ignore')}>
                    {t(instance.update.ignored ? 'apps.showUpdate' : 'apps.ignoreUpdate')}
                  </DropdownMenuItem>
                )}
                {admin && (
                  <DropdownMenuItem disabled={busy} onSelect={() => onQuickOperate('home')}>
                    {t(instance.home ? 'apps.hideHome' : 'apps.pinHome')}
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      )}
    </Card>
  );
}
