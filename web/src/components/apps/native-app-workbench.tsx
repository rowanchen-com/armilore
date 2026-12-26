import { useCallback, useEffect, useMemo, useRef, useState, type SubmitEvent } from 'react';
import { Trash as Trash2 } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Sheet, SheetBody, SheetContent, SheetFooter, SheetHeader } from '@/components/ui/sheet';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/hooks/use-auth';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import {
  buildInitialFieldValues,
  packageForInstance,
  pickLocalized,
  waitForTaskWithOutput,
  type AppAction,
  type AppPackage,
  type HostLimits,
  type InstalledAppInstance,
  type NativeAppProfile,
} from '@/lib/app-catalog';
import {
  mysqlPreset,
  nginxPreset,
  phpPreset,
  postgresqlPreset,
  redisPreset,
} from '@/lib/tune-presets';
import { InstanceStatus } from './instance-status';
import { WorkbenchConfigTab } from './workbench/config-tab';
import { WorkbenchExtensionsTab } from './workbench/extensions-tab';
import { WorkbenchLogsTab } from './workbench/logs-tab';
import { WorkbenchStatusTab } from './workbench/status-tab';
import { WorkbenchToolsTab } from './workbench/tools-tab';
import { SERVICE_ACTION_IDS, getTuneSchema, type WorkbenchTab } from './workbench/tune-schemas';
import { WorkbenchTuneTab } from './workbench/tune-tab';

const moduleLabels = {
  opcache: 'phpModule.opcache',
  pdo_mysql: 'phpModule.pdo_mysql',
  pdo_pgsql: 'phpModule.pdo_pgsql',
  gd: 'phpModule.gd',
  intl: 'phpModule.intl',
  mbstring: 'phpModule.mbstring',
  sodium: 'phpModule.sodium',
  redis: 'phpModule.redis',
  apcu: 'phpModule.apcu',
  imagick: 'phpModule.imagick',
  swoole: 'phpModule.swoole',
  igbinary: 'phpModule.igbinary',
  memcached: 'phpModule.memcached',
  mongodb: 'phpModule.mongodb',
  xdebug: 'phpModule.xdebug',
  yaml: 'phpModule.yaml',
} as const;

interface NativeAppWorkbenchProps {
  instances: InstalledAppInstance[];
  instance: InstalledAppInstance | null;
  pkg: AppPackage | null;
  hostLimits: HostLimits | null;
  initialTab?: WorkbenchTab;
  onClose: () => void;
  onUpdated: () => Promise<void>;
  onToggleHome?: (inst: InstalledAppInstance, nextHome: boolean) => Promise<void>;
  onOpenUpgrade?: (inst: InstalledAppInstance) => void;
  onOpenUninstall?: (inst: InstalledAppInstance) => void;
}

/**
 * Deep Native Software Management Workbench:
 * Dedicated tabbed management for Nginx, PHP (multi-version + extensions),
 * MySQL/MariaDB, PostgreSQL, Redis, and declarative manifest apps — with config file
 * editing, visual parameter tuning + host-aware presets, load status, tools, and logs.
 */
export function NativeAppWorkbench(props: NativeAppWorkbenchProps) {
  const pkg = useMemo(
    () => packageForInstance(props.instance, props.pkg),
    [props.instance, props.pkg],
  );
  if (!props.instance || !pkg) return null;
  return (
    <NativeAppWorkbenchBody
      key={`${props.instance.install_id}:${props.initialTab ?? 'status'}`}
      {...props}
      instance={props.instance}
      pkg={pkg}
    />
  );
}

