import { InstanceStatus } from './instance-status';
import {
  ArrowLeft,
  ArrowRight,
  ArrowSquareOut as ExternalLink,
  FileText,
  FolderOpen,
  DotsSixVertical as GripVertical,
  SlidersHorizontal as Settings2,
  SlidersHorizontal,
  Storefront as Store,
  TerminalWindow as Terminal,
} from '@phosphor-icons/react';
import { useNavigate } from 'react-router';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useI18n } from '@/hooks/use-i18n';
import { apiUrl } from '@/lib/api';
import { isContainerApp, type HostLimits, type InstalledAppInstance } from '@/lib/app-catalog';
import { formatTimestamp } from '@/lib/format';
import type { MessageKey } from '@/lib/i18n';
import { cn } from '@/lib/utils';

const DEPLOY_KEYS: Record<string, MessageKey> = {
  standalone: 'apps.deploy.standalone',
  system: 'apps.deploy.system',
  container: 'apps.deploy.container',
};

const PILL_BTN_BASE =
  'inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-full border border-border bg-card px-3.5 text-[13px] font-medium text-foreground transition-colors hover:border-border-strong hover:bg-muted/60 disabled:pointer-events-none disabled:border-border/60 disabled:bg-muted/70 disabled:text-muted-foreground/60';

const PILL_BTN_PRIMARY =
  'inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-full border border-border-strong bg-card px-3.5 text-[13px] font-semibold text-foreground shadow-[0_1px_1px_rgba(16,18,24,0.04)] transition-colors hover:border-foreground/40 hover:bg-muted/70 disabled:pointer-events-none disabled:opacity-50 dark:shadow-none';

const PILL_BTN_DANGER =
  'inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-full border border-border bg-card px-3.5 text-[13px] font-medium text-foreground transition-colors hover:border-destructive/45 hover:text-destructive disabled:pointer-events-none disabled:opacity-50';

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
  onOpenWorkbench: (
    initialTab?: 'status' | 'tune' | 'config' | 'extensions' | 'tools' | 'logs',
  ) => void;
  onOpenManage: (initialTab?: 'status' | 'tools' | 'logs' | 'readme') => void;
  onOpenUpgrade: () => void;
  onOpenUninstall: () => void;
  onOpenTaskLog: (taskId: number) => void;
  onQuickOperate: (action: 'start' | 'stop' | 'restart' | 'reload' | 'rebuild') => void;
}

