import { useMemo, useState } from 'react';
import { SlidersHorizontal, Trash as Trash2 } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { DialogPresence } from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { BackupWorkspace } from '@/components/backups/backup-workspace';
import { canBackUpApp } from '@/components/backups/backup-sources';
import { AppReadme } from '../app-readme';
import { DeploymentRebuild } from '../deployment-rebuild';
import { AppDialog } from '@/components/apps/app-dialog';
import { CopyButton } from '@/components/common/copy-button';
import { ConfigEditorLoading } from '@/components/common/config-editor-loading';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/hooks/use-auth';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { pickLocalized } from '@/lib/apps/fields';
import {
  instanceTools,
  instanceVersionLabel,
  packageForInstance,
  instanceVersionAction,
} from '@/lib/apps/instances';
import { useInstanceAction } from '@/components/apps/use-instance-action';
import { InlineTaskBanner } from '@/components/apps/instance-task';
import { TaskLogView } from '@/components/tasks/task-log-dialog';
import {
  type AppAction,
  type AppPackage,
  type HostLimits,
  type HttpsGuard,
  type InstalledAppInstance,
} from '@/lib/apps/types';
import { recommend } from '@/lib/apps/tuning';
import { InstanceStatus } from '../instance-status';
import { useConfiguration } from './use-configuration';
import { ConfigurationReview } from './configuration-review';
import { ConfigHistory } from '../config-history';
import { WorkbenchConfigTab } from './config-tab';
import { WorkbenchLogsTab } from './logs-tab';
import { WorkbenchStatusTab } from './status-tab';
import { InstanceTools } from '../instance-tools';
import { SERVICE_ACTION_IDS, getTuneSchema, type WorkbenchTab } from './tune-schemas';
import { WorkbenchTuneTab } from './tune-tab';
import { ExtensionsTab } from './extensions-tab';
import { splitSelection } from '@/lib/apps/extensions';
import { ModulesTab } from './modules-tab';
import { HttpsGuardTab } from './https-guard-tab';

interface AppWorkbenchProps {
  instances: InstalledAppInstance[];
  instance: InstalledAppInstance | null;
  pkg: AppPackage | null;
  hostLimits: HostLimits | null;
  initialTab?: WorkbenchTab;
  onClose: () => void;
  onUpdated: () => Promise<void>;
  onOpenParams: (inst: InstalledAppInstance) => void;
  onOpenUpgrade: (inst: InstalledAppInstance) => void;
  onOpenUninstall: (inst: InstalledAppInstance) => void;
}

// Available tabs and controls follow the selected instance's actions and workbench.
export function AppWorkbench(props: AppWorkbenchProps) {
  return (
    <DialogPresence>
      {props.instance && (
        <WorkbenchSession
          key={props.instance.install_id + ':' + (props.initialTab ?? 'status')}
          {...props}
          instance={props.instance}
        />
      )}
    </DialogPresence>
  );
}

function WorkbenchSession(props: AppWorkbenchProps & { instance: InstalledAppInstance }) {
  const { t } = useI18n();
  const [selection, select] = useState({
    id: props.instance.install_id,
    tab: props.initialTab ?? 'status',
  });
  const instance = props.instances.find(
    (i) => i.install_id === selection.id && i.package === props.instance.package,
  );
  const pkg = useMemo(() => packageForInstance(instance ?? null, props.pkg), [instance, props.pkg]);
  if (!instance || !pkg)
    return (
      <AppDialog title={props.instance.app_name} onClose={props.onClose}>
        <p role="alert" className="p-5 text-destructive">
          {t('apps.runtimeChanged')}
        </p>
      </AppDialog>
    );
  return (
    <AppWorkbenchBody
      key={instance.install_id}
      {...props}
      instance={instance}
      pkg={pkg}
      initialTab={selection.tab}
      onSelect={(id, tab) => select({ id, tab })}
    />
  );
}

