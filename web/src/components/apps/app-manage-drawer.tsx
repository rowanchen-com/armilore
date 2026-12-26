import { packageForInstance } from '@/lib/app-catalog';
import { InstanceStatus } from './instance-status';
import { useEffect, useId, useMemo, useRef, useState, type SubmitEvent } from 'react';
import {
  ArrowLeft,
  CaretRight as ChevronRight,
  FolderOpen,
  House as Home,
  Play,
  ArrowsClockwise as RefreshCw,
  ArrowClockwise as RotateCw,
  SlidersHorizontal,
  Stop as Square,
  Storefront as Store,
  Trash as Trash2,
} from '@phosphor-icons/react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';

import { ManifestFields } from '@/components/apps/manifest-fields';
import { CopyButton } from '@/components/copy-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Sheet, SheetBody, SheetContent, SheetFooter, SheetHeader } from '@/components/ui/sheet';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/hooks/use-auth';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, apiUrl, errorMessage } from '@/lib/api';
import {
  buildInitialFieldValues,
  isContainerApp,
  pickLocalized,
  resolveMountPath,
  waitForTaskWithOutput,
  type AppAction,
  type AppDetail,
  type AppPackage,
  type HostLimits,
  type InstalledAppInstance,
} from '@/lib/app-catalog';
import { formatTimestamp } from '@/lib/format';
import type { MessageKey } from '@/lib/i18n';
import { cn } from '@/lib/utils';

const SERVICE_ACTION_IDS = ['start', 'reload', 'restart', 'stop', 'rebuild'] as const;

const DEPLOY_KEYS: Record<string, MessageKey> = {
  standalone: 'apps.deploy.standalone',
  system: 'apps.deploy.system',
  container: 'apps.deploy.container',
};

type ManageTab = 'status' | 'tools' | 'logs' | 'readme';

