import { InstanceStatus } from './instance-status';
import {
  ArrowClockwise as RotateCw,
  ArrowLeft,
  ArrowRight,
  ArrowSquareOut as ExternalLink,
  ArrowsClockwise as RefreshCw,
  ArrowUp,
  DotsSixVertical as GripVertical,
  DotsThree,
  FileText,
  FolderOpen,
  Play,
  SlidersHorizontal,
  SlidersHorizontal as Settings2,
  Stop as Square,
  Storefront as Store,
  TerminalWindow as Terminal,
  Trash as Trash2,
  Wrench,
} from '@phosphor-icons/react';
import { useNavigate } from 'react-router';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useI18n } from '@/hooks/use-i18n';
import { apiUrl } from '@/lib/api';
import {
  canManageRecipe,
  installationLabel,
  instanceVersionLabel,
  isContainerApp,
  instanceVersionAction,
} from '@/lib/apps/instances';
import { type HostLimits, type InstalledAppInstance } from '@/lib/apps/types';
import { formatTimestamp } from '@/lib/format';
import { cn } from '@/lib/utils';

interface InstalledAppCardProps {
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
  onQuickOperate: (action: 'start' | 'stop' | 'restart' | 'reload' | 'rebuild') => void;
}

export function InstalledAppCard({
  instance,
  hostLimits,
  isAdmin,
  sortMode,
  index,
  total,
  busy,
  focused = false,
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
}: InstalledAppCardProps) {
  const { t } = useI18n();
  const navigate = useNavigate();

  const containerMode = isContainerApp(instance);
  const installing = Boolean(instance.running_task_id);
  const running = instance.service_status === 'running' && !installing;

  const hasAction = (id: string) =>
    instance.runner_available && instance.actions.some((a) => a.id === id);
  const hasStart = hasAction('start');
  const hasStop = hasAction('stop');
  const hasRestart = hasAction('restart');
  const hasReload = hasAction('reload');
  const hasRebuild = containerMode && hasAction('rebuild');
  const versionAction = instanceVersionAction(instance);
  const hasUninstall = hasAction('uninstall');
  const hasLogs = hasAction('logs') || instance.deep_manage;
  const hasParams =
    containerMode ||
    (!instance.deep_manage &&
      (instance.actions.find((a) => a.id === 'install')?.fields?.length ?? 0) > 0);

  const accessUrl =
    instance.web_ui ||
    (instance.port && hostLimits?.host_ip ? `http://${hostLimits.host_ip}:${instance.port}` : '');
  const deployLabel = installationLabel(instance, t);
  const showInstanceSlug = Boolean(
    instance.name &&
      instance.name !== instance.package &&
      instance.name !== `${instance.package}-${instance.version}`,
  );

  const disabledAll = !isAdmin || installing || busy;
  const serviceDisabled = installing || busy || !instance.can_operate;

  // Decide concise primary CTA & contextual quick service CTA
  const primaryMode: 'settings' | 'params' | 'manage' | null = !isAdmin
    ? null
    : instance.deep_manage
      ? 'settings'
      : containerMode && instance.runner_available && hasParams
        ? 'params'
        : 'manage';

  const quickService: 'restart' | 'start' | null =
    running && hasRestart
      ? 'restart'
      : !running && hasStart
        ? 'start'
        : hasRestart
          ? 'restart'
          : null;

  const showUpgradePill = Boolean(
    isAdmin && versionAction === 'apps.upgrade' && instance.update && !instance.update.ignored,
  );

  // Secondary items tucked cleanly into the overflow menu
  const showOverflowManage =
    isAdmin && primaryMode === 'params' && (!containerMode || instance.runner_available);
  const showOverflowParams = isAdmin && hasParams && primaryMode !== 'params';
  const showOverflowStart = hasStart && quickService !== 'start';
  const showOverflowRestart = hasRestart && quickService !== 'restart';
  const showOverflowReload = !containerMode && hasReload;
  const showOverflowStop = hasStop;
  const showOverflowRebuild = isAdmin && hasRebuild;
  const showOverflowVersion = isAdmin && Boolean(versionAction) && !showUpgradePill;
  const showOverflowUninstall = isAdmin && hasUninstall;

  const hasConfigGroup = showOverflowManage || showOverflowParams;
  const hasLifecycleGroup =
    showOverflowStart ||
    showOverflowRestart ||
    showOverflowReload ||
    showOverflowStop ||
    showOverflowRebuild;
  const hasAnyOverflow =
    hasConfigGroup || hasLifecycleGroup || showOverflowVersion || showOverflowUninstall;

  return (
    <Card
      ref={cardRef}
      draggable={sortMode}
      onDragStart={() => {
        if (sortMode) onDragStart();
      }}
      onDragOver={(e) => {
        if (sortMode) e.preventDefault();
      }}
      onDrop={() => {
        if (sortMode) onDrop();
      }}
      className={cn(
        'flex flex-col justify-between p-5 transition-[border-color,box-shadow] duration-150 hover:border-primary/40 hover:shadow-sm',
        sortMode && 'cursor-grab border-dashed hover:border-primary',
        focused && 'border-primary ring-2 ring-primary/25',
      )}
    >
      <div className="space-y-3.5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3.5">
            <button
              type="button"
              onClick={onOpenDetail}
              className="flex size-13 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-[12px] border border-border/60 bg-muted/50 p-1.5 dark:bg-white/94"
              title={t('apps.detail')}
            >
              {instance.has_logo ? (
                <img
                  src={apiUrl(`/apps/${instance.package}/logo?v=2`)}
                  alt={instance.app_name}
                  loading="lazy"
                  className="size-full object-contain"
                />
              ) : (
                <Store className="size-6 text-primary" />
              )}
            </button>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    if (isAdmin && !sortMode) onOpenInstance('status');
                    else onOpenDetail();
                  }}
                  className="cursor-pointer truncate text-title font-semibold tracking-tight text-foreground hover:text-primary"
                >
                  {instance.app_name}
                </button>
                {showInstanceSlug && (
                  <span className="truncate rounded-md bg-muted px-2 py-0.5 text-xs text-subtle-foreground">
                    {instance.name}
                  </span>
                )}
                {isAdmin && installing && instance.running_task_id ? (
                  <button
                    type="button"
                    onClick={() => onOpenTaskLog(instance.running_task_id!)}
                    className="cursor-pointer"
                  >
                    <Badge variant="secondary" className="gap-1 text-primary">
                      <Spinner className="size-3" />
                      {t('apps.status.busy')}
                    </Badge>
                  </button>
                ) : (
                  <InstanceStatus instance={instance} dot />
                )}
                {(!instance.runner_available || instance.catalog_missing) && (
                  <Badge variant="warning" className="text-xs">
                    {t(
                      !instance.runner_available
                        ? 'apps.status.offlineReadOnly'
                        : 'apps.status.offlineManaged',
                    )}
                  </Badge>
                )}
              </div>

              {isAdmin && !sortMode && (
                <div className="mt-1.5 flex flex-wrap items-center gap-1">
                  {instance.install_dir && (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          onClick={() =>
                            navigate(`/files?path=${encodeURIComponent(instance.install_dir)}`)
                          }
                          className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-primary"
                          aria-label={t('apps.openFolder')}
                        >
                          <FolderOpen className="size-4" />
                        </button>
                      </TooltipTrigger>
                      <TooltipContent>{t('apps.openFolder')}</TooltipContent>
                    </Tooltip>
                  )}

                  {(hasLogs || installing) && (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          onClick={() => {
                            if (installing && instance.running_task_id) {
                              onOpenTaskLog(instance.running_task_id);
                            } else onOpenInstance('logs');
                          }}
                          className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-primary"
                          aria-label={t('apps.openLogs')}
                        >
                          <FileText className="size-4" />
                        </button>
                      </TooltipTrigger>
                      <TooltipContent>{t('apps.openLogs')}</TooltipContent>
                    </Tooltip>
                  )}

                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        onClick={() =>
                          navigate(
                            instance.install_dir
                              ? `/terminal?cwd=${encodeURIComponent(instance.install_dir)}`
                              : '/terminal',
                          )
                        }
                        className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-primary"
                        aria-label={t('apps.openTerminal')}
                      >
                        <Terminal className="size-4" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent>{t('apps.openTerminal')}</TooltipContent>
                  </Tooltip>
                </div>
              )}
            </div>
          </div>

          {sortMode && (
            <div className="flex shrink-0 items-center gap-1">
              <GripVertical weight="regular" className="mr-1 size-4 text-muted-foreground" />
              <Button
                variant="outline"
                size="icon-sm"
                onClick={() => onMove(-1)}
                disabled={index <= 0}
                aria-label={t('common.moveLeft')}
                title={t('common.moveLeft')}
              >
                <ArrowLeft weight="regular" className="size-3.5" />
              </Button>
              <Button
                variant="outline"
                size="icon-sm"
                onClick={() => onMove(1)}
                disabled={index >= total - 1}
                aria-label={t('common.moveRight')}
                title={t('common.moveRight')}
              >
                <ArrowRight weight="regular" className="size-3.5" />
              </Button>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="inline-flex items-center rounded-md border border-border/80 bg-muted/45 px-2 py-0.5 font-medium text-foreground tabular-nums">
            {instanceVersionLabel(instance, t)}
          </span>
          {deployLabel && (
            <span className="inline-flex items-center rounded-md border border-border/80 bg-muted/45 px-2 py-0.5 text-subtle-foreground">
              {deployLabel}
            </span>
          )}
          {instance.port && (
            <span className="inline-flex items-center rounded-md border border-border/80 bg-muted/45 px-2 py-0.5 font-mono text-foreground tabular-nums">
              :{instance.port}
            </span>
          )}
          {accessUrl && (
            <a
              href={accessUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-md border border-border-strong bg-card px-2 py-0.5 font-medium text-foreground transition-colors hover:border-primary/45 hover:text-primary"
            >
              {t('apps.openWebUI')}
              <ExternalLink className="size-3" />
            </a>
          )}
          {instance.installed_at ? (
            <span className="ml-auto text-xs text-muted-foreground tabular-nums">
              {formatTimestamp(instance.installed_at)}
            </span>
          ) : null}
        </div>
      </div>

      {!sortMode && (primaryMode || quickService || showUpgradePill || hasAnyOverflow) && (
        <div className="mt-4 flex items-center gap-2 border-t border-border/80 pt-3.5">
          {primaryMode === 'settings' && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabledAll}
              onClick={() => onOpenInstance('status')}
            >
              <Settings2 className="size-3.5" />
              {t('apps.settings')}
            </Button>
          )}

          {primaryMode === 'params' && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabledAll}
              onClick={onOpenParams}
            >
              <SlidersHorizontal className="size-3.5" />
              {t('apps.params')}
            </Button>
          )}

          {primaryMode === 'manage' && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabledAll}
              onClick={() => onOpenInstance('status')}
            >
              <Settings2 className="size-3.5" />
              {t(
                canManageRecipe(instance) && !instance.runner_available
                  ? 'apps.recipe'
                  : 'apps.manage',
              )}
            </Button>
          )}

          {quickService === 'restart' && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={serviceDisabled}
              onClick={() => onQuickOperate('restart')}
            >
              <RotateCw className="size-3.5" />
              {t('apps.restart')}
            </Button>
          )}

          {quickService === 'start' && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={serviceDisabled}
              onClick={() => onQuickOperate('start')}
            >
              <Play className="size-3.5 text-success" />
              {t('apps.start')}
            </Button>
          )}

          {showUpgradePill && instance.update && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabledAll}
              className="border-primary/40 text-primary hover:border-primary/60 hover:bg-primary/5 hover:text-primary"
              onClick={onOpenUpgrade}
            >
              <ArrowUp className="size-3.5" />
              {t('apps.upgrade')}
              <span className="font-mono text-xs tabular-nums">{instance.update.version}</span>
            </Button>
          )}

          {hasAnyOverflow && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="ml-auto"
                  aria-label={t('common.actions')}
                  title={t('common.actions')}
                >
                  <DotsThree weight="bold" className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-40">
                {showOverflowManage && (
                  <DropdownMenuItem
                    disabled={disabledAll}
                    onSelect={() => onOpenInstance('status')}
                  >
                    <Settings2 className="size-4" />
                    {t('apps.manage')}
                  </DropdownMenuItem>
                )}
                {showOverflowParams && (
                  <DropdownMenuItem disabled={disabledAll} onSelect={onOpenParams}>
                    <SlidersHorizontal className="size-4" />
                    {t('apps.params')}
                  </DropdownMenuItem>
                )}
                {hasConfigGroup && (hasLifecycleGroup || showOverflowVersion) && (
                  <DropdownMenuSeparator />
                )}
                {showOverflowStart && (
                  <DropdownMenuItem
                    disabled={serviceDisabled || running}
                    onSelect={() => onQuickOperate('start')}
                  >
                    <Play className="size-4 text-success" />
                    {t('apps.start')}
                  </DropdownMenuItem>
                )}
                {showOverflowRestart && (
                  <DropdownMenuItem
                    disabled={serviceDisabled}
                    onSelect={() => onQuickOperate('restart')}
                  >
                    <RotateCw className="size-4" />
                    {t('apps.restart')}
                  </DropdownMenuItem>
                )}
                {showOverflowReload && (
                  <DropdownMenuItem
                    disabled={serviceDisabled || !running}
                    onSelect={() => onQuickOperate('reload')}
                  >
                    <RefreshCw className="size-4" />
                    {t('apps.reload')}
                  </DropdownMenuItem>
                )}
                {showOverflowStop && (
                  <DropdownMenuItem
                    disabled={serviceDisabled || !running}
                    onSelect={() => onQuickOperate('stop')}
                  >
                    <Square className="size-4 text-destructive" />
                    {t('apps.stop')}
                  </DropdownMenuItem>
                )}
                {showOverflowRebuild && (
                  <DropdownMenuItem
                    disabled={disabledAll}
                    onSelect={() => onQuickOperate('rebuild')}
                  >
                    <Wrench className="size-4" />
                    {t('apps.rebuild')}
                  </DropdownMenuItem>
                )}
                {showOverflowVersion && versionAction && (
                  <>
                    {hasLifecycleGroup && <DropdownMenuSeparator />}
                    <DropdownMenuItem disabled={disabledAll} onSelect={onOpenUpgrade}>
                      <ArrowUp className="size-4" />
                      {t(versionAction)}
                    </DropdownMenuItem>
                  </>
                )}
                {showOverflowUninstall && (
                  <>
                    {(hasConfigGroup || hasLifecycleGroup || showOverflowVersion) && (
                      <DropdownMenuSeparator />
                    )}
                    <DropdownMenuItem
                      variant="destructive"
                      disabled={disabledAll}
                      onSelect={onOpenUninstall}
                    >
                      <Trash2 className="size-4" />
                      {t('apps.uninstall')}
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      )}
    </Card>
  );
}