function AppWorkbenchBody({
  instance,
  onSelect,
  instances,
  pkg,
  hostLimits,
  initialTab = 'status',
  onClose,
  onUpdated,
  onOpenParams,
  onOpenUpgrade,
  onOpenUninstall,
}: Omit<AppWorkbenchProps, 'instance' | 'pkg'> & {
  instance: InstalledAppInstance;
  onSelect: (id: number, tab: WorkbenchTab) => void;
  pkg: AppPackage;
}) {
  const { locale, t } = useI18n();
  const { isAdmin } = useAuth();
  const confirm = useConfirm();

  const siblings = instances.filter((item) => item.package === instance.package);
  const displayName =
    instance.name && instance.name !== instance.package
      ? instance.app_name + ' (' + instance.name + ')'
      : instance.app_name;
  const hasDeepProfile = instance.deep_manage;
  const allowBackup = isAdmin && canBackUpApp(instance);
  const canManage = isAdmin && instance.runner_available;
  const hasModules = canManage && instance.capabilities.includes('web.modules');
  const hasExtensions = canManage && instance.capabilities.includes('runtime.extensions');
  const hasGuard = canManage && instance.capabilities.includes('web.https_guard');
  const hasLogs = hasDeepProfile || instance.actions.some((action) => action.id === 'logs');
  const [rebuilding, setRebuilding] = useState(false);
  const [savingHome, setSavingHome] = useState(false);
  const [clearingLog, setClearingLog] = useState(false);
  const [savingGuard, setSavingGuard] = useState(false);
  const [guardDraft, setGuardDraft] = useState<HttpsGuard>();
  const [moduleDraft, setModuleDraft] = useState<string[]>();
  const [extensionDraft, setExtensionDraft] = useState<string[]>();

  const [requestedTab, setTab] = useState<WorkbenchTab>(initialTab);
  const editor = useConfiguration(instance);
  const {
    profile,
    loadingProfile,
    tuneValues,
    setTuneValues,
    changedSettings,
    rawPrimary,
    rawSecondary,
    primaryChanged,
    secondaryChanged,
    savingTune,
    savingConfig,
  } = editor;

  const tuneGroups = useMemo(
    () => getTuneSchema(profile, locale, t('apps.tab.tune')),
    [profile, locale, t],
  );
  const [tuneGroupId, setTuneGroupId] = useState('');
  const [scenario, setScenario] = useState('');
  const preset = profile?.tuning_form?.preset;
  const canRecommend =
    !!preset && !!hostLimits && hostLimits.cpu_cores > 0 && hostLimits.memory_mb > 0;
  const scenarios = (canRecommend ? (preset.scenarios ?? []) : []).map((s) => ({
    id: s.id,
    label: pickLocalized(s.label, locale, s.id),
  }));
  const selectedScenario = scenarios.find((s) => s.id === scenario)?.id ?? scenarios[0]?.id ?? '';

  const [selectedConfig, setConfigTarget] = useState<'primary' | 'secondary'>('primary');
  const configTarget = profile?.secondary_config_path ? selectedConfig : 'primary';

  const [selectedAction, setSelectedAction] = useState<AppAction | null>(null);
  const [viewingTaskId, setViewingTaskId] = useState<number | null>(null);
  const {
    run: runManifestAction,
    runCapability,
    task,
    dismissTask,
    runningActionId,
    submitting,
    busy: actionBusy,
  } = useInstanceAction(instance, onUpdated, (action) => {
    setSelectedAction(null);
    if (action === 'extensions-apply') setExtensionDraft(undefined);
    if (action === 'modules-apply') {
      setModuleDraft(undefined);
      if (hasDeepProfile) editor.reload();
    }
  });
  const inlineOutput = task?.output ?? '';
  const saving = savingConfig || savingTune || savingHome || clearingLog || savingGuard;
  const busy = actionBusy || saving;
  async function leaveEditor(change: () => void) {
    if (saving || submitting || runningActionId === 'extensions-apply') return;
    if (
      primaryChanged ||
      secondaryChanged ||
      changedSettings.length ||
      guardDraft ||
      extensionDraft ||
      (moduleDraft && runningActionId !== 'modules-apply')
    ) {
      if (
        !(await confirm({
          title: t('fs.discard'),
          description: instance.app_name + ' ' + instance.version,
          confirmText: t('fs.discardConfirm'),
          destructive: true,
        }))
      )
        return;
      editor.discard();
      setGuardDraft(undefined);
    }
    setModuleDraft(undefined);
    setExtensionDraft(undefined);
    change();
  }

  const serviceActions = useMemo(
    () =>
      SERVICE_ACTION_IDS.map((id) => instance.actions.find((a) => a.id === id)).filter(
        (a): a is AppAction => Boolean(a),
      ),
    [instance.actions],
  );

  const versionAction = instanceVersionAction(instance);
  const toolActions = instanceTools(instance, SERVICE_ACTION_IDS);

  const tab =
    (requestedTab === 'modules' && !hasModules) ||
    (requestedTab === 'extensions' && !hasExtensions) ||
    (requestedTab === 'https-guard' && !hasGuard) ||
    (requestedTab === 'config' && !hasDeepProfile) ||
    (requestedTab === 'tune' && !loadingProfile && !tuneGroups.length) ||
    (requestedTab === 'tools' && !toolActions.length && !selectedAction) ||
    (requestedTab === 'backups' && !allowBackup) ||
    (requestedTab === 'logs' && !hasLogs)
      ? 'status'
      : requestedTab;

  async function toggleHome(home: boolean) {
    if (busy || !isAdmin) return;
    setSavingHome(true);
    try {
      await api.put('/apps/installed/' + instance.install_id + '/home', { home });
      await onUpdated();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSavingHome(false);
    }
  }

  function applyRecommendedPreset() {
    if (!canRecommend || !profile?.editable || !isAdmin || savingTune) return;
    const cpu = hostLimits.cpu_cores;
    const mem = Math.round(hostLimits.memory_mb);
    const activeFields = new Set(
      tuneGroups.flatMap((group) => group.fields.map((field) => field.key)),
    );
    const generated = recommend(preset, selectedScenario, mem, cpu, activeFields);
    setTuneValues((prev) => ({ ...prev, ...generated }));
    toast.success(t('apps.workbench.presetApplied', { cpu, mem }));
  }

  async function handleClearErrorLog() {
    if (
      !isAdmin ||
      clearingLog ||
      !profile?.error_log_path ||
      !(await confirm({
        title: t('apps.clearLogs') + ' / ' + instance.app_name,
        description: profile.error_log_path,
        destructive: true,
      }))
    )
      return;
    setClearingLog(true);
    try {
      await api.post(`/apps/installed/${instance.install_id}/workbench/clear-log`, {
        version: profile.version,
      });
      toast.success(t('common.logsCleared'));
      return true;
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setClearingLog(false);
    }
  }

  async function handleActionClick(act: AppAction) {
    if (!isAdmin || busy || !instance.runner_available) return;
    if (act.id === 'rebuild') {
      setRebuilding(true);
      return;
    }
    if (act.fields?.length) {
      setSelectedAction(act);
      setTab('tools');
      return;
    }
    if (act.destructive) {
      const label = pickLocalized(act.label, locale, act.id);
      const ok = await confirm({
        title: t('apps.confirmTitle', { action: label, app: displayName }),
        description: t('apps.confirmDestructive'),
        confirmText: label,
        destructive: act.id === 'stop',
      });
      if (!ok) return;
    }
    await runManifestAction(act);
  }

  const activeTuneGroup = tuneGroups.find((g) => g.id === tuneGroupId) ?? tuneGroups[0];

  if (rebuilding)
    return (
      <DeploymentRebuild
        instance={instance}
        onUpdated={onUpdated}
        onClose={() => setRebuilding(false)}
        onSettings={() => onOpenParams(instance)}
      />
    );

  return (
    <AppDialog
      onClose={() => void leaveEditor(onClose)}
      title={displayName}
      busy={submitting || saving || runningActionId === 'extensions-apply'}
      drawer
      actions={
        <div className="flex flex-wrap items-center gap-1.5">
          <InstanceStatus instance={instance} />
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
          onClose={() => void leaveEditor(onClose)}
          onNavigate={() => void leaveEditor(onClose)}
          onCompleted={() => void onUpdated()}
        />
      ) : (
        <>
          {/* Top Tab Strip */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/80 bg-muted/30 px-5 py-2.5 [&_[data-slot=tabs]]:min-w-0">
            <Tabs
              value={tab}
              onValueChange={(v) => {
                if (v !== tab)
                  void leaveEditor(() => {
                    setTab(v as WorkbenchTab);
                    setSelectedAction(null);
                  });
              }}
            >
              <TabsList className="h-auto max-w-full flex-wrap justify-start [&>button]:min-h-8 [&>button]:flex-none">
                <TabsTrigger value="status">{t('apps.tab.status')}</TabsTrigger>
                {hasDeepProfile && (loadingProfile || tuneGroups.length > 0) && (
                  <TabsTrigger value="tune" disabled={loadingProfile}>
                    {t('apps.tab.tune')}
                  </TabsTrigger>
                )}
                {hasDeepProfile && <TabsTrigger value="config">{t('apps.tab.config')}</TabsTrigger>}
                {hasModules && <TabsTrigger value="modules">{t('apps.tab.modules')}</TabsTrigger>}
                {hasExtensions && (
                  <TabsTrigger value="extensions">{t('apps.tab.extensions')}</TabsTrigger>
                )}
                {hasGuard && <TabsTrigger value="https-guard">{t('apps.tab.guard')}</TabsTrigger>}
                {(toolActions.length > 0 || selectedAction) && (
                  <TabsTrigger value="tools">{t('apps.tab.tools')}</TabsTrigger>
                )}
                {allowBackup && <TabsTrigger value="backups">{t('nav.backups')}</TabsTrigger>}
                {hasLogs && <TabsTrigger value="logs">{t('apps.tab.logs')}</TabsTrigger>}
                <TabsTrigger value="readme">{t('apps.tab.readme')}</TabsTrigger>
              </TabsList>
            </Tabs>

            {siblings.length > 1 && (
              <NativeSelect
                aria-label={t('apps.instanceName')}
                disabled={busy || loadingProfile}
                size="default"
                value={String(instance.install_id)}
                wrapperClassName="w-48 max-w-full shrink-0"
                onChange={(e) => {
                  const next = Number(e.target.value);
                  void leaveEditor(() => onSelect(next, tab));
                }}
              >
                {siblings.map((item) => (
                  <NativeSelectOption key={item.install_id} value={String(item.install_id)}>
                    {item.name} · {instanceVersionLabel(item, t)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
          </div>

          <InlineTaskBanner
            task={task}
            busy={busy}
            onOpenLog={setViewingTaskId}
            onDismiss={dismissTask}
          />

          <div className="min-h-0 min-w-0 flex-auto space-y-5 overflow-y-auto px-5 py-4 [scrollbar-gutter:stable] sm:px-6">
            <ConfigurationReview editor={editor} />
            {editor.error && (tab === 'config' || tab === 'tune') && (
              <p
                role="alert"
                className="whitespace-pre-wrap wrap-anywhere rounded-md border border-destructive/40 p-3 text-sm text-destructive"
              >
                {editor.error}
              </p>
            )}
            {profile && !profile.editable && (tab === 'config' || tab === 'tune') && (
              <p
                role="status"
                className="rounded-lg border bg-muted p-3 text-sm text-muted-foreground"
              >
                {t('apps.workbench.readOnlyConfig')} {profile.config_error ?? profile.config_path}
              </p>
            )}
            {tab === 'backups' && allowBackup ? (
              <BackupWorkspace
                key={instance.install_id}
                fixedApp={instance}
                onLeave={onClose}
                onShowService={() => setTab('status')}
              />
            ) : loadingProfile && (tab === 'tune' || tab === 'config') ? (
              <ConfigEditorLoading />
            ) : tab === 'status' ? (
              <WorkbenchStatusTab
                instance={instance}
                hostLimits={hostLimits}
                serviceActions={serviceActions}
                runningActionId={runningActionId}
                busy={busy}
                isAdmin={isAdmin}
                onActionClick={(act) => void handleActionClick(act)}
                onToggleHome={(home) => void toggleHome(home)}
                onClose={onClose}
              />
            ) : tab === 'modules' ? (
              <ModulesTab
                installId={instance.install_id}
                defaults={splitSelection(
                  instance.actions
                    .find((a) => a.id === 'install')
                    ?.fields?.find((f) => f.key === 'modules')?.default ?? '',
                )}
                busy={busy}
                draft={moduleDraft}
                onChange={setModuleDraft}
                onApply={(modules) => void runCapability({ action: 'modules-apply', modules })}
              />
            ) : tab === 'extensions' ? (
              <ExtensionsTab
                installId={instance.install_id}
                version={instance.version}
                draft={extensionDraft}
                onChange={setExtensionDraft}
                catalog={pkg.extensions}
                busy={busy}
                onApply={(change) => void runCapability(change)}
              />
            ) : tab === 'https-guard' ? (
              <HttpsGuardTab
                installId={instance.install_id}
                busy={actionBusy}
                draft={guardDraft}
                saving={savingGuard}
                onSaving={setSavingGuard}
                onChange={setGuardDraft}
              />
            ) : tab === 'tune' && activeTuneGroup ? (
              <WorkbenchTuneTab
                restartRequired={!!profile?.restart_required}
                scenarios={scenarios}
                canRecommend={canRecommend}
                changed={changedSettings.length > 0}
                tuneGroups={tuneGroups}
                activeTuneGroup={activeTuneGroup}
                tuneValues={tuneValues}
                sources={profile?.tune_sources ?? {}}
                scenario={selectedScenario}
                editable={Boolean(profile?.editable) && !actionBusy}
                isAdmin={isAdmin}
                savingTune={savingTune}
                onScenarioChange={setScenario}
                onApplyPreset={applyRecommendedPreset}
                onSaveTune={() => void editor.save('tune')}
                onSelectGroup={setTuneGroupId}
                onChangeValue={(key, value) => setTuneValues((prev) => ({ ...prev, [key]: value }))}
              />
            ) : tab === 'config' ? (
              <WorkbenchConfigTab
                history={
                  isAdmin &&
                  profile?.editable && (
                    <ConfigHistory
                      mode="workbench"
                      instance={instance}
                      disabled={
                        busy ||
                        loadingProfile ||
                        primaryChanged ||
                        secondaryChanged ||
                        !!changedSettings.length
                      }
                      revision={profile.config_revision}
                      onApplied={editor.reload}
                    />
                  )
                }
                profile={profile}
                configTarget={configTarget}
                rawPrimary={rawPrimary}
                rawSecondary={rawSecondary}
                isAdmin={isAdmin}
                savingConfig={savingConfig || actionBusy}
                onTargetChange={setConfigTarget}
                onChangeContent={
                  configTarget === 'secondary' ? editor.setRawSecondary : editor.setRawPrimary
                }
                onReload={() => void leaveEditor(editor.reload)}
                onSave={() => void editor.save('config')}
              />
            ) : tab === 'readme' ? (
              <AppReadme id={instance.package} />
            ) : tab === 'tools' ? (
              <InstanceTools
                key={instance.install_id + ':' + (selectedAction?.id ?? '')}
                instance={instance}
                pkg={pkg}
                toolActions={toolActions}
                selectedAction={selectedAction}
                runningActionId={runningActionId}
                busy={busy || !instance.runner_available}
                isAdmin={isAdmin}
                onActionClick={(act) => void handleActionClick(act)}
                onClearSelection={() => setSelectedAction(null)}
                onRun={runManifestAction}
              />
            ) : (
              <WorkbenchLogsTab
                key={instance.install_id}
                installId={instance.install_id}
                errorPath={profile?.error_log_path}
                isAdmin={isAdmin}
                busy={busy}
                onClearErrorLog={handleClearErrorLog}
              />
            )}
            {(tab === 'status' || tab === 'tools') && inlineOutput && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-sm text-muted-foreground">
                  <span>{t('apps.output')}</span>
                  <CopyButton text={inlineOutput} variant="ghost" size="icon-xs" />
                </div>
                <pre className="max-h-64 overflow-auto rounded-lg border bg-muted p-3 font-mono text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">
                  {inlineOutput}
                </pre>
              </div>
            )}
          </div>

          <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border/80 bg-muted/20 px-5 py-3 sm:px-6">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={!isAdmin || busy}
                onClick={() => void leaveEditor(() => onOpenParams(instance))}
              >
                <SlidersHorizontal className="size-3.5" />
                {t('apps.params')}
              </Button>
              {versionAction && (
                <Button
                  type="button"
                  variant="outline"
                  size="default"
                  disabled={!isAdmin || busy}
                  onClick={() => void leaveEditor(() => onOpenUpgrade(instance))}
                >
                  {t(versionAction)}
                </Button>
              )}
              {instance.runner_available && instance.actions.some((a) => a.id === 'uninstall') && (
                <Button
                  type="button"
                  variant="ghost"
                  size="default"
                  disabled={!isAdmin || busy}
                  className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => void leaveEditor(() => onOpenUninstall(instance))}
                >
                  <Trash2 className="size-3.5" />
                  {t('apps.uninstall')}
                </Button>
              )}
            </div>
            <Button
              type="button"
              variant="outline"
              disabled={submitting || saving}
              onClick={() => void leaveEditor(onClose)}
            >
              {t('common.close')}
            </Button>
          </footer>
        </>
      )}
    </AppDialog>
  );
}
