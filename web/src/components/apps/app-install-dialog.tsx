import { lazy, Suspense, useCallback, useId, useMemo, useState, type SubmitEvent } from 'react';
import { Storefront as Store, X } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AppDetailDialog } from './app-detail-dialog';
import { useComposeDraft } from './use-compose-draft';
import { ComposeDiffDialog } from '@/components/apps/compose-diff-dialog';
import { ContainerAdvancedSection } from '@/components/apps/container-options';
import { ManifestFields } from '@/components/apps/manifest-fields';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import type { DockerRequirements } from '@/lib/docker/api';
import { api, apiUrl, ApiRequestError, errorMessage } from '@/lib/api';
import {
  buildActionParams,
  buildInitialFieldValues,
  defaultContainerAdvanced,
  pickLocalized,
  releaseField,
  releasePayload,
  portError,
  suggestPorts,
} from '@/lib/apps/fields';
import { isContainerApp } from '@/lib/apps/instances';
import {
  type AppAction,
  type AppPackage,
  type ContainerAdvancedConfig,
  type HostLimits,
  type InstalledAppInstance,
  type StoreSettings,
} from '@/lib/apps/types';
import { cn } from '@/lib/utils';

interface AppInstallDialogProps {
  app: AppPackage | null;
  allApps: AppPackage[];
  installedInstances?: InstalledAppInstance[];
  storeSettings?: StoreSettings;
  hostLimits: HostLimits | null;
  onClose: () => void;
  onSwitchApp?: (app: AppPackage) => void;
  onTaskStarted: (taskId: number, title: string) => void;
}

const ContainerRequirements = lazy(() => import('./container-requirements'));

export function AppInstallDialog(props: AppInstallDialogProps) {
  if (!props.app) return null;
  const installAction = props.app.actions.find((action) => action.id === 'install');
  if (props.app.unavailable || !installAction) {
    return (
      <AppDetailDialog app={props.app} hostLimits={props.hostLimits} onClose={props.onClose} />
    );
  }
  return (
    <AppInstallDialogBody
      key={props.app.id}
      {...props}
      app={props.app}
      installAction={installAction}
    />
  );
}

function suggestInstanceName(app: AppPackage, installedInstances?: InstalledAppInstance[]): string {
  const existing = new Set((installedInstances ?? []).map((i) => i.name));
  if (!existing.has(app.id) && app.installed_count === 0) return app.id;
  for (let n = Math.max(2, app.installed_count + 1); n < 999; n++) {
    const candidate = `${app.id}-${n}`;
    if (!existing.has(candidate)) return candidate;
  }
  return `${app.id}-${Date.now() % 10000}`;
}