function NativeAppWorkbenchBody({
  instance: initialInstance,
  instances,
  pkg,
  hostLimits,
  initialTab = 'status',
  onClose,
  onUpdated,
  onToggleHome,
  onOpenUpgrade,
  onOpenUninstall,
}: Omit<NativeAppWorkbenchProps, 'instance' | 'pkg'> & {
  instance: InstalledAppInstance;
  pkg: AppPackage;
}) {
  const { locale, t } = useI18n();
  const { isAdmin } = useAuth();
  const confirm = useConfirm();
  const aliveRef = useRef(true);

  const [selectedId, setSelectedId] = useState(initialInstance.install_id);
  const instance =
    instances.find((i) => i.install_id === selectedId && i.package === initialInstance.package) ??
    initialInstance;
  const phpInstances = instances.filter(
    (i) => i.package === 'php' && i.deployment === instance.deployment,
  );
  const appId = instance.package;
  const hasDeepProfile = instance.deep_manage;
  const isPhp = appId === 'php';
  const phpVersion = instance.version;

  const [tab, setTab] = useState<WorkbenchTab>(initialTab);
  const [profile, setProfile] = useState<NativeAppProfile | null>(null);
  const [loadingProfile, setLoadingProfile] = useState(hasDeepProfile);

  const tuneGroups = useMemo(() => {
    const builtin = getTuneSchema(appId, t);
    if (builtin.length > 0) return builtin;
    const declared = profile?.tune_fields;
    if (!declared || declared.length === 0) return [];
    return [
      {
        id: 'general',
        label: t('apps.tab.tune'),
        fields: declared.map((f) => ({
          key: f.key,
          label: f.label ? `${f.label} (${f.directive || f.key})` : f.directive || f.key,
          type: 'text' as const,
          placeholder: f.default_value || f.hint || '',
        })),
      },
    ];
  }, [appId, profile?.tune_fields, t]);

  const [tuneGroupId, setTuneGroupId] = useState(() => getTuneSchema(appId, t)[0]?.id ?? 'general');
  const [tuneValues, setTuneValues] = useState<Record<string, string>>({});
  const [scenario, setScenario] = useState(() =>
    isPhp ? '50' : ['redis', 'valkey'].includes(appId) ? 'mixed' : 'ssd',
  );
  const [savingTune, setSavingTune] = useState(false);

  const [configTarget, setConfigTarget] = useState<'primary' | 'secondary'>('primary');
  const [rawPrimary, setRawPrimary] = useState('');
  const [rawSecondary, setRawSecondary] = useState('');
  const [savingConfig, setSavingConfig] = useState(false);

  const [extQuery, setExtQuery] = useState('');
  const [extBusySlug, setExtBusySlug] = useState<string | null>(null);

  const [selectedAction, setSelectedAction] = useState<AppAction | null>(null);
  const [formValues, setFormValues] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const [runningActionId, setRunningActionId] = useState<string | null>(null);
  const [inlineOutput, setInlineOutput] = useState('');
  const [logMode, setLogMode] = useState<'error' | 'runtime'>('error');
  const [runtimeLog, setRuntimeLog] = useState('');
  const [logLoading, setLogLoading] = useState(false);

  const busy = runningActionId !== null;

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const profileRequest = useRef(0);
  const fetchProfile = useCallback(
    (ver: string) => {
      if (!hasDeepProfile) return Promise.resolve();
      const request = ++profileRequest.current;
      const qs =
        '?' + new URLSearchParams({ version: ver, install_id: String(instance.install_id) });
      return api
        .get<NativeAppProfile>(`/apps/${appId}/native/profile${qs}`, true)
        .then((res) => {
          if (!aliveRef.current || request !== profileRequest.current) return;
          setProfile(res);
          setTuneValues(res.tune || {});
          setRawPrimary(res.config_content || '');
          setRawSecondary(res.secondary_config_content || '');
        })
        .catch((err: unknown) => {
          if (aliveRef.current && request === profileRequest.current) {
            setProfile(null);
            setTuneValues({});
            setRawPrimary('');
            setRawSecondary('');
            toast.error(errorMessage(err));
          }
        })
        .finally(() => {
          if (aliveRef.current && request === profileRequest.current) setLoadingProfile(false);
        });
    },
    [appId, hasDeepProfile, instance.install_id],
  );

  useEffect(() => {
    void fetchProfile(isPhp ? phpVersion : instance.version);
  }, [fetchProfile, isPhp, phpVersion, instance.version]);

  const serviceActions = useMemo(
    () =>
      SERVICE_ACTION_IDS.map((id) => instance.actions.find((a) => a.id === id)).filter(
        (a): a is AppAction => Boolean(a),
      ),
    [instance.actions],
  );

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

  function applyRecommendedPreset() {
    const cpu = hostLimits?.cpu_cores ?? 4;
    const mem = Math.round(hostLimits?.memory_mb ?? 4096);
    const prof = {
      cpuCores: cpu,
      memoryMB: mem,
      disk: (scenario === 'hdd' || scenario === 'nvme' ? scenario : 'ssd') as
        | 'hdd'
        | 'ssd'
        | 'nvme',
      scenario,
    };
    let generated: Record<string, string> = {};
    if (appId === 'nginx') generated = nginxPreset(prof);
    else if (appId === 'php') generated = phpPreset(prof);
    else if (['mysql', 'mariadb', 'percona'].includes(appId)) generated = mysqlPreset(prof);
    else if (appId === 'postgresql') generated = postgresqlPreset(prof);
    else if (['redis', 'valkey'].includes(appId)) generated = redisPreset(prof);

    setTuneValues((prev) => ({ ...prev, ...generated }));
    toast.success(t('apps.native.presetApplied', { cpu, mem }));
  }

  async function handleSaveTune() {
    if (!isAdmin || savingTune) return;
    setSavingTune(true);
    try {
      await api.put(`/apps/${appId}/native/tune`, {
        install_id: instance.install_id,
        version: isPhp ? phpVersion : instance.version,
        values: tuneValues,
      });
      await fetchProfile(isPhp ? phpVersion : instance.version);
      toast.success(t('common.save'));
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSavingTune(false);
    }
  }

  async function handleSaveRawConfig() {
    if (!isAdmin || savingConfig) return;
    setSavingConfig(true);
    try {
      await api.put(`/apps/${appId}/native/config`, {
        install_id: instance.install_id,
        version: isPhp ? phpVersion : instance.version,
        target: configTarget,
        content: configTarget === 'secondary' ? rawSecondary : rawPrimary,
      });
      await fetchProfile(isPhp ? phpVersion : instance.version);
      toast.success(t('common.save'));
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleToggleExtension(slug: string, install: boolean) {
    if (!isAdmin || busy || extBusySlug) return;
    const ext = profile?.extensions.find((item) => item.slug === slug);
    const act = instance.actions.find((item) => item.id === (install ? 'add' : 'remove'));
    if (!ext || !act || ext.core || !ext.manageable) return;
    if (
      !install &&
      !(await confirm({
        title: t('apps.native.extRemove') + ' · ' + ext.name + ' / PHP ' + phpVersion,
        destructive: true,
      }))
    )
      return;
    setExtBusySlug(slug);
    try {
      await runManifestAction(act, {
        version: phpVersion,
        extensions: install ? ext.package : ext.slug,
      });
      if (aliveRef.current) await fetchProfile(phpVersion);
    } finally {
      setExtBusySlug(null);
    }
  }

  async function handleClearErrorLog() {
    if (
      !isAdmin ||
      !profile?.error_log ||
      !(await confirm({
        title: t('apps.clearLogs') + ' · ' + instance.app_name,
        description: profile.error_log_path,
        destructive: true,
      }))
    )
      return;
    try {
      await api.post(`/apps/${appId}/native/clear-log`, {
        install_id: instance.install_id,
        version: isPhp ? phpVersion : instance.version,
      });
      await fetchProfile(isPhp ? phpVersion : instance.version);
      toast.success(t('common.success'));
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function runManifestAction(act: AppAction, params?: Record<string, string>) {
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
      const init = buildInitialFieldValues(pkg, act);
      if (isPhp && 'version' in init) init.version = phpVersion;
      setFormValues(init);
      setFormError('');
      setSelectedAction(act);
      setTab('tools');
      return;
    }
    if (act.destructive) {
      const label = pickLocalized(act.label, locale, act.id);
      const ok = await confirm({
        title: t('apps.confirmTitle', { action: label, app: instance.app_name }),
        description: t('apps.confirmDestructive'),
        confirmText: label,
        destructive: act.id === 'stop',
      });
      if (!ok) return;
    }
    await runManifestAction(act);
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
    const params: Record<string, string> = {};
    for (const f of fields) params[f.key] = formValues[f.key] ?? '';
    await runManifestAction(selectedAction, params);
  }

  async function fetchRuntimeLog() {
    if (!isAdmin || logLoading || busy) return;
    const logsAct = instance.actions.find((a) => a.id === 'logs');
    if (!logsAct) return;
    const params: Record<string, string> = {};
    for (const f of logsAct.fields ?? []) {
      params[f.key] = isPhp ? phpVersion : instance.version;
    }
    setLogLoading(true);
    try {
      const queued = await api.post<{ id: number; status: string }>(
        `/apps/installed/${instance.install_id}/operate`,
        { action: 'logs', params: Object.keys(params).length > 0 ? params : undefined },
      );
      const res = await waitForTaskWithOutput(
        queued.id,
        () => !aliveRef.current,
        (out) => {
          if (aliveRef.current) setRuntimeLog(out);
        },
      );
      if (aliveRef.current && res.output) setRuntimeLog(res.output);
    } catch (err) {
      if (aliveRef.current) toast.error(errorMessage(err));
    } finally {
      if (aliveRef.current) setLogLoading(false);
    }
  }

  const activeTuneGroup = tuneGroups.find((g) => g.id === tuneGroupId) ?? tuneGroups[0];
  const filteredExts = useMemo(() => {
    const list = (profile?.extensions ?? []).map((item) => {
      const slug = item.slug as keyof typeof moduleLabels;
      return Object.hasOwn(moduleLabels, slug)
        ? { ...item, description: t(moduleLabels[slug]) }
        : item;
    });
    const q = extQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (e) =>
        e.name.toLowerCase().includes(q) ||
        e.slug.toLowerCase().includes(q) ||
        e.description.toLowerCase().includes(q),
    );
  }, [profile?.extensions, extQuery, t]);

  return (
    <Sheet open onOpenChange={(open) => !open && !busy && onClose()}>
      <SheetContent size="xl">
        <SheetHeader
          backLabel={t('apps.back')}
          title={t('apps.manageModalTitle', {
            app: `${instance.app_name}${isPhp ? ` ${phpVersion}` : ''}`,
          })}
          onBack={onClose}
          disabled={busy}
          extra={
            <div className="flex items-center gap-1.5">
              <InstanceStatus instance={instance} />
              <Badge variant="secondary" className="font-mono">
                {instance.version ? `v${instance.version}` : t('apps.unknownVersion')}
              </Badge>
            </div>
          }
        />

        {/* Top Tab Strip */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-popover px-6 py-2.5">
          <Tabs
            value={tab}
            onValueChange={(v) => {
              setTab(v as WorkbenchTab);
              setSelectedAction(null);
            }}
          >
            <TabsList>
              <TabsTrigger value="status">{t('apps.tab.status')}</TabsTrigger>
              {hasDeepProfile && tuneGroups.length > 0 && (
                <TabsTrigger value="tune">{t('apps.tab.tune')}</TabsTrigger>
              )}
              {hasDeepProfile && <TabsTrigger value="config">{t('apps.tab.config')}</TabsTrigger>}
              {isPhp && <TabsTrigger value="extensions">{t('apps.tab.extensions')}</TabsTrigger>}
              {toolActions.length > 0 && (
                <TabsTrigger value="tools">{t('apps.tab.tools')}</TabsTrigger>
              )}
              <TabsTrigger value="logs">{t('apps.tab.logs')}</TabsTrigger>
            </TabsList>
          </Tabs>

          {isPhp && phpInstances.length > 1 && (
            <NativeSelect
              aria-label="PHP version"
              disabled={busy || savingTune || savingConfig || loadingProfile}
              size="sm"
              value={String(instance.install_id)}
              wrapperClassName="w-[116px] shrink-0"
              onChange={(e) => {
                setLoadingProfile(true);
                setSelectedId(Number(e.target.value));
                setSelectedAction(null);
                setFormValues({});
                setInlineOutput('');
                setRuntimeLog('');
                setProfile(null);
              }}
            >
              {phpInstances.map((item) => (
                <NativeSelectOption key={item.install_id} value={String(item.install_id)}>
                  PHP {item.version}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )}
        </div>

        <SheetBody className="space-y-5">
          {profile && !profile.editable && (tab === 'config' || tab === 'tune') && (
            <p
              role="status"
              className="rounded-lg border bg-muted p-3 text-xs text-muted-foreground"
            >
              {t('apps.native.readOnlyConfig')} {profile.config_path}
            </p>
          )}
          {loadingProfile && tab !== 'tools' ? (
            <div className="flex items-center justify-center py-16 text-muted-foreground">
              <Spinner className="size-5" />
            </div>
          ) : tab === 'status' ? (
            <WorkbenchStatusTab
              instance={instance}
              profile={profile}
              hostLimits={hostLimits}
              serviceActions={serviceActions}
              runningActionId={runningActionId}
              busy={busy}
              isAdmin={isAdmin}
              onActionClick={(act) => void handleActionClick(act)}
              onToggleHome={onToggleHome}
              onClose={onClose}
            />
          ) : tab === 'tune' && activeTuneGroup ? (
            <WorkbenchTuneTab
              appId={appId}
              isPhp={isPhp}
              tuneGroups={tuneGroups}
              activeTuneGroup={activeTuneGroup}
              tuneValues={tuneValues}
              scenario={scenario}
              editable={Boolean(profile?.editable)}
              isAdmin={isAdmin}
              savingTune={savingTune}
              onScenarioChange={setScenario}
              onApplyPreset={applyRecommendedPreset}
              onSaveTune={() => void handleSaveTune()}
              onSelectGroup={setTuneGroupId}
              onChangeValue={(key, value) => setTuneValues((prev) => ({ ...prev, [key]: value }))}
            />
          ) : tab === 'config' ? (
            <WorkbenchConfigTab
              appId={appId}
              isPhp={isPhp}
              profile={profile}
              configTarget={configTarget}
              rawPrimary={rawPrimary}
              rawSecondary={rawSecondary}
              isAdmin={isAdmin}
              savingConfig={savingConfig}
              onTargetChange={setConfigTarget}
              onChangeContent={(next) => {
                if (configTarget === 'secondary') setRawSecondary(next);
                else setRawPrimary(next);
              }}
              onReload={() => void fetchProfile(isPhp ? phpVersion : instance.version)}
              onSave={() => void handleSaveRawConfig()}
            />
          ) : tab === 'extensions' && isPhp ? (
            <WorkbenchExtensionsTab
              extensions={filteredExts}
              extQuery={extQuery}
              extBusySlug={extBusySlug}
              busy={busy}
              isAdmin={isAdmin}
              canInstall={instance.actions.some((item) => item.id === 'add')}
              canRemove={instance.actions.some((item) => item.id === 'remove')}
              onQueryChange={setExtQuery}
              onToggle={(slug, install) => void handleToggleExtension(slug, install)}
            />
          ) : tab === 'tools' ? (
            <WorkbenchToolsTab
              pkg={pkg}
              toolActions={toolActions}
              selectedAction={selectedAction}
              formValues={formValues}
              formError={formError}
              runningActionId={runningActionId}
              busy={busy}
              isAdmin={isAdmin}
              inlineOutput={inlineOutput}
              onActionClick={(act) => void handleActionClick(act)}
              onClearSelection={() => {
                setSelectedAction(null);
                setFormError('');
              }}
              onFormChange={(k, v) => {
                setFormValues((prev) => ({ ...prev, [k]: v }));
                setFormError('');
              }}
              onFormSubmit={(e) => void handleSubFormSubmit(e)}
            />
          ) : (
            <WorkbenchLogsTab
              hasDeepProfile={hasDeepProfile}
              logMode={logMode}
              errorLog={profile?.error_log ?? ''}
              runtimeLog={runtimeLog}
              logLoading={logLoading}
              isAdmin={isAdmin}
              onModeChange={(next) => {
                setLogMode(next);
                if (next === 'runtime' && !runtimeLog) void fetchRuntimeLog();
              }}
              onRefresh={() => {
                if (logMode === 'error') void fetchProfile(isPhp ? phpVersion : instance.version);
                else void fetchRuntimeLog();
              }}
              onClearErrorLog={() => void handleClearErrorLog()}
            />
          )}
        </SheetBody>

        <SheetFooter className="justify-between sm:justify-between">
          <div className="flex items-center gap-2">
            {onOpenUpgrade && instance.actions.some((a) => a.id === 'upgrade') && (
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
            {onOpenUninstall && instance.actions.some((a) => a.id === 'uninstall') && (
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
