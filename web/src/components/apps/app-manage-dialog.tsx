import { DialogPresence } from '@/components/ui/dialog';
import {
  canManageRecipe,
  instanceTools,
  installationLabel,
  instanceVersionLabel,
  isContainerApp,
  packageForInstance,
  resolveMountPath,
  instanceVersionAction,
} from '@/lib/apps/instances';
import { InstanceStatus } from './instance-status';
import { DeploymentRebuild } from './deployment-rebuild';
import { useMemo, useState } from 'react';
import { AppReadme } from './app-readme';
import {
  FolderOpen,
  House as Home,
  Play,
  ArrowsClockwise as RefreshCw,
  ArrowClockwise as RotateCw,
  SlidersHorizontal,
  Stop as Square,
  Storefront as Store,
  Terminal,
  Trash as Trash2,
} from '@phosphor-icons/react';
import { useNavigate } from 'react-router';

import { InstanceTools } from './instance-tools';
import { CopyButton } from '@/components/common/copy-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { WorkbenchLogsTab } from './workbench/logs-tab';
import { BackupWorkspace } from '@/components/backups/backup-workspace';
import { canBackUpApp } from '@/components/backups/backup-sources';
import { AppDialog } from '@/components/apps/app-dialog';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/hooks/use-auth';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { AppLogo } from '@/components/apps/app-logo';
import { pickLocalized } from '@/lib/apps/fields';
import { useInstanceAction } from '@/components/apps/use-instance-action';
import { InlineTaskBanner } from '@/components/apps/instance-task';
import { TaskLogView } from '@/components/tasks/task-log-dialog';
import {
  type AppAction,
  type AppPackage,
  type HostLimits,
  type InstalledAppInstance,
} from '@/lib/apps/types';
import { formatTimestamp } from '@/lib/format';

const SERVICE_ACTION_IDS = ['start', 'reload', 'restart', 'stop', 'rebuild'] as const;

type ManageTab = 'status' | 'tools' | 'logs' | 'readme' | 'backups';

interface AppManageDialogProps {
  instance: InstalledAppInstance | null;
  pkg: AppPackage | null;
  hostLimits: HostLimits | null;
  initialTab?: ManageTab;
  onClose: () => void;
  onUpdated: () => Promise<void>;
  onToggleHome?: (inst: InstalledAppInstance, nextHome: boolean) => Promise<void>;
  homePending?: boolean;
  onOpenParams?: (inst: InstalledAppInstance) => void;
  onOpenUpgrade?: (inst: InstalledAppInstance) => void;
  onOpenUninstall?: (inst: InstalledAppInstance) => void;
}

/** Manage an installed app that does not use the native configuration workbench. */
export function AppManageDialog(props: AppManageDialogProps) {
  const pkg = useMemo(
    () => packageForInstance(props.instance, props.pkg),
    [props.instance, props.pkg],
  );
  return (
    <DialogPresence>
      {props.instance && pkg && (
        <AppManageDialogBody
          key={`${props.instance.install_id}:${props.initialTab ?? 'status'}`}
          {...props}
          instance={props.instance}
          pkg={pkg}
        />
      )}
    </DialogPresence>
  );
}

