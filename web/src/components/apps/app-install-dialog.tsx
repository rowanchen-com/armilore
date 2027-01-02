import { lazy, Suspense, useCallback, useId, useMemo, useState, type SubmitEvent } from 'react';
import { Storefront as Store } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AppDetailDialog } from './app-detail-dialog';
import { AppLogo } from './app-logo';
import { useComposeDraft } from './use-compose-draft';
import { ComposeDiffDialog } from '@/components/apps/compose-diff-dialog';
import { ContainerAdvancedSection } from '@/components/apps/container-options';
import { revealInvalidField } from '@/components/containers/form-validation';
import { ManifestFields } from '@/components/apps/manifest-fields';
import { RuntimeImage } from '@/components/runtimes/runtime-image';
import { runtimeOptions, runtimeProtocol } from '@/components/runtimes/runtime-types';
import { useHostLimits } from '@/components/runtimes/use-host-limits';
import { FormSection } from '@/components/common/form-section';
import { LoadStatus } from '@/components/common/load-status';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DialogPresence,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import type { DockerRequirements } from '@/lib/docker/api';
import { api, ApiRequestError, errorMessage } from '@/lib/api';
import { extensionSelection, splitSelection, validExtensionSelection } from '@/lib/apps/extensions';
import {
  buildActionParams,
  buildInitialFieldValues,
  defaultContainerAdvanced,
  defaultExternalAccess,
  occupiedPorts,
  pickLocalized,
  releaseField,
  releasePayload,
  suggestPorts,
} from '@/lib/apps/fields';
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
  return (
    <DialogPresence>{props.app && <InstallSession {...props} app={props.app} />}</DialogPresence>
  );
}

function InstallSession(props: AppInstallDialogProps & { app: AppPackage }) {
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
  const base = app.id;
  // The suggested name is also the container name. Custom names can occupy
  // a candidate even when there is no Compose project with that name.
  const existing = new Set((installedInstances ?? []).flatMap((i) => [i.name, i.container_name]));
  let candidate = base;
  for (let n = 2; existing.has(candidate); n++) candidate = `${base}-${n}`;
  return candidate;
}