interface AppManageDrawerProps {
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

/**
 * Multi-instance Application Management Hub Drawer (for Container apps & standard Native tools
 * like Docker, Certbot, UFW, iptables, Go, Node.js, Python 3).
 * Deep-managed software (Nginx, PHP, MySQL, MariaDB, PostgreSQL, Redis) opens `NativeAppWorkbench`.
 */
export function AppManageDrawer(props: AppManageDrawerProps) {
  const pkg = useMemo(
    () => packageForInstance(props.instance, props.pkg),
    [props.instance, props.pkg],
  );
  if (!props.instance || !pkg) return null;
  return (
    <AppManageDrawerBody
      key={`${props.instance.install_id}:${props.initialTab ?? 'status'}`}
      {...props}
      instance={props.instance}
      pkg={pkg}
    />
  );
}

function AppManageDrawerBody({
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
}: Omit<AppManageDrawerProps, 'instance' | 'pkg'> & {
  instance: InstalledAppInstance;
  pkg: AppPackage;
}) {
  const { locale, t } = useI18n();
  const { isAdmin } = useAuth();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const aliveRef = useRef(true);
  const subFormId = useId();

  const [tab, setTab] = useState<ManageTab>(initialTab);
  const [selectedAction, setSelectedAction] = useState<AppAction | null>(null);
  const [formValues, setFormValues] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const [runningActionId, setRunningActionId] = useState<string | null>(null);
  const [inlineOutput, setInlineOutput] = useState('');
  const [logContent, setLogContent] = useState('');
  const [logLoading, setLogLoading] = useState(false);
  const [readme, setReadme] = useState('');

  const busy = runningActionId !== null;
  const containerMode = isContainerApp(instance);
  const displayName =
    instance.name && instance.name !== instance.package
      ? `${instance.app_name} (${instance.name})`
      : instance.app_name;

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (tab !== 'readme' || readme) return;
    let active = true;
    api
      .get<AppDetail>(`/apps/${instance.package}/detail?locale=${encodeURIComponent(locale)}`, true)
      .then((res) => {
        if (active) setReadme(res.readme || '');
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [tab, readme, instance.package, locale]);

  const serviceActions = useMemo(() => {
    const found: AppAction[] = [];
    for (const id of SERVICE_ACTION_IDS) {
      const act = instance.actions.find((a) => a.id === id);
      if (act) found.push(act);
    }
    if (containerMode && !found.some((a) => a.id === 'rebuild')) {
      found.push({
        id: 'rebuild',
        destructive: true,
        label: { 'zh-CN': t('apps.rebuild'), 'zh-TW': t('apps.rebuild'), en: 'Rebuild' },
      });
    }
    return found;
  }, [instance.actions, containerMode, t]);

  const toolActions = useMemo(
    () =>
      instance.actions.filter(
        (a) =>
          (a.id !== 'install' || Boolean(a.resource)) &&
          a.id !== 'upgrade' &&
          a.id !== 'uninstall' &&
          a.id !== 'logs' &&
          !(SERVICE_ACTION_IDS as readonly string[]).includes(a.id),
      ),
    [instance.actions],
  );

  const hasLogsAction = useMemo(
    () => instance.actions.some((a) => a.id === 'logs'),
    [instance.actions],
  );
  const hasUpgrade = useMemo(
    () => instance.actions.some((a) => a.id === 'upgrade'),
    [instance.actions],
  );
  const hasUninstall = useMemo(
    () => instance.actions.some((a) => a.id === 'uninstall'),
    [instance.actions],
  );

  function actionLabel(act: AppAction) {
    return pickLocalized(act.label, locale, act.id);
  }

  async function runAction(act: AppAction, params?: Record<string, string>) {
    if (!isAdmin || busy) return;
    setRunningActionId(act.id);
    setFormError('');
    setInlineOutput('');
    try {
      const queued = await api.post<{ id: number; status: string }>(
        `/apps/installed/${instance.install_id}/operate`,
        {
          action: act.id,
          params: params && Object.keys(params).length > 0 ? params : undefined,
        },
      );
      if (!aliveRef.current) return;
      const result = await waitForTaskWithOutput(
        queued.id,
        () => !aliveRef.current,
        (out) => {
          if (aliveRef.current) setInlineOutput(out);
        },
      );
      if (!aliveRef.current || result.outcome === 'cancelled') return;
      if (result.output) setInlineOutput(result.output);
      if (result.outcome === 'success') {
        toast.success(t('apps.actionSuccess'));
        await onUpdated();
        if (aliveRef.current) setSelectedAction(null);
      } else {
        toast.error(t('apps.actionFailed'));
      }
    } catch (err) {
      if (aliveRef.current) toast.error(errorMessage(err));
    } finally {
      if (aliveRef.current) setRunningActionId(null);
    }
  }

  async function handleActionClick(act: AppAction) {
    if (!isAdmin || busy) return;
    if ((act.fields?.length ?? 0) > 0) {
      const values = buildInitialFieldValues(pkg, act);
      if ('version' in values && (act.id !== 'upgrade' || act.resource === 'version')) {
        values.version = instance.version;
      }
      setFormValues(values);
      setFormError('');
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

  async function handleSubFormSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selectedAction || !isAdmin || busy) return;
    const fields = selectedAction.fields ?? [];
    const missing = fields.filter((f) => f.required && !(formValues[f.key] ?? '').trim());
    if (missing.length > 0) {
      const names = missing.map((f) => pickLocalized(f.label, locale, f.key));
      setFormError(t('apps.requiredFields', { fields: names.join(', ') }));
      return;
    }
    if (selectedAction.destructive) {
      const label = actionLabel(selectedAction);
      const ok = await confirm({
        title: t('apps.confirmTitle', { action: label, app: displayName }),
        description: t('apps.confirmDestructive'),
        confirmText: label,
        destructive: true,
      });
      if (!ok) return;
    }
    const params: Record<string, string> = {};
    for (const f of fields) params[f.key] = formValues[f.key] ?? '';
    await runAction(selectedAction, params);
  }

  async function fetchRuntimeLogs() {
    if (!isAdmin || logLoading || !hasLogsAction) return;
    const logsAct = instance.actions.find((a) => a.id === 'logs');
    if (!logsAct) return;
    const params: Record<string, string> = {};
    for (const f of logsAct.fields ?? []) {
      params[f.key] = f.key === 'version' ? instance.version : f.default || '';
    }
    setLogLoading(true);
    try {
      const queued = await api.post<{ id: number; status: string }>(
        `/apps/installed/${instance.install_id}/operate`,
        {
          action: 'logs',
          params: Object.keys(params).length > 0 ? params : undefined,
        },
      );
      const result = await waitForTaskWithOutput(
        queued.id,
        () => !aliveRef.current,
        (out) => {
          if (aliveRef.current) setLogContent(out);
        },
      );
      if (aliveRef.current && result.output) setLogContent(result.output);
    } catch (err) {
      if (aliveRef.current) toast.error(errorMessage(err));
    } finally {
      if (aliveRef.current) setLogLoading(false);
    }
  }

  const serviceIcon = (id: string) => {
    if (id === 'start') return <Play className="size-3.5 text-success" />;
    if (id === 'reload') return <RefreshCw weight="regular" className="size-3.5 text-primary" />;
    if (id === 'restart' || id === 'rebuild')
      return <RotateCw weight="regular" className="size-3.5 text-warning" />;
    return <Square className="size-3 text-destructive" />;
  };

  const statusBadge = <InstanceStatus instance={instance} />;

  return (
    <Sheet open onOpenChange={(open) => !open && !busy && onClose()}>
      <SheetContent size="xl">
        <SheetHeader
          backLabel={t('apps.back')}
          title={t('apps.manageModalTitle', { app: displayName })}
          onBack={onClose}
          disabled={busy}
          extra={
            <div className="flex items-center gap-1.5">
              {statusBadge}
              <Badge variant="secondary" className="font-mono">
                {instance.version ? `v${instance.version}` : t('apps.unknownVersion')}
              </Badge>
            </div>
          }
        />

        <div className="shrink-0 border-b border-border bg-popover px-6 py-2.5">
          <Tabs
            value={tab}
            onValueChange={(v) => {
              const next = v as ManageTab;
              setTab(next);
              setSelectedAction(null);
              if (
                next === 'logs' &&
                !logContent &&
                hasLogsAction &&
                !busy &&
                !instance.running_task_id
              ) {
                void fetchRuntimeLogs();
              }
            }}
          >
            <TabsList>
              <TabsTrigger value="status">{t('apps.tab.status')}</TabsTrigger>
              {toolActions.length > 0 && (
                <TabsTrigger value="tools">{t('apps.tab.tools')}</TabsTrigger>
              )}
              {hasLogsAction && <TabsTrigger value="logs">{t('apps.tab.logs')}</TabsTrigger>}
              <TabsTrigger value="readme">{t('apps.tab.readme')}</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        <SheetBody className="space-y-5">
          {tab === 'status' && (
            <>
              <div className="flex items-center gap-3.5 rounded-[10px] border border-border bg-muted/35 p-4">
                {instance.has_logo ? (
                  <div className="flex size-14 shrink-0 items-center justify-center rounded-[12px] bg-card p-1.5 dark:bg-white/94">
                    <img
                      src={apiUrl(`/apps/${instance.package}/logo?v=2`)}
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
                    <span className="font-semibold text-foreground">{displayName}</span>
                    {instance.deployment && (
                      <Badge variant="secondary">
                        {instance.build_method
                          ? t(
                              instance.build_method === 'source'
                                ? 'apps.deploy.source'
                                : 'apps.deploy.prebuilt',
                            )
                          : DEPLOY_KEYS[instance.deployment]
                            ? t(DEPLOY_KEYS[instance.deployment])
                            : instance.deployment}
                      </Badge>
                    )}
                    {instance.port && (
                      <Badge variant="secondary" className="font-mono">
                        {t('apps.port')}: {instance.port}
                      </Badge>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {pickLocalized(instance.description, locale, instance.package)}
                  </p>
                  {instance.installed_at ? (
                    <div className="font-mono text-2xs text-muted-foreground tabular-nums">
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
                  <div className="text-xs font-medium text-muted-foreground">
                    {t('apps.mounts')}
                  </div>
                  <div className="divide-y divide-border rounded-[10px] border border-border bg-card">
                    {instance.mounts.map((m) => {
                      const resolved = resolveMountPath(m.host, hostLimits?.root_dir);
                      return (
                        <div
                          key={m.host}
                          className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="truncate font-mono text-foreground">{resolved}</div>
                            {m.description && (
                              <div className="text-2xs text-muted-foreground">
                                {pickLocalized(m.description, locale, '')}
                              </div>
                            )}
                          </div>
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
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
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>{t('apps.output')}</span>
                    <CopyButton
                      text={inlineOutput}
                      variant="ghost"
                      size="icon-xs"
                      className="text-muted-foreground"
                    />
                  </div>
                  <pre className="max-h-[220px] overflow-auto rounded-[8px] border border-border bg-muted p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground tabular-nums">
                    {inlineOutput}
                  </pre>
                </div>
              )}
            </>
          )}

          {tab === 'tools' && (
            <>
              {selectedAction ? (
                <form
                  id={subFormId}
                  onSubmit={(e) => void handleSubFormSubmit(e)}
                  noValidate
                  className="space-y-4"
                >
                  <div className="flex items-center gap-2 border-b border-border pb-3">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() => {
                        setSelectedAction(null);
                        setFormError('');
                      }}
                    >
                      <ArrowLeft weight="regular" className="size-3.5" />
                      {t('apps.back')}
                    </Button>
                    <span className="text-sm font-semibold text-foreground">
                      {actionLabel(selectedAction)}
                    </span>
                  </div>

                  <ManifestFields
                    app={pkg}
                    fields={selectedAction.fields ?? []}
                    values={formValues}
                    onChange={(k, v) => {
                      setFormValues((prev) => ({ ...prev, [k]: v }));
                      setFormError('');
                    }}
                    disabled={busy}
                  />

                  {formError && (
                    <Alert variant="destructive">
                      <AlertDescription>{formError}</AlertDescription>
                    </Alert>
                  )}

                  <div className="flex justify-end gap-2 pt-2">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={busy}
                      onClick={() => setSelectedAction(null)}
                    >
                      {t('common.cancel')}
                    </Button>
                    <Button
                      type="submit"
                      variant={selectedAction.destructive ? 'destructive' : 'default'}
                      disabled={!isAdmin || busy}
                    >
                      {busy && <Spinner />}
                      {busy ? t('apps.actionRunning') : t('apps.actionRun')}
                    </Button>
                  </div>
                </form>
              ) : (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {toolActions.map((act) => (
                    <button
                      key={act.id}
                      type="button"
                      disabled={!isAdmin || busy}
                      onClick={() => void handleActionClick(act)}
                      className={cn(
                        'flex cursor-pointer items-center justify-between rounded-[8px] border border-border bg-card px-3.5 py-2.5 text-left text-xs font-medium text-foreground transition-colors hover:border-primary/45 hover:bg-muted/40 disabled:pointer-events-none disabled:opacity-50',
                        act.destructive && 'text-destructive hover:border-destructive/45',
                      )}
                    >
                      <span className="truncate">{actionLabel(act)}</span>
                      {runningActionId === act.id ? (
                        <Spinner className="size-3.5 shrink-0" />
                      ) : (
                        <ChevronRight
                          weight="bold"
                          className="size-3.5 shrink-0 text-muted-foreground"
                        />
                      )}
                    </button>
                  ))}
                </div>
              )}

              {inlineOutput && (
                <div className="space-y-1.5 pt-2">
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>{t('apps.output')}</span>
                    <CopyButton
                      text={inlineOutput}
                      variant="ghost"
                      size="icon-xs"
                      className="text-muted-foreground"
                    />
                  </div>
                  <pre className="max-h-[260px] overflow-auto rounded-[8px] border border-border bg-muted p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground tabular-nums">
                    {inlineOutput}
                  </pre>
                </div>
              )}
            </>
          )}

          {tab === 'logs' && (
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!isAdmin || logLoading}
                  onClick={() => void fetchRuntimeLogs()}
                >
                  {logLoading ? (
                    <Spinner className="size-3.5" />
                  ) : (
                    <RefreshCw weight="regular" className="size-3.5" />
                  )}
                  {t('apps.refreshLogs')}
                </Button>
                {logContent && (
                  <CopyButton text={logContent} variant="outline" size="xs" showLabel />
                )}
              </div>
              <pre className="max-h-[520px] min-h-[340px] overflow-auto rounded-[8px] border border-border bg-muted p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground tabular-nums">
                {logContent || (logLoading ? t('apps.actionRunning') : t('tasks.noOutput'))}
              </pre>
            </div>
          )}

          {tab === 'readme' && (
            <div className="rounded-[10px] border border-border bg-card p-4 text-sm leading-relaxed whitespace-pre-wrap text-subtle-foreground">
              {readme || t('apps.noReadme')}
            </div>
          )}
        </SheetBody>

        <SheetFooter className="justify-between sm:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            {onOpenParams && (
              <Button
                type="button"
                variant="outline"
                size="sm"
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
            {hasUpgrade && onOpenUpgrade && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!isAdmin || busy}
                onClick={() => {
                  onClose();
                  onOpenUpgrade(instance);
                }}
              >
                {t('apps.upgrade')}
              </Button>
            )}
            {hasUninstall && onOpenUninstall && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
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
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            {t('common.close')}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