/**
 * Multi-Instance Installed Application Card:
 * - Spacious 13px–16px typography (zero cramped 11px micro-text).
 * - Uniform rounded-full 32px pill action buttons inspired by 1Panel's clean rhythm
 *   with Armilore Cobalt Blue accents and zero layout shift between Start/Stop states.
 */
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
  onOpenWorkbench,
  onOpenManage,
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
    instance.runner_available !== false && instance.actions.some((a) => a.id === id);
  const hasStart = hasAction('start');
  const hasStop = hasAction('stop');
  const hasRestart = hasAction('restart');
  const hasReload = hasAction('reload');
  const hasUpgrade = !instance.catalog_missing && hasAction('upgrade');
  const hasUninstall = hasAction('uninstall');
  const hasLogs = hasAction('logs') || instance.deep_manage;
  const hasParams =
    containerMode ||
    (!instance.deep_manage &&
      (instance.actions.find((a) => a.id === 'install')?.fields?.length ?? 0) > 0);

  const accessUrl =
    instance.web_ui ||
    (instance.port && hostLimits?.host_ip ? `http://${hostLimits.host_ip}:${instance.port}` : '');
  const deployLabel = instance.build_method
    ? t(instance.build_method === 'source' ? 'apps.deploy.source' : 'apps.deploy.prebuilt')
    : DEPLOY_KEYS[instance.deployment]
      ? t(DEPLOY_KEYS[instance.deployment])
      : instance.deployment;
  const showInstanceSlug = Boolean(
    instance.name &&
    instance.name !== instance.package &&
    instance.name !== `${instance.package}-${instance.version}`,
  );

  const disabledAll = !isAdmin || installing || busy;
  const serviceDisabled = installing || busy || !instance.can_operate;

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
        'flex flex-col justify-between p-5 transition-[border-color,background-color,box-shadow] duration-150 hover:border-primary/45 hover:bg-muted/25 hover:ring-2 hover:ring-primary/10',
        sortMode && 'cursor-grab border-dashed hover:border-primary',
        focused && 'border-primary ring-2 ring-primary/25',
      )}
    >
      <div className="space-y-3.5">
        {/* Header Row */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3.5">
            <button
              type="button"
              onClick={onOpenDetail}
              className="flex size-14 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-[13px] bg-muted/65 p-1.5 dark:bg-white/94"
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
                    if (instance.deep_manage) onOpenWorkbench('status');
                    else onOpenDetail();
                  }}
                  className="cursor-pointer truncate text-[16px] font-semibold tracking-tight text-foreground hover:text-primary"
                >
                  {instance.app_name}
                </button>
                {showInstanceSlug && (
                  <span className="truncate rounded-md bg-muted px-2 py-0.5 font-mono text-xs text-subtle-foreground">
                    {instance.name}
                  </span>
                )}
                {installing && instance.running_task_id ? (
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
                {instance.adopted && (
                  <Badge variant="outline" title={instance.service_unit}>
                    {t('sysx.adopted')}
                  </Badge>
                )}
                {!instance.adopted && instance.catalog_missing && (
                  <Badge variant="warning" className="text-[11px]">
                    {t(
                      instance.runner_available === false
                        ? 'apps.status.offlineReadOnly'
                        : 'apps.status.offlineManaged',
                    )}
                  </Badge>
                )}
              </div>

              {/* Quick Icon Strip */}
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
                          } else if (instance.deep_manage) {
                            onOpenWorkbench('logs');
                          } else {
                            onOpenManage('logs');
                          }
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
                      onClick={() => navigate('/terminal')}
                      className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-primary"
                      aria-label={t('apps.openTerminal')}
                    >
                      <Terminal className="size-4" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>{t('apps.openTerminal')}</TooltipContent>
                </Tooltip>
              </div>
            </div>
          </div>

          {/* Right corner: Sort Handle (only in Sort Mode) */}
          {sortMode && (
            <div className="flex shrink-0 items-center gap-1">
              <GripVertical weight="regular" className="mr-1 size-4 text-muted-foreground" />
              <Button
                variant="outline"
                size="icon-sm"
                onClick={() => onMove(-1)}
                disabled={index <= 0}
                aria-label="Move left"
              >
                <ArrowLeft weight="regular" className="size-3.5" />
              </Button>
              <Button
                variant="outline"
                size="icon-sm"
                onClick={() => onMove(1)}
                disabled={index >= total - 1}
                aria-label="Move right"
              >
                <ArrowRight weight="regular" className="size-3.5" />
              </Button>
            </div>
          )}
        </div>

        {/* Info Pills Strip */}
        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          <span className="inline-flex items-center rounded-md border border-border bg-muted/50 px-2.5 py-0.5 font-mono text-xs text-foreground tabular-nums">
            {t('apps.version')}:{' '}
            {instance.version ? `v${instance.version}` : t('apps.unknownVersion')}
          </span>
          {deployLabel && (
            <span className="inline-flex items-center rounded-md border border-border bg-muted/50 px-2.5 py-0.5 text-xs text-subtle-foreground">
              {deployLabel}
            </span>
          )}
          {instance.port && (
            <span className="inline-flex items-center rounded-md border border-border bg-muted/50 px-2.5 py-0.5 font-mono text-xs text-foreground tabular-nums">
              {t('apps.port')}: {instance.port}
            </span>
          )}
          {accessUrl && (
            <a
              href={accessUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-md border border-border-strong bg-card px-2.5 py-0.5 text-xs font-medium text-foreground transition-colors hover:border-foreground/40 hover:bg-muted/60"
            >
              {t('apps.openWebUI')}
              <ExternalLink className="size-3" />
            </a>
          )}
          {instance.installed_at ? (
            <span className="ml-auto font-mono text-xs text-muted-foreground tabular-nums">
              {formatTimestamp(instance.installed_at)}
            </span>
          ) : null}
        </div>
      </div>

      {/* Bottom Action Bar — Crisp 32px rounded-full pill buttons (zero layout shift) */}
      {!sortMode && (
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-border/80 pt-3.5">
          {instance.deep_manage ? (
            <button
              type="button"
              disabled={disabledAll}
              className={PILL_BTN_PRIMARY}
              onClick={() => onOpenWorkbench('status')}
            >
              <Settings2 className="size-3.5" />
              {t('apps.settings')}
            </button>
          ) : (
            <>
              {containerMode && (
                <button
                  type="button"
                  disabled={disabledAll}
                  className={PILL_BTN_BASE}
                  onClick={() => onQuickOperate('rebuild')}
                >
                  {t('apps.rebuild')}
                </button>
              )}
              {!containerMode && (
                <button
                  type="button"
                  disabled={disabledAll}
                  className={PILL_BTN_PRIMARY}
                  onClick={() => onOpenManage('status')}
                >
                  {t('apps.manage')}
                </button>
              )}
            </>
          )}

          {hasRestart && (
            <button
              type="button"
              disabled={serviceDisabled}
              className={PILL_BTN_BASE}
              onClick={() => onQuickOperate('restart')}
            >
              {t('apps.restart')}
            </button>
          )}

          {!containerMode && hasReload && (
            <button
              type="button"
              disabled={serviceDisabled || !running}
              className={PILL_BTN_BASE}
              onClick={() => onQuickOperate('reload')}
            >
              {t('apps.reload')}
            </button>
          )}

          {hasStart && (
            <button
              type="button"
              disabled={serviceDisabled || running}
              className={PILL_BTN_BASE}
              onClick={() => onQuickOperate('start')}
            >
              {t('apps.start')}
            </button>
          )}

          {hasStop && (
            <button
              type="button"
              disabled={serviceDisabled || !running}
              className={PILL_BTN_BASE}
              onClick={() => onQuickOperate('stop')}
            >
              {t('apps.stop')}
            </button>
          )}

          {hasUpgrade && (
            <button
              type="button"
              disabled={disabledAll}
              className={PILL_BTN_BASE}
              onClick={onOpenUpgrade}
            >
              {t('apps.upgrade')}
            </button>
          )}

          {hasUninstall && (
            <button
              type="button"
              disabled={disabledAll}
              className={PILL_BTN_DANGER}
              onClick={onOpenUninstall}
            >
              {t('apps.uninstall')}
            </button>
          )}

          {hasParams && (
            <button
              type="button"
              disabled={disabledAll}
              className={PILL_BTN_PRIMARY}
              onClick={onOpenParams}
            >
              <SlidersHorizontal className="size-3.5" />
              {t('apps.params')}
            </button>
          )}
        </div>
      )}
    </Card>
  );
}