function AppInstallDialogBody({
  app,
  installAction,
  allApps,
  installedInstances,
  storeSettings,
  hostLimits: cachedLimits,
  onClose,
  onSwitchApp,
  onTaskStarted,
}: Omit<AppInstallDialogProps, 'app'> & { app: AppPackage; installAction: AppAction }) {
  const { locale, t } = useI18n();
  const { isAdmin } = useAuth();
  const formId = useId();

  const [docker, setDocker] = useState<DockerRequirements>();
  const checkDocker = useCallback(
    async (read: PollFetcher) => {
      if (isAdmin)
        setDocker(await read<DockerRequirements>('/containers/requirements?compose=true', null));
    },
    [isAdmin],
  );
  const {
    loading: checkingDocker,
    loadError: dockerError,
    refresh: recheckDocker,
  } = usePolling(checkDocker, { pollMs: 0, delayMs: 0 });
  const dockerReady = !!docker?.engine && !!docker.compose;
  const suggestedName = useMemo(
    () => suggestInstanceName(app, installedInstances),
    [app, installedInstances],
  );
  const [editedName, setEditedName] = useState<string>();
  const nameValue = editedName ?? suggestedName;
  const instanceName = nameValue.trim() || suggestedName;
  const fields = installAction.fields ?? [];
  const runtime = runtimeProtocol(app);
  const hasBind = fields.some((field) => field.key === 'bind');
  const selector = fields.find(releaseField);
  const [templateVersion, setTemplateVersion] = useState(app.version);
  const limits = useHostLimits(cachedLimits, true, runtime);
  const { hostLimits } = limits;
  const [defaults] = useState(() => buildInitialFieldValues(app, installAction, templateVersion));
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [advancedDraft, setAdvancedDraft] = useState<ContainerAdvancedConfig>(() =>
    defaultContainerAdvanced(defaultExternalAccess(fields, storeSettings?.install_allow_port)),
  );
  const {
    values: formValues,
    warnings: portWarnings,
    occupied,
    issue: portIssue,
  } = useMemo(
    () =>
      suggestPorts(
        installAction.fields ?? [],
        defaults,
        edits,
        occupiedPorts(installedInstances ?? [], hostLimits?.listening_tcp_ports),
        advancedDraft.extra_ports,
        runtime,
      ),
    [
      installAction.fields,
      defaults,
      edits,
      installedInstances,
      hostLimits?.listening_tcp_ports,
      advancedDraft.extra_ports,
      runtime,
    ],
  );
  const selectedVersion = selector ? formValues[selector.key] : templateVersion;
  const [containerNameSynced, setContainerNameSynced] = useState(true);
  // Follow the suggestion as well as manual edits if the installed list refreshes.
  const advanced = containerNameSynced
    ? { ...advancedDraft, container_name: nameValue }
    : advancedDraft;
  const editCompose = advanced.edit_compose;
  const needsTemplate = editCompose || !!runtime;
  const template = useComposeDraft(app.id, selectedVersion, needsTemplate, storeSettings);
  const { raw: rawCompose, yaml: composeYaml } = template;
  const missingTemplate = !rawCompose.trim() || !template.revision || (runtime && !template.image);
  const composeError =
    (runtime && !app.versions.includes(selectedVersion) && t('apps.releaseUnavailable')) ||
    template.error ||
    (needsTemplate && !template.loading && missingTemplate ? t('apps.composeUnavailable') : '');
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

  const activeConflicts = allApps.filter(
    (other) => other.installed && app.conflicts?.includes(other.id),
  );

  function handleVersionChange(nextVer: string) {
    setTemplateVersion(nextVer);
    setDiffOpen(false);
    setFormError('');
  }

  function handleFieldChange(key: string, value: string) {
    if (key === selector?.key && value !== selectedVersion) setDiffOpen(false);
    setEdits((prev) => ({ ...prev, [key]: value }));
    setFormError('');
  }

  function handleNameChange(value: string) {
    setEditedName(value);
    // Keep an emptied input editable until the next instance-name change.
    if (!advanced.container_name.trim()) setContainerNameSynced(true);
    setFormError('');
  }

  function handleAdvancedChange(next: ContainerAdvancedConfig) {
    if (next.container_name !== advanced.container_name) {
      setContainerNameSynced(next.container_name === nameValue);
    }
    setAdvancedDraft(next);
    setFormError('');
  }

  const primaryFields = fields.filter((f) => f.key !== 'bind' && (!runtime || f !== selector));
  const installBlocked =
    !isAdmin ||
    storeSettings?.last_sync_status === 'syncing' ||
    template.loading ||
    (editCompose && template.changed) ||
    !!composeError ||
    !dockerReady ||
    !!dockerError ||
    checkingDocker ||
    submitting ||
    !!portIssue ||
    activeConflicts.length > 0 ||
    missingDeps.length > 0;
  async function handleSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (installBlocked) return;

    const params = buildActionParams(fields, formValues, advanced);
    if (
      app.extensions &&
      app.capabilities.includes('runtime.extensions') &&
      Object.hasOwn(params, 'extensions')
    ) {
      const { selected } = extensionSelection(
        splitSelection(params.extensions),
        app.extensions,
        selectedVersion,
      );
      if (!validExtensionSelection(selected, app.extensions)) {
        setFormError(t('apps.extensions.invalid'));
        return;
      }
      params.extensions = selected.join(',');
    }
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
        name: instanceName,
        ...releasePayload(selectedVersion, selector, params),
        advanced: { ...advanced, container_name: advanced.container_name.trim() || instanceName },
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
      } else recheckDocker();
    } finally {
      setSubmitting(false);
    }
  }

  const modalWidthClass = editCompose ? 'max-w-3xl' : 'max-w-2xl';

  return (
    <>
      <Dialog open onOpenChange={(open) => !open && !submitting && onClose()}>
        <DialogContent
          drawer
          aria-describedby={undefined}
          showCloseButton={!submitting}
          allowOutsideInteraction={!submitting}
          onEscapeKeyDown={(e) => {
            if (submitting) e.preventDefault();
          }}
          className={cn('transition-[max-width] duration-200', modalWidthClass)}
        >
          <div className="flex shrink-0 items-center gap-3.5 border-b border-border/80 px-6 py-4 pr-14">
            {app.has_logo ? (
              <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-muted/35 p-1.5 dark:bg-white/94">
                <AppLogo
                  appId={app.id}
                  alt={app.name}
                  className="size-full object-contain"
                  fallback={<Store className="size-5 text-primary" />}
                />
              </div>
            ) : (
              <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-primary">
                <Store className="size-5" />
              </div>
            )}

            <DialogTitle className="flex min-w-0 flex-1 flex-wrap items-center gap-2 leading-snug tracking-[-0.015em] text-foreground">
              <span className="wrap-anywhere">
                {runtime
                  ? t('runtime.create') + ' · ' + app.name
                  : t('apps.installModalTitle', { app: app.name })}
              </span>
            </DialogTitle>
          </div>

          <DialogBody className="[overflow-wrap:anywhere]">
            {isAdmin &&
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
                <div
                  role="status"
                  className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border/80 bg-muted/30 px-3.5 py-2 text-sm text-muted-foreground"
                >
                  <Badge variant="success">{t('containers.dockerReady')}</Badge>
                  <span className="font-mono text-xs tabular-nums">Docker {docker.engine}</span>
                  {docker.compose && (
                    <span className="font-mono text-xs tabular-nums">Compose {docker.compose}</span>
                  )}
                </div>
              ) : (
                <Suspense fallback={<Spinner />}>
                  <ContainerRequirements
                    requirements={docker}
                    retry={recheckDocker}
                    checking={checkingDocker}
                  />
                </Suspense>
              ))}
            {limits.loadError && (
              <LoadStatus
                ready
                error={t('apps.port') + ' · ' + limits.loadError}
                refreshing={limits.loading}
                onRefresh={limits.refresh}
              />
            )}
            <form
              id={formId}
              onSubmit={(e) => void handleSubmit(e)}
              className="space-y-4"
              onInvalidCapture={revealInvalidField}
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
                  </AlertDescription>
                </Alert>
              )}

              <FormSection>
                <div className="space-y-1.5">
                  <Label htmlFor={`${formId}-name`}>
                    <span className="text-destructive" aria-hidden="true">
                      *
                    </span>
                    {t('apps.instanceName')}
                  </Label>
                  <Input
                    id={`${formId}-name`}
                    autoFocus
                    value={nameValue}
                    maxLength={64}
                    pattern="[a-z0-9][a-z0-9_\-]*"
                    title={t('apps.composeNameHint')}
                    required
                    disabled={submitting}
                    placeholder={t('apps.instanceNamePlaceholder')}
                    onChange={(e) => handleNameChange(e.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">{t('apps.composeNameHint')}</p>
                </div>

                {runtime ? (
                  <RuntimeImage
                    app={app}
                    version={selectedVersion}
                    image={template.image}
                    extensions={formValues.extensions}
                    loading={template.loading}
                    error={composeError}
                    retry={template.retry}
                    disabled={submitting}
                    onSelect={(value) =>
                      selector ? handleFieldChange(selector.key, value) : handleVersionChange(value)
                    }
                  />
                ) : (
                  !selector &&
                  app.versions.length > 1 && (
                    <div className="space-y-1.5">
                      <Label htmlFor={`${formId}-ver`}>
                        <span className="text-destructive" aria-hidden="true">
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
                  )
                )}

                <ManifestFields
                  app={app}
                  accountLabel={instanceName}
                  version={selectedVersion}
                  portWarnings={portWarnings}
                  fields={primaryFields}
                  values={formValues}
                  onChange={handleFieldChange}
                  disabled={submitting}
                />
              </FormSection>

              <ContainerAdvancedSection
                runtime={runtimeOptions(app, fields)}
                occupied={occupied}
                hasBind={hasBind}
                showRemark={!fields.some((f) => f.key === 'remark')}
                containerNamePlaceholder={t('apps.containerNamePlaceholder', { id: instanceName })}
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
                      <span className="text-sm text-destructive wrap-anywhere">{composeError}</span>
                      <Button type="button" size="sm" variant="outline" onClick={template.retry}>
                        {t('common.refresh')}
                      </Button>
                    </div>
                  ) : null
                }
                onShowDiff={rawCompose ? () => setDiffOpen(true) : undefined}
                hostLimits={hostLimits}
                disabled={submitting}
              />
            </form>
          </DialogBody>

          {(portIssue || (formError && !(editCompose && template.changed))) && (
            <p role="alert" className="shrink-0 border-t px-6 py-2.5 text-sm text-destructive">
              {portIssue ? t(portIssue) : formError}
            </p>
          )}
          <DialogFooter className="flex-wrap items-center gap-2.5 bg-muted/20">
            <label className="mr-auto inline-flex cursor-pointer items-center gap-2 text-sm select-none">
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
              {submitting
                ? t('apps.installing')
                : t(runtime ? 'common.create' : 'apps.startInstall')}
            </Button>
          </DialogFooter>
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