function AppInstallDialogBody({
  app,
  installAction,
  allApps,
  installedInstances,
  storeSettings,
  hostLimits,
  onClose,
  onSwitchApp,
  onTaskStarted,
}: Omit<AppInstallDialogProps, 'app'> & { app: AppPackage; installAction: AppAction }) {
  const { locale, t } = useI18n();
  const { isAdmin } = useAuth();
  const formId = useId();

  const containerMode = isContainerApp(app);
  const needsDocker = containerMode || !!app.requires?.includes('docker');
  const [docker, setDocker] = useState<DockerRequirements>();
  const checkDocker = useCallback(
    async (read: PollFetcher) => {
      if (needsDocker && isAdmin)
        setDocker(
          await read<DockerRequirements>(`/containers/requirements?compose=${containerMode}`),
        );
    },
    [needsDocker, containerMode, isAdmin],
  );
  const {
    loading: checkingDocker,
    loadError: dockerError,
    refresh: recheckDocker,
  } = usePolling(checkDocker, { pollMs: 0, delayMs: 0 });
  const dockerReady = !!docker?.engine && (!containerMode || !!docker.compose);
  const defaultAllowPort = storeSettings?.install_allow_port ?? false;
  const deployment = app.deployment;
  const [instanceName, setInstanceName] = useState(() =>
    containerMode ? suggestInstanceName(app, installedInstances) : '',
  );
  const fields = installAction.fields ?? [];
  const selector = fields.find(releaseField);
  const installedVersions = useMemo(
    () =>
      new Set(
        installAction.resource === 'version'
          ? (installedInstances ?? [])
              .filter(
                (instance) => instance.package === app.id && instance.deployment === deployment,
              )
              .map((instance) => instance.version)
          : [],
      ),
    [app.id, deployment, installAction.resource, installedInstances],
  );
  const [templateVersion, setTemplateVersion] = useState(() => {
    if (!installedVersions.has(app.version)) return app.version;
    return app.versions.find((version) => !installedVersions.has(version)) ?? app.version;
  });
  const [formValues, setFormValues] = useState<Record<string, string>>(() => {
    const vals = buildInitialFieldValues(app, installAction, templateVersion);
    if (containerMode) suggestPorts(vals, installedInstances?.map((i) => i.port) ?? []);
    return vals;
  });
  const selectedVersion = selector ? formValues[selector.key] : templateVersion;
  const [advanced, setAdvanced] = useState<ContainerAdvancedConfig>(() =>
    defaultContainerAdvanced(defaultAllowPort),
  );
  const editCompose = containerMode && advanced.edit_compose;
  const template = useComposeDraft(app.id, selectedVersion, editCompose);
  const { raw: rawCompose, yaml: composeYaml } = template;
  const composeError =
    template.error ||
    (editCompose && !template.loading && (!rawCompose.trim() || !template.revision)
      ? t('apps.composeUnavailable')
      : '');
  const [diffOpen, setDiffOpen] = useState(false);
  const [pinHome, setPinHome] = useState(false);
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Prerequisite / conflict inspection against catalog state.
  const missingDeps = useMemo(() => {
    return (app.requires ?? [])
      .filter(
        (id) => id !== 'docker' && !installedInstances?.some((instance) => instance.package === id),
      )
      .map((id) => ({ id, app: allApps.find((entry) => entry.id === id) }))
      .filter((dep) => !dep.app?.installed);
  }, [app.requires, allApps, installedInstances]);
  const installableDep = missingDeps.find((dep) => dep.app && !dep.app.unavailable)?.app;

  const activeConflicts = useMemo(() => {
    // Conflicts only apply between mutually exclusive NATIVE system packages; Docker containers coexist freely.
    if (containerMode) return [];
    return (app.conflicts ?? [])
      .map((cid) => allApps.find((a) => a.id === cid))
      .filter((c): c is AppPackage => {
        if (!c || !c.installed) return false;
        if (installedInstances && installedInstances.length > 0) {
          return installedInstances.some(
            (inst) => inst.package === c.id && inst.deployment !== 'container',
          );
        }
        return c.deployment !== 'container';
      });
  }, [app.conflicts, allApps, containerMode, installedInstances]);

  const dockerAlternative = useMemo(
    () => allApps.find((a) => a.id === `${app.id}-docker` && isContainerApp(a)) ?? null,
    [allApps, app.id],
  );

  function handleVersionChange(nextVer: string) {
    setTemplateVersion(nextVer);
    setDiffOpen(false);
    setFormError('');
  }

  function handleFieldChange(key: string, value: string) {
    if (key === selector?.key && value !== selectedVersion) setDiffOpen(false);
    setFormValues((prev) => ({ ...prev, [key]: value }));
    setFormError('');
  }

  function handleAdvancedChange(next: ContainerAdvancedConfig) {
    setAdvanced(next);
    setFormError('');
  }

  const primaryFields = fields
    .filter((f) => !containerMode || f.key !== 'bind')
    .sort((a, b) => Number(b.key === 'version') - Number(a.key === 'version'));

  const versionInUse = installedVersions.has(selectedVersion);
  const portIssue = portError(formValues, t);
  const installBlocked =
    !isAdmin ||
    template.loading ||
    template.changed ||
    !!composeError ||
    (needsDocker && (!dockerReady || !!dockerError || checkingDocker)) ||
    submitting ||
    !!portIssue ||
    activeConflicts.length > 0 ||
    missingDeps.length > 0 ||
    versionInUse;
  async function handleSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (installBlocked) return;

    const params = buildActionParams(fields, formValues, containerMode ? advanced : undefined);
    const missing = fields.filter((f) => f.required && !params[f.key].trim());
    if (missing.length > 0) {
      const names = missing.map((f) => pickLocalized(f.label, locale, f.key));
      setFormError(t('apps.requiredFields', { fields: names.join(', ') }));
      return;
    }

    if (editCompose && !composeYaml.trim()) {
      setFormError(t('apps.composeEmpty'));
      return;
    }

    setSubmitting(true);
    setFormError('');
    try {
      const res = await api.post<{ id: number; status: string }>(`/apps/${app.id}/install`, {
        name: containerMode ? instanceName.trim() || app.id : '',
        ...releasePayload(selectedVersion, selector, params),
        advanced: containerMode ? advanced : defaultContainerAdvanced(),
        docker_compose: editCompose ? composeYaml : '',
        compose_revision: editCompose ? template.revision : undefined,
        pin_home: pinHome,
      });
      toast.success(t('apps.actionQueued'));
      onClose();
      onTaskStarted(res.id, t('apps.installModalTitle', { app: app.name }));
    } catch (err) {
      setFormError(errorMessage(err));
      if (
        editCompose &&
        err instanceof ApiRequestError &&
        err.status === 409 &&
        err.message === 'Compose template changed, reload the application'
      ) {
        template.retry();
      } else if (needsDocker) recheckDocker();
    } finally {
      setSubmitting(false);
    }
  }

  const modalWidthClass = editCompose
    ? 'max-w-[50rem]'
    : containerMode
      ? 'max-w-[44rem]'
      : 'max-w-[40rem]';

  return (
    <>
      <Dialog open onOpenChange={(open) => !open && !submitting && onClose()}>
        <DialogContent
          aria-describedby={undefined}
          showCloseButton={false}
          scrollable={false}
          onInteractOutside={(e) => {
            if (submitting) e.preventDefault();
          }}
          onEscapeKeyDown={(e) => {
            if (submitting) e.preventDefault();
          }}
          className={cn(
            'flex max-h-[86vh] flex-col gap-0 overflow-clip rounded-[16px] border border-border bg-card p-0 text-foreground shadow-[0_24px_64px_rgba(15,18,28,0.22)] transition-[max-width] duration-200 dark:shadow-[0_24px_64px_rgba(0,0,0,0.65)]',
            modalWidthClass,
          )}
        >
          <div className="flex shrink-0 items-center gap-3.5 border-b border-border/80 px-6 py-4">
            {app.has_logo ? (
              <div className="flex size-11 shrink-0 items-center justify-center rounded-[10px] border border-border/70 bg-muted/35 p-1.5 dark:bg-white/94">
                <img
                  src={apiUrl(`/apps/${app.id}/logo?v=2`)}
                  alt={app.name}
                  className="size-full object-contain"
                />
              </div>
            ) : (
              <div className="flex size-11 shrink-0 items-center justify-center rounded-[10px] bg-muted text-primary">
                <Store className="size-5" />
              </div>
            )}

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <DialogTitle className="text-title leading-snug font-semibold tracking-[-0.015em] text-foreground">
                  {t('apps.installModalTitle', { app: app.name })}
                </DialogTitle>
              </div>
            </div>

            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              aria-label={t('common.close')}
              className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none disabled:pointer-events-none disabled:opacity-45"
            >
              <X weight="bold" className="size-4" />
            </button>
          </div>

          <div className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-4 py-5 [overflow-wrap:anywhere] sm:px-6">
            {needsDocker &&
              isAdmin &&
              (dockerError ? (
                <Alert variant="warning" className="mb-4">
                  <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                    {dockerError}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={checkingDocker}
                      onClick={recheckDocker}
                    >
                      {t('containers.retry')}
                    </Button>
                  </AlertDescription>
                </Alert>
              ) : !docker ? (
                <p
                  role="status"
                  className="mb-4 flex items-center gap-2 text-sm text-muted-foreground"
                >
                  <Spinner /> Docker · {t('common.loading')}
                </p>
              ) : dockerReady ? (
                <p
                  role="status"
                  className="mb-4 flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground"
                >
                  <span className="font-medium text-foreground">{t('containers.dockerReady')}</span>
                  <span>Docker {docker.engine}</span>
                  {docker.compose && <span>Compose {docker.compose}</span>}
                </p>
              ) : (
                <Suspense fallback={<Spinner />}>
                  <ContainerRequirements
                    requirements={docker}
                    needsCompose={containerMode}
                    retry={recheckDocker}
                    checking={checkingDocker}
                  />
                </Suspense>
              ))}
            <form
              id={formId}
              onSubmit={(e) => void handleSubmit(e)}
              className="space-y-4"
              onInvalidCapture={(event) => {
                const section = (event.target as HTMLElement).closest('details');
                if (section) section.open = true;
              }}
            >
              {missingDeps.length > 0 && (
                <Alert variant="warning">
                  <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span>
                      {t('apps.requiresMissing', {
                        items: missingDeps.map((dep) => dep.app?.name ?? dep.id).join(', '),
                      })}
                    </span>
                    {onSwitchApp && installableDep && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => onSwitchApp(installableDep)}
                      >
                        {t('apps.goInstallDep')} {installableDep.name}
                      </Button>
                    )}
                  </AlertDescription>
                </Alert>
              )}

              {activeConflicts.length > 0 && (
                <Alert variant="destructive">
                  <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs leading-relaxed">
                    <span>
                      {t('apps.conflictsInstalled', {
                        items: activeConflicts.map((c) => c.name).join(', '),
                      })}
                    </span>
                    {dockerAlternative && onSwitchApp && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="shrink-0 bg-card text-foreground"
                        onClick={() => onSwitchApp(dockerAlternative)}
                      >
                        {t('apps.switchToContainer')} ({dockerAlternative.name})
                      </Button>
                    )}
                  </AlertDescription>
                </Alert>
              )}

              {containerMode && (
                <div className="space-y-1.5">
                  <Label htmlFor={`${formId}-name`} className="text-sm font-medium text-foreground">
                    <span className="mr-1 text-destructive" aria-hidden="true">
                      *
                    </span>
                    {t('apps.instanceName')}
                  </Label>
                  <Input
                    id={`${formId}-name`}
                    value={instanceName}
                    maxLength={64}
                    pattern="[a-z0-9][a-z0-9_\-]*"
                    title={t('apps.composeNameHint')}
                    required
                    disabled={submitting}
                    placeholder={t('apps.instanceNamePlaceholder')}
                    onChange={(e) => setInstanceName(e.target.value)}
                  />
                  <p className="text-sm text-muted-foreground">{t('apps.composeNameHint')}</p>
                </div>
              )}

              {!selector && app.versions.length > 1 && (
                <div className="space-y-1.5">
                  <Label htmlFor={`${formId}-ver`} className="text-sm font-medium text-foreground">
                    <span className="mr-1 text-destructive" aria-hidden="true">
                      *
                    </span>
                    {t('apps.version')}
                  </Label>
                  <NativeSelect
                    id={`${formId}-ver`}
                    value={selectedVersion}
                    disabled={submitting}
                    onChange={(e) => handleVersionChange(e.target.value)}
                  >
                    {app.versions.map((ver) => (
                      <NativeSelectOption key={ver} value={ver}>
                        {ver}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </div>
              )}

              <ManifestFields
                app={app}
                fields={primaryFields}
                installedVersions={installedVersions}
                values={formValues}
                onChange={handleFieldChange}
                disabled={submitting}
              />
              {containerMode && (
                <ContainerAdvancedSection
                  hasBind={fields.some((field) => field.key === 'bind')}
                  appId={app.id}
                  config={advanced}
                  onChange={handleAdvancedChange}
                  composeYaml={composeYaml}
                  onComposeChange={(yaml) => {
                    template.edit(yaml);
                    setFormError('');
                  }}
                  rawComposeTemplate={rawCompose}
                  composeNotice={
                    template.changed && (
                      <Alert variant="warning">
                        <AlertDescription className="space-y-2">
                          <p>{t('apps.templateChanged')}</p>
                          <Button
                            size="sm"
                            type="button"
                            variant="outline"
                            onClick={() => {
                              template.accept();
                              setFormError('');
                            }}
                          >
                            {t('apps.keepComposeDraft')}
                          </Button>
                        </AlertDescription>
                      </Alert>
                    )
                  }
                  composeStatus={
                    template.loading ? (
                      <p
                        role="status"
                        className="flex items-center gap-2 py-3 text-sm text-muted-foreground"
                      >
                        <Spinner /> {t('common.loading')}
                      </p>
                    ) : composeError ? (
                      <div role="alert" className="flex flex-wrap items-center gap-3">
                        <span className="text-sm text-destructive wrap-anywhere">
                          {composeError}
                        </span>
                        <Button type="button" size="sm" variant="outline" onClick={template.retry}>
                          {t('common.refresh')}
                        </Button>
                      </div>
                    ) : null
                  }
                  onShowDiff={rawCompose ? () => setDiffOpen(true) : undefined}
                  hostLimits={hostLimits}
                  showPullImage
                  disabled={submitting}
                />
              )}

              {versionInUse && (
                <Alert variant="warning">
                  <AlertDescription>{t('apps.versionInUse')}</AlertDescription>
                </Alert>
              )}
            </form>
          </div>

          {(portIssue || (formError && !template.changed)) && (
            <p role="alert" className="shrink-0 border-t px-5 py-2 text-sm text-destructive">
              {portIssue || formError}
            </p>
          )}
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2.5 border-t border-border/80 bg-muted/20 px-4 py-3.5 sm:px-6">
            <label className="mr-auto inline-flex items-center gap-2 text-sm">
              <Switch checked={pinHome} disabled={submitting} onCheckedChange={setPinHome} />
              {t('apps.pinHome')}
            </label>
            <Button type="button" variant="outline" disabled={submitting} onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              form={formId}
              disabled={installBlocked}
              aria-busy={submitting || undefined}
            >
              {submitting && <Spinner />}
              {submitting ? t('apps.installing') : t('apps.startInstall')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <ComposeDiffDialog
        open={diffOpen}
        original={rawCompose}
        modified={composeYaml}
        onClose={() => setDiffOpen(false)}
      />
    </>
  );
}
