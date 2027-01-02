import { useEffect, useId, useMemo, useState, type SubmitEvent } from 'react';
import { PencilSimple as Pencil } from '@phosphor-icons/react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';

import { AppParamsDetail } from './app-params-detail';
import { ConfigHistory } from './config-history';
import { ComposeDiffDialog } from '@/components/apps/compose-diff-dialog';
import { ContainerAdvancedSection } from '@/components/apps/container-options';
import { revealInvalidField } from '@/components/containers/form-validation';
import { FormField, FormSection } from '@/components/common/form-section';
import { LoadStatus } from '@/components/common/load-status';
import { SettingSwitch } from '@/components/common/setting-switch';
import { ManifestFields } from '@/components/apps/manifest-fields';
import { RuntimeImage } from '@/components/runtimes/runtime-image';
import { runtimeOptions, runtimeProtocol, runtimeTab } from '@/components/runtimes/runtime-types';
import { useHostLimits } from '@/components/runtimes/use-host-limits';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DialogPresence } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { AppDialog } from '@/components/apps/app-dialog';
import { Spinner } from '@/components/ui/spinner';
import { useAuth } from '@/hooks/use-auth';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { useRequestReview } from '@/hooks/use-request-review';
import { api, ApiRequestError, errorMessage } from '@/lib/api';
import { canonicalIp } from '@/lib/network';
import {
  compatibilityMessage,
  isWebEngine,
  packageForInstance,
  resolveMountPath,
  seriesRuntime,
  validWebUI,
} from '@/lib/apps/instances';
import {
  buildActionParams,
  defaultContainerAdvanced,
  defaultExternalAccess,
  occupiedPorts,
  suggestPorts,
  pickLocalized,
  releaseField,
} from '@/lib/apps/fields';
import {
  type AppPackage,
  type AppSavedConfig,
  type ContainerAdvancedConfig,
  type HostLimits,
  type InstalledAppInstance,
} from '@/lib/apps/types';

interface AppParamsDialogProps {
  instance: InstalledAppInstance | null;
  pkg: AppPackage | null;
  hostLimits: HostLimits | null;
  installedInstances?: InstalledAppInstance[];
  initialEdit?: boolean;
  onOpenExtensions?: () => void;
  onClose: () => void;
  onUpdated: () => Promise<void>;
  onTaskStarted: (taskId: number, title: string) => void;
}

export function AppParamsDialog(props: AppParamsDialogProps) {
  const pkg = useMemo(
    () => packageForInstance(props.instance, props.pkg),
    [props.instance, props.pkg],
  );
  return (
    <DialogPresence>
      {props.instance && pkg && (
        <AppParamsDialogBody
          key={`${props.instance.install_id}:${props.initialEdit ? 'edit' : 'view'}`}
          {...props}
          instance={props.instance}
          pkg={pkg}
        />
      )}
    </DialogPresence>
  );
}