function AppManageDialogBody({
  instance,
  pkg,
  hostLimits,
  initialTab = 'status',
  onClose,
  onUpdated,
  onToggleHome,
  homePending = false,
  onOpenParams,
  onOpenUpgrade,
  onOpenUninstall,
}: Omit<AppManageDialogProps, 'instance' | 'pkg'> & {
  instance: InstalledAppInstance;
  pkg: AppPackage;
}) {
  const { locale, t } = useI18n();
  const { isAdmin } = useAuth();
  const confirm = useConfirm();
  const navigate = useNavigate();

  const [tab, setTab] = useState<ManageTab>(
    initialTab === 'status' && isAdmin && canManageRecipe(instance) && !instance.runner_available
      ? 'tools'
      : initialTab,
  );
  const [selectedAction, setSelectedAction] = useState<AppAction | null>(null);
  const [viewingTaskId, setViewingTaskId] = useState<number | null>(null);
  const {
    run: runAction,
    task,
    dismissTask,
    runningActionId,
    submitting,
    busy: actionBusy,
  } = useInstanceAction(instance, onUpdated, () => setSelectedAction(null));
  const inlineOutput = task?.output ?? '';
  const [rebuilding, setRebuilding] = useState(false);

  const busy = actionBusy;
  const containerMode = isContainerApp(instance);
  const allowBackup = isAdmin && canBackUpApp(instance);
  const displayName =
    instance.name && instance.name !== instance.package
      ? `${instance.app_name} (${instance.name})`
      : instance.app_name;

  const serviceActions = useMemo(() => {
    const found: AppAction[] = [];
    for (const id of SERVICE_ACTION_IDS) {
      const act = instance.actions.find((a) => a.id === id);
      if (act) found.push(act);
    }
    return found;
  }, [instance.actions]);

  const toolActions = instanceTools(instance, SERVICE_ACTION_IDS);

  const hasLogsAction = useMemo(
    () => instance.actions.some((a) => a.id === 'logs'),
    [instance.actions],
  );
  const versionAction = instanceVersionAction(instance);
  const hasUninstall = useMemo(
    () => instance.actions.some((a) => a.id === 'uninstall'),
    [instance.actions],
  );

  function actionLabel(act: AppAction) {
    return pickLocalized(act.label, locale, act.id);
  }

  async function handleActionClick(act: AppAction) {
    if (!isAdmin || busy) return;
    if (containerMode && act.id === 'rebuild') {
      setRebuilding(true);
      return;
    }
    if (act.fields?.length) {
      setSelectedAction(act);
      setTab('tools');
      return;
    }
    if (act.destructive) {
      const label = actionLabel(act);
      const ok = await confirm({
        title: t('apps.confirmTitle', { action: label, app: displayName }),
        description: t('apps.confirmDestructive'),
        confirmText: label,
        destructive: act.id === 'stop' || act.id === 'uninstall',
      });
      if (!ok) return;
    }
    await runAction(act);
  }

  const serviceIcon = (id: string) => {
    if (id === 'start') return <Play className="size-3.5 text-success" />;
    if (id === 'reload') return <RefreshCw weight="regular" className="size-3.5 text-primary" />;
    if (id === 'restart' || id === 'rebuild')
      return <RotateCw weight="regular" className="size-3.5 text-warning" />;
    return <Square className="size-3 text-destructive" />;
  };

  const rebuildView = rebuilding && (
    <DeploymentRebuild
      installId={instance.install_id}
      onUpdated={onUpdated}
      onClose={() => setRebuilding(false)}
      onSettings={
        onOpenParams
          ? () => {
              onClose();
              onOpenParams(instance);
            }
          : undefined
      }
    />
  );
  const statusBadge = <InstanceStatus instance={instance} />;

  const settingsView = !rebuildView && (
    <AppDialog
      onClose={onClose}
      title={displayName}
      busy={submitting}
      wide
      actions={
        <div className="flex flex-wrap items-center gap-1.5">
          {statusBadge}
          <Badge variant="secondary" className="font-mono">
            {instanceVersionLabel(instance, t)}
          </Badge>
        </div>
      }
    >
      {viewingTaskId !== null ? (
        <TaskLogView
          embedded
          taskId={viewingTaskId}
          title={displayName}
          onBack={() => setViewingTaskId(null)}
          onClose={onClose}
          onNavigate={onClose}
          onCompleted={() => void onUpdated()}
        />
      ) : (
        <>
          <div className="shrink-0 border-b border-border/80 bg-muted/30 px-5 py-2.5">
            <Tabs
              value={tab}
              onValueChange={(v) => {
                const next = v as ManageTab;
                setTab(next);
                setSelectedAction(null);
              }}
            >
              <TabsList className="h-auto max-w-full flex-wrap justify-start [&>button]:min-h-8 [&>button]:flex-none">
                <TabsTrigger value="status">{t('apps.tab.status')}</TabsTrigger>
                {(toolActions.length > 0 || (isAdmin && canManageRecipe(instance))) && (
                  <TabsTrigger value="tools">{t('apps.tab.tools')}</TabsTrigger>
                )}
                {allowBackup && <TabsTrigger value="backups">{t('nav.backups')}</TabsTrigger>}
                {hasLogsAction && <TabsTrigger value="logs">{t('apps.tab.logs')}</TabsTrigger>}
                <TabsTrigger value="readme">{t('apps.tab.readme')}</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>

          <InlineTaskBanner
            task={task}
            busy={busy}
            onOpenLog={setViewingTaskId}
            onDismiss={dismissTask}
          />

      <div className="min-h-0 min-w-0 flex-auto space-y-5 overflow-y-auto px-5 py-4 [scrollbar-gutter:stable] sm:px-6">
        {tab === 'status' && (
          <>
            <div className="flex items-center gap-3.5 rounded-[10px] border border-border bg-muted/35 p-4">
              {instance.has_logo ? (
                <div className="flex size-14 shrink-0 items-center justify-center rounded-[12px] bg-card p-1.5 dark:bg-white/94">
                  <AppLogo
                    appId={instance.package}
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
                  <span className="font-semibold text-foreground">{displayName}</span>
                  {instance.deployment && (
                    <Badge variant="secondary">{installationLabel(instance, t)}</Badge>
                  )}
                  {instance.port && (
                    <Badge variant="secondary" className="font-mono">
                      {t('apps.port')}: {instance.port}
                    </Badge>
                  )}
                </div>
                <p className="text-sm text-muted-foreground">
                  {pickLocalized(instance.description, locale, instance.package)}
                </p>
                {instance.installed_at ? (
                  <div className="text-sm text-muted-foreground tabular-nums">
                    {t('apps.installedAt')}: {formatTimestamp(instance.installed_at)}
                  </div>
                ) : null}
              </div>
            </div>

            {onToggleHome && (
              <div className="flex items-center justify-between rounded-[8px] border border-border bg-card px-4 py-3">
                <span className="inline-flex items-center gap-2 text-sm text-foreground">
                  <Home className="size-4 text-muted-foreground" />
                  {t('apps.pinHome')}
                </span>
                <Switch
                  checked={instance.home}
                  disabled={!isAdmin || homePending}
                  onCheckedChange={(v) => void onToggleHome(instance, v)}
                />
              </div>
            )}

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
                      disabled={!isAdmin || busy}
                      onClick={() => void handleActionClick(act)}
                    >
                      {runningActionId === act.id ? <Spinner /> : serviceIcon(act.id)}
                      {actionLabel(act)}
                    </Button>
                  ))}
                </div>
              </div>
            )}

            {instance.mounts && instance.mounts.length > 0 && (
              <div className="space-y-2">
                <div className="text-sm font-medium text-muted-foreground">{t('apps.mounts')}</div>
                <div className="divide-y divide-border rounded-[10px] border border-border bg-card">
                  {instance.mounts.map((m) => {
                    const resolved = resolveMountPath(m.host, hostLimits?.root_dir, instance);
                    return (
                      <div
                        key={m.host}
                        className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-mono text-foreground">{resolved}</div>
                          {m.description && (
                            <div className="text-sm text-muted-foreground">
                              {pickLocalized(m.description, locale, '')}
                            </div>
                          )}
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="default"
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

            {inlineOutput && (
              <div className="overflow-hidden rounded-[10px] border border-border bg-card">
                <div className="flex items-center justify-between gap-2 border-b border-border/80 bg-muted/35 px-3.5 py-2 text-xs">
                  <span className="flex items-center gap-1.5 font-medium text-foreground">
                    <Terminal className="size-3.5 text-muted-foreground" />
                    {t('apps.output')}
                  </span>
                  <div className="flex items-center gap-1">
                    {task && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => setViewingTaskId(task.id)}
                      >
                        {t('tasks.log')}
                      </Button>
                    )}
                    <CopyButton
                      text={inlineOutput}
                      variant="ghost"
                      size="icon-xs"
                      className="text-muted-foreground"
                    />
                  </div>
                </div>
                <pre className="max-h-[220px] overflow-auto bg-muted/20 px-3.5 py-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground tabular-nums">
                  {inlineOutput}
                </pre>
              </div>
            )}
          </>
        )}

        {tab === 'tools' && (
          <InstanceTools
            key={instance.install_id + ':' + (selectedAction?.id ?? '')}
            instance={instance}
            pkg={pkg}
            toolActions={toolActions}
            selectedAction={selectedAction}
            runningActionId={runningActionId}
            busy={busy}
            isAdmin={isAdmin}
            inlineOutput={inlineOutput}
            onActionClick={(act) => void handleActionClick(act)}
            onClearSelection={() => setSelectedAction(null)}
            onUpdated={onUpdated}
            onRun={runAction}
          />
        )}

        {tab === 'backups' && allowBackup && (
          <BackupWorkspace
            fixedApp={instance}
            onLeave={onClose}
            onShowService={() => setTab('status')}
          />
        )}
        {tab === 'logs' && <WorkbenchLogsTab installId={instance.install_id} isAdmin={isAdmin} />}

        {tab === 'readme' && <AppReadme id={instance.package} />}
      </div>

      <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border/80 bg-muted/20 px-5 py-3 sm:px-6">
        <div className="flex flex-wrap items-center gap-2">
          {onOpenParams && (
            <Button
              type="button"
              variant="outline"
              size="default"
              disabled={!isAdmin || busy}
              onClick={() => {
                onClose();
                onOpenParams(instance);
              }}
            >
              <SlidersHorizontal className="size-3.5" />
              {t('apps.params')}
            </Button>
          )}
          {versionAction && onOpenUpgrade && (
            <Button
              type="button"
              variant="outline"
              size="default"
              disabled={!isAdmin || busy}
              onClick={() => {
                onClose();
                onOpenUpgrade(instance);
              }}
            >
              {t(versionAction)}
            </Button>
          )}
          {hasUninstall && onOpenUninstall && (
            <Button
              type="button"
              variant="ghost"
              size="default"
              disabled={!isAdmin || busy}
              className="text-destructive hover:bg-destructive/10 hover:text-destructive"
              onClick={() => {
                onClose();
                onOpenUninstall(instance);
              }}
            >
              <Trash2 className="size-3.5" />
              {t('apps.uninstall')}
            </Button>
          )}
        </div>
        <Button type="button" variant="outline" disabled={submitting} onClick={onClose}>
          {t('common.close')}
        </Button>
      </footer>
        </>
      )}
    </AppDialog>
  );
  return (
    <>
      <DialogPresence>{settingsView}</DialogPresence>
      <DialogPresence>{rebuildView}</DialogPresence>
    </>
  );
}
