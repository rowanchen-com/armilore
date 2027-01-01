import { useMemo, useState } from 'react';
import { Trash as Trash2 } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { DialogPresence } from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { BackupWorkspace } from '@/components/backups/backup-workspace';
import { canBackUpApp } from '@/components/backups/backup-sources';
import { AppDialog } from '@/components/apps/app-dialog';
import { ConfigEditorLoading } from '@/components/common/config-editor-loading';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/hooks/use-auth';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { pickLocalized } from '@/lib/apps/fields';
import {
  canManageRecipe,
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
  type InstalledAppInstance,
} from '@/lib/apps/types';
import { recommend } from '@/lib/apps/tuning';
import { InstanceStatus } from '../instance-status';
import { useConfiguration } from './use-configuration';
import { ConfigurationReview } from './configuration-review';
import { ConfigHistory } from '../config-history';
import { WorkbenchConfigTab } from './config-tab';
import { WorkbenchExtensionsTab } from './extensions-tab';
import { WorkbenchLogsTab } from './logs-tab';
import { WorkbenchStatusTab } from './status-tab';
import { InstanceTools } from '../instance-tools';
import { SERVICE_ACTION_IDS, getTuneSchema, type WorkbenchTab } from './tune-schemas';
import { WorkbenchTuneTab } from './tune-tab';

interface AppWorkbenchProps {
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
    (i) =>
      i.install_id === selection.id &&
      i.package === props.instance.package &&
      i.deployment === props.instance.deployment,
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
  onToggleHome,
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

  const runtimeInstances = instances.filter(
    (i) => i.package === instance.package && i.deployment === instance.deployment,
  );
  const hasDeepProfile = instance.deep_manage;
  const allowBackup = isAdmin && canBackUpApp(instance);
  const multiVersion = instance.actions.some((a) => a.resource === 'version');
  const hasExtensions = instance.actions.some(
    (a) => a.id === 'add' && a.fields?.some((f) => f.key === 'extensions'),
  );

  const [tab, setTab] = useState<WorkbenchTab>(initialTab);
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
    task,
    dismissTask,
    runningActionId,
    submitting,
    busy: actionBusy,
  } = useInstanceAction(instance, onUpdated, () => setSelectedAction(null));
  const inlineOutput = task?.output ?? '';
  const busy = actionBusy || savingConfig || savingTune;
  async function leaveEditor(change: () => void) {
    if (savingTune || savingConfig) return;
    if (primaryChanged || secondaryChanged || changedSettings.length) {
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
    }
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

  function applyRecommendedPreset() {
    if (!canRecommend || !profile?.editable || !isAdmin || savingTune) return;
    const cpu = hostLimits.cpu_cores;
    const mem = Math.round(hostLimits.memory_mb);
    const generated = recommend(preset, selectedScenario, mem, cpu, tuneValues);
    setTuneValues((prev) => ({ ...prev, ...generated }));
    toast.success(t('apps.native.presetApplied', { cpu, mem }));
  }

  async function handleClearErrorLog() {
    if (
      !isAdmin ||
      !profile?.error_log_path ||
      !(await confirm({
        title: t('apps.clearLogs') + ' / ' + instance.app_name,
        description: profile.error_log_path,
        destructive: true,
      }))
    )
      return;
    try {
      await api.post(`/apps/installed/${instance.install_id}/workbench/clear-log`, {
        version: profile.version,
      });
      toast.success(t('common.logsCleared'));
      return true;
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function handleActionClick(act: AppAction) {
    if (!isAdmin || busy) return;
    if (act.fields?.length) {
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

  const activeTuneGroup = tuneGroups.find((g) => g.id === tuneGroupId) ?? tuneGroups[0];

  return (
    <AppDialog
      onClose={() => void leaveEditor(onClose)}
      title={instance.app_name}
      busy={submitting || savingConfig || savingTune}
      wide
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
          title={instance.app_name}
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
                {hasExtensions && (
                  <TabsTrigger value="extensions">{t('apps.tab.extensions')}</TabsTrigger>
                )}
                {(toolActions.length > 0 || (isAdmin && canManageRecipe(instance))) && (
                  <TabsTrigger value="tools">{t('apps.tab.tools')}</TabsTrigger>
                )}
                {allowBackup && <TabsTrigger value="backups">{t('nav.backups')}</TabsTrigger>}
                <TabsTrigger value="logs">{t('apps.tab.logs')}</TabsTrigger>
              </TabsList>
            </Tabs>

            {multiVersion && runtimeInstances.length > 1 && (
              <NativeSelect
                aria-label={t('apps.version')}
                disabled={busy || loadingProfile}
                size="default"
                value={String(instance.install_id)}
                wrapperClassName="w-[116px] shrink-0"
                onChange={(e) => {
                  const next = Number(e.target.value);
                  void leaveEditor(() => onSelect(next, tab));
                }}
              >
                {runtimeInstances.map((item) => (
                  <NativeSelectOption key={item.install_id} value={String(item.install_id)}>
                    {item.app_name} {item.version}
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
                {t('apps.native.readOnlyConfig')} {profile.config_error ?? profile.config_path}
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
                onToggleHome={onToggleHome}
                onClose={onClose}
              />
            ) : tab === 'tune' && activeTuneGroup ? (
              <WorkbenchTuneTab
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
                      mode="native"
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
            ) : tab === 'extensions' && hasExtensions ? (
              <WorkbenchExtensionsTab
                key={instance.install_id}
                instance={instance}
                busy={busy}
                isAdmin={isAdmin}
                onRun={runManifestAction}
              />
            ) : tab === 'tools' ? (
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
                onUpdated={async () => {
                  await onUpdated();
                  await editor.refresh();
                }}
                onRun={runManifestAction}
              />
            ) : (
              <WorkbenchLogsTab
                key={instance.install_id}
                installId={instance.install_id}
                errorPath={profile?.error_log_path}
                isAdmin={isAdmin}
                onClearErrorLog={handleClearErrorLog}
              />
            )}
          </div>

          <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border/80 bg-muted/20 px-5 py-3 sm:px-6">
            <div className="flex items-center gap-2">
              {versionAction && onOpenUpgrade && (
                <Button
                  type="button"
                  variant="outline"
                  size="default"
                  disabled={!isAdmin || busy}
                  onClick={() =>
                    void leaveEditor(() => {
                      onClose();
                      onOpenUpgrade(instance);
                    })
                  }
                >
                  {t(versionAction)}
                </Button>
              )}
              {onOpenUninstall && instance.actions.some((a) => a.id === 'uninstall') && (
                <Button
                  type="button"
                  variant="ghost"
                  size="default"
                  disabled={!isAdmin || busy}
                  className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                  onClick={() =>
                    void leaveEditor(() => {
                      onClose();
                      onOpenUninstall(instance);
                    })
                  }
                >
                  <Trash2 className="size-3.5" />
                  {t('apps.uninstall')}
                </Button>
              )}
            </div>
            <Button
              type="button"
              variant="outline"
              disabled={submitting || savingConfig || savingTune}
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