function splitUrl(url: string): { proto: 'http://' | 'https://'; rest: string } {
  if (/^https:\/\//i.test(url)) return { proto: 'https://', rest: url.slice(8) };
  if (/^http:\/\//i.test(url)) return { proto: 'http://', rest: url.slice(7) };
  return { proto: 'http://', rest: url };
}

function AppParamsDialogBody({
  instance,
  pkg,
  hostLimits: cachedLimits,
  installedInstances,
  initialEdit = false,
  onOpenExtensions,
  onClose,
  onUpdated,
  onTaskStarted,
}: Omit<AppParamsDialogProps, 'instance' | 'pkg'> & {
  instance: InstalledAppInstance;
  pkg: AppPackage;
}) {
  const { locale, t } = useI18n();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const { isAdmin } = useAuth();
  const formId = useId();

  const displayName =
    instance.name && instance.name !== instance.package
      ? `${instance.app_name} (${instance.name})`
      : instance.app_name;
  const installAction = useMemo(
    () => instance.actions.find((a) => a.id === 'install'),
    [instance.actions],
  );
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [retry, setRetry] = useState(0);
  const [config, setConfig] = useState<AppSavedConfig | null>(null);
  const legacyContainerName = instance.container_name || instance.name;
  const savedContainerName = config?.advanced.container_name.trim() ?? '';
  const [editRequested, setEditing] = useState(initialEdit);
  const issue = compatibilityMessage(t, instance.unavailable);
  const canEdit = isAdmin && instance.runner_available && !!config?.config_revision && !issue;
  const editing = canEdit && editRequested;
  const [useNewRecipe, setUseNewRecipe] = useState(false);
  const recipe = editing && useNewRecipe ? config?.recipe_update : undefined;
  const template = recipe?.compose ?? config?.raw_compose;
  const installFields = recipe?.fields ?? installAction?.fields ?? [];
  const runtime = runtimeProtocol(instance);
  const editableFields = installFields.filter(
    (field) => !field.install_only && !releaseField(field),
  );
  const initialFields = installFields.filter((field) => field.install_only && !releaseField(field));
  const limits = useHostLimits(cachedLimits, editing, runtime);
  const { review: inventory } = useRequestReview<InstalledAppInstance[]>(
    '/apps/installed',
    editing && !installedInstances,
    { timeout: 10000 },
  );
  const { hostLimits } = limits;

  // Inline WebUI URL editor state
  const [editingWebUI, setEditingWebUI] = useState(false);
  const [webUIProto, setWebUIProto] = useState<'http://' | 'https://'>('http://');
  const [webUIRest, setWebUIRest] = useState('');
  const [savingWebUI, setSavingWebUI] = useState(false);

  // Edit-mode form state
  const [formValues, setFormValues] = useState<Record<string, string>>({});
  const [advanced, setAdvanced] = useState<ContainerAdvancedConfig>(() =>
    defaultContainerAdvanced(),
  );
  // Only newly introduced bindings get automatic suggestions. Saved values
  // and a restored snapshot are explicit choices, even if a port is busy.
  const {
    values: editableValues,
    warnings: portWarnings,
    occupied,
    issue: portIssue,
  } = suggestPorts(
    editableFields,
    Object.fromEntries(
      editableFields.map((field) => [field.key, config?.params[field.key] ?? field.default ?? '']),
    ),
    formValues,
    occupiedPorts(installedInstances ?? inventory ?? [], hostLimits?.listening_tcp_ports, instance),
    advanced.extra_ports,
    runtime,
  );
  const hasBind = editableFields.some((field) => field.key === 'bind');
  const previousBind =
    (config?.advanced.allow_port && config.advanced.specify_ip.trim()) ||
    config?.params.bind ||
    '0.0.0.0';
  const nextBind = advanced.allow_port ? advanced.specify_ip.trim() || '0.0.0.0' : '127.0.0.1';
  const enginePortChange =
    isWebEngine(instance) &&
    ((hasBind && canonicalIp(previousBind) !== canonicalIp(nextBind)) ||
      (editableValues.http_port &&
        editableValues.http_port !== (config?.params.http_port ?? '80')) ||
      (editableValues.https_port &&
        editableValues.https_port !== (config?.params.https_port ?? '443')));
  const [composeYaml, setComposeYaml] = useState('');
  // An empty name in an old snapshot explicitly restores the Compose project name.
  const [snapshotContainerName, setSnapshotContainerName] = useState<string>();
  const fallbackContainerName = snapshotContainerName ?? savedContainerName;
  const [diff, setDiff] = useState<'recipe' | 'draft'>();
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const busy = submitting || savingWebUI;

  useEffect(() => {
    let active = true;
    api
      .get<AppSavedConfig>(`/apps/installed/${instance.install_id}/config`, true)
      .then((res) => {
        if (!active) return;
        setConfig(res);
        setFormValues(res.params);
        setAdvanced(res.advanced);
        setComposeYaml(res.advanced.edit_compose ? res.docker_compose : res.raw_compose);
        const split = splitUrl(res.web_ui);
        setWebUIProto(split.proto);
        setWebUIRest(split.rest);
      })
      .catch((err: unknown) => {
        if (active) setLoadError(errorMessage(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [instance.install_id, retry]);

  function switchRecipe(enabled: boolean) {
    if (!config?.recipe_update) return;
    setUseNewRecipe(enabled);
    const next = { ...config.advanced };
    const values = { ...config.params };
    if (enabled) {
      if (!values.bind) next.allow_port = defaultExternalAccess(config.recipe_update.fields);
      if (
        !values.remark &&
        next.remark &&
        config.recipe_update.fields.some((f) => f.key === 'remark')
      ) {
        values.remark = next.remark;
        next.remark = '';
      }
      next.edit_compose = false;
    }
    setFormValues(values);
    setAdvanced(next);
    setComposeYaml(
      enabled
        ? config.recipe_update.compose
        : next.edit_compose
          ? config.docker_compose
          : config.raw_compose,
    );
    const split = splitUrl(config.web_ui);
    setWebUIProto(split.proto);
    setWebUIRest(split.rest);
    setFormError('');
    setSnapshotContainerName(undefined);
  }

  const nextUrl = webUIRest.trim() ? `${webUIProto}${webUIRest.trim()}` : '';
  const invalidUrl = !validWebUI(nextUrl);
  const changedUrl = nextUrl !== config?.web_ui;
  async function manageExtensions() {
    if (!config || busy || !runtime) return;
    const changed =
      changedUrl ||
      useNewRecipe ||
      formValues !== config.params ||
      advanced !== config.advanced ||
      composeYaml !== (config.advanced.edit_compose ? config.docker_compose : config.raw_compose);
    if (
      changed &&
      !(await confirm({
        title: t('fs.discard'),
        confirmText: t('fs.discardConfirm'),
        destructive: true,
      }))
    )
      return;
    onClose();
    if (onOpenExtensions) onOpenExtensions();
    else {
      const params = new URLSearchParams({
        tab: runtimeTab(runtime),
        instance: String(instance.install_id),
        view: 'extensions',
      });
      void navigate('/runtimes?' + params);
    }
  }
  async function saveWebUI() {
    if (!isAdmin || savingWebUI || invalidUrl) return;
    setSavingWebUI(true);
    try {
      await api.put(`/apps/installed/${instance.install_id}/config`, {
        web_ui_only: true,
        web_ui: nextUrl,
      });
      setConfig((prev) => (prev ? { ...prev, web_ui: nextUrl } : prev));
      setEditingWebUI(false);
      await onUpdated();
      toast.success(t('common.changesSaved'));
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSavingWebUI(false);
    }
  }

  function handleFieldChange(key: string, value: string) {
    setFormValues((prev) => ({ ...prev, [key]: value }));
    setFormError('');
  }

  function handleAdvancedChange(next: ContainerAdvancedConfig) {
    setAdvanced(next);
    setFormError('');
  }

  async function handleSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (
      !editing ||
      submitting ||
      portIssue ||
      (changedUrl && invalidUrl) ||
      !config?.config_revision
    )
      return;

    const params = buildActionParams(editableFields, editableValues, advanced);
    const missing = editableFields.filter((f) => f.required && !params[f.key].trim());
    if (missing.length > 0) {
      const names = missing.map((f) => pickLocalized(f.label, locale, f.key));
      setFormError(t('apps.requiredFields', { fields: names.join(', ') }));
      return;
    }
    if (advanced.edit_compose && !composeYaml.trim()) {
      setFormError(t('apps.composeEmpty'));
      return;
    }

    setSubmitting(true);
    setFormError('');
    try {
      const res = await api.put<{ id: number; status: string }>(
        `/apps/installed/${instance.install_id}/config`,
        {
          params,
          revision: config.config_revision,
          recipe_revision: recipe?.revision,
          web_ui: changedUrl ? nextUrl : undefined,
          advanced: {
            ...advanced,
            container_name: advanced.container_name.trim() || fallbackContainerName,
          },
          docker_compose: advanced.edit_compose ? composeYaml : undefined,
        },
      );
      toast.success(t('apps.actionQueued'));
      onClose();
      onTaskStarted(res.id, t('apps.paramsModalTitle', { app: displayName }));
    } catch (err) {
      setFormError(
        err instanceof ApiRequestError &&
          err.status === 409 &&
          (err.message === 'application recipe changed, review settings again' ||
            err.message === 'Compose files or parameters changed, reopen the application settings')
          ? t('apps.snap.stale')
          : errorMessage(err),
      );
    } finally {
      setSubmitting(false);
    }
  }

  const urlEditor = (
    <div className="flex flex-wrap items-center gap-1.5">
      <NativeSelect
        aria-label={t('common.protocol')}
        disabled={busy}
        value={webUIProto}
        onChange={(e) => setWebUIProto(e.target.value === 'https://' ? 'https://' : 'http://')}
        wrapperClassName="w-[96px] shrink-0"
      >
        <NativeSelectOption value="http://">http://</NativeSelectOption>
        <NativeSelectOption value="https://">https://</NativeSelectOption>
      </NativeSelect>
      <Input
        id={formId + '-url'}
        value={webUIRest}
        disabled={busy}
        placeholder={t('apps.webUIPlaceholder')}
        aria-invalid={invalidUrl}
        aria-describedby={invalidUrl ? formId + '-url-error' : undefined}
        onChange={(e) => {
          const value = e.target.value;
          if (/^https?:\/\//i.test(value.trim())) {
            const { proto, rest } = splitUrl(value.trim());
            setWebUIProto(proto);
            setWebUIRest(rest);
          } else setWebUIRest(value);
        }}
        className="min-w-0 flex-1 font-mono text-sm"
      />
      {!editing && (
        <Button
          type="button"
          size="default"
          className="shrink-0"
          disabled={savingWebUI || invalidUrl}
          onClick={() => void saveWebUI()}
        >
          {t('common.save')}
        </Button>
      )}
      {invalidUrl && (
        <p id={formId + '-url-error'} role="alert" className="w-full text-xs text-destructive">
          {t('apps.invalidWebUI')}
        </p>
      )}
    </div>
  );

  return (
    <AppDialog
      drawer
      onClose={onClose}
      title={t('apps.paramsModalTitle', { app: displayName })}
      busy={busy}
      actions={
        canEdit && !loading ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setEditing((v) => !v);
              setEditingWebUI(false);
              setFormError('');
            }}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[7px] border border-border-strong bg-card px-3 text-sm font-medium text-foreground shadow-[0_1px_1px_rgba(16,18,24,0.03)] transition-colors hover:border-foreground/40 hover:bg-muted/70 disabled:pointer-events-none disabled:opacity-50 dark:shadow-none"
          >
            {!editing && <Pencil className="size-3.5" />}
            {editing ? t('apps.detail') : t('apps.editParams')}
          </button>
        ) : null
      }
    >
      <div className="min-h-0 min-w-0 flex-auto space-y-5 overflow-y-auto px-5 py-4 sm:px-6">
        {issue && (
          <Alert variant="warning">
            <AlertDescription>{issue}</AlertDescription>
          </Alert>
        )}
        {config?.compose_changed && (
          <Alert variant="warning">
            <AlertDescription>{t('apps.composeChanged')}</AlertDescription>
          </Alert>
        )}
        {editing && limits.loadError && (
          <LoadStatus
            ready
            error={t('apps.port') + ' · ' + limits.loadError}
            refreshing={limits.loading}
            onRefresh={limits.refresh}
          />
        )}
        {!loading && !!config && !config.config_revision && (
          <Alert variant="warning">
            <AlertDescription>{config.config_error || t('apps.snap.noRevision')}</AlertDescription>
          </Alert>
        )}
        {loading ? (
          <div className="flex items-center justify-center py-16 text-muted-foreground">
            <Spinner className="size-5" />
          </div>
        ) : loadError ? (
          <Alert variant="destructive">
            <AlertDescription>
              {loadError}
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setLoading(true);
                  setLoadError('');
                  setRetry((n) => n + 1);
                }}
              >
                {t('common.refresh')}
              </Button>
            </AlertDescription>
          </Alert>
        ) : !editing ? (
          <AppParamsDetail
            instance={instance}
            config={config}
            busy={busy}
            hostLimits={hostLimits}
            editingWebUI={editingWebUI}
            onEditWebUI={() => setEditingWebUI(true)}
            urlEditor={urlEditor}
            onClose={onClose}
          />
        ) : (
          <form
            id={formId}
            onSubmit={(e) => void handleSubmit(e)}
            onInvalidCapture={revealInvalidField}
            className="space-y-5"
          >
            <Alert variant="warning">
              <AlertDescription className="space-y-1 text-sm">
                <p>{t('apps.reconfigureWarn')}</p>
                {config?.advanced.edit_compose && !advanced.edit_compose && (
                  <p>{t('apps.resetComposeWarn')}</p>
                )}
                {enginePortChange && <p>{t('apps.enginePortChange')}</p>}
              </AlertDescription>
            </Alert>
            {config?.recipe_update && (
              <FormSection>
                <SettingSwitch
                  label={t('apps.useNewRecipe')}
                  description={t('apps.useNewRecipeHint')}
                  checked={useNewRecipe}
                  disabled={busy}
                  onCheckedChange={switchRecipe}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => setDiff('recipe')}
                >
                  {t('apps.compareRecipe')}
                </Button>
              </FormSection>
            )}

            {snapshotContainerName !== undefined && (
              <Alert>
                <AlertDescription>{t('apps.snap.draftNote')}</AlertDescription>
              </Alert>
            )}
            {installFields.some(releaseField) && (
              <p className="text-sm text-muted-foreground">
                {seriesRuntime(instance)
                  ? t('apps.seriesRebuild')
                  : t('apps.managedImage', {
                      tag: config?.params.tag || instance.image_tag || instance.version,
                    })}
              </p>
            )}
            {!!initialFields.length && (
              <p className="text-sm text-muted-foreground">
                {t('apps.initialFields', {
                  fields: initialFields
                    .map((field) => pickLocalized(field.label, locale, field.key))
                    .join(', '),
                })}
              </p>
            )}
            <FormSection>
              {runtime && (
                <>
                  <FormField label={t('common.name')} htmlFor={formId + '-name'}>
                    <Input readOnly id={formId + '-name'} value={instance.name} />
                  </FormField>
                  <RuntimeImage
                    app={pkg}
                    version={config?.params.tag || instance.image_tag || instance.version}
                    image={config?.image}
                    customLayer={config?.custom_layer}
                  />
                </>
              )}
              {initialFields
                .filter((field) => field.key === 'site_dir')
                .map((field) => (
                  <FormField
                    key={field.key}
                    label={pickLocalized(field.label, locale, field.key)}
                    htmlFor={formId + field.key}
                  >
                    <Input
                      id={formId + field.key}
                      readOnly
                      value={resolveMountPath(
                        config?.params[field.key] ?? field.default ?? '',
                        hostLimits?.root_dir,
                        instance.name,
                      )}
                    />
                  </FormField>
                ))}
              <ManifestFields
                key={recipe?.revision ?? 'installed'}
                app={pkg}
                version={instance.version}
                portWarnings={portWarnings}
                fields={editableFields.filter((field) => field.key !== 'bind')}
                values={editableValues}
                onChange={handleFieldChange}
                disabled={submitting}
              />
              {runtime && instance.capabilities.includes('runtime.extensions') && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="flex-1 basis-52 text-xs text-muted-foreground">
                    {t('runtime.manageExtensions')}
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy || !!instance.running_task_id}
                    onClick={() => void manageExtensions()}
                  >
                    {t('apps.tab.extensions')}
                  </Button>
                </div>
              )}
              <FormField label={t('apps.webUI')} htmlFor={formId + '-url'}>
                {urlEditor}
              </FormField>
            </FormSection>

            <ContainerAdvancedSection
              runtime={runtimeOptions(instance, installFields)}
              occupied={occupied}
              hasBind={hasBind}
              showRemark={!installFields.some((field) => field.key === 'remark')}
              containerNamePlaceholder={fallbackContainerName || legacyContainerName}
              config={advanced}
              onChange={handleAdvancedChange}
              composeYaml={composeYaml}
              onComposeChange={setComposeYaml}
              rawComposeTemplate={template}
              onShowDiff={template ? () => setDiff('draft') : undefined}
              hostLimits={hostLimits}
              disabled={submitting}
            />

            {formError && !portIssue && (
              <Alert variant="destructive">
                <AlertDescription>{formError}</AlertDescription>
              </Alert>
            )}
          </form>
        )}
      </div>

      {editing && portIssue && (
        <p role="alert" className="shrink-0 border-t px-6 py-2.5 text-sm text-destructive">
          {t(portIssue)}
        </p>
      )}
      <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t px-5 py-3 justify-end">
        {isAdmin && config?.config_revision && (
          <div className="mr-auto">
            <ConfigHistory
              mode="compose"
              instance={instance}
              disabled={busy || editingWebUI}
              revision={config.config_revision}
              onDraft={(draft) => {
                setUseNewRecipe(false);
                setFormValues(draft.params);
                setAdvanced(draft.advanced);
                setComposeYaml(draft.docker_compose);
                setSnapshotContainerName(draft.advanced.container_name.trim());
                setFormError('');
                setEditing(true);
              }}
            />
          </div>
        )}
        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
          {editing ? t('common.cancel') : t('common.close')}
        </Button>
        {editing && (
          <Button
            type="submit"
            form={formId}
            disabled={submitting || !!portIssue || (changedUrl && invalidUrl)}
            aria-busy={submitting || undefined}
          >
            {submitting && <Spinner />}
            {t('apps.saveAndRebuild')}
          </Button>
        )}
      </footer>

      <ComposeDiffDialog
        open={!!diff}
        original={diff === 'recipe' ? (config?.docker_compose ?? '') : (template ?? '')}
        modified={diff === 'recipe' ? (config?.recipe_update?.compose ?? '') : composeYaml}
        onClose={() => setDiff(undefined)}
      />
    </AppDialog>
  );
}
