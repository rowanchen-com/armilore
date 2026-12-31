import {
  compatibilityMessage,
  isContainerApp,
  packageForInstance,
  resolveMountPath,
} from '@/lib/apps/instances';
import { useEffect, useId, useMemo, useState, type SubmitEvent } from 'react';
import {
  ArrowSquareOut as ExternalLink,
  Eye,
  EyeSlash as EyeOff,
  FolderOpen,
  PencilSimple as Pencil,
} from '@phosphor-icons/react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';

import { ConfigHistory } from './config-history';
import { ComposeDiffDialog } from '@/components/apps/compose-diff-dialog';
import { ContainerAdvancedSection } from '@/components/apps/container-options';
import { ManifestFields } from '@/components/apps/manifest-fields';
import { CopyButton } from '@/components/common/copy-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { AppDialog } from '@/components/apps/app-dialog';
import { Spinner } from '@/components/ui/spinner';
import { useAuth } from '@/hooks/use-auth';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, ApiRequestError, errorMessage } from '@/lib/api';
import {
  buildActionParams,
  defaultContainerAdvanced,
  pickLocalized,
  portError,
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
  initialEdit?: boolean;
  onClose: () => void;
  onUpdated: () => Promise<void>;
  onTaskStarted: (taskId: number, title: string) => void;
}

export function AppParamsDialog(props: AppParamsDialogProps) {
  const pkg = useMemo(
    () => packageForInstance(props.instance, props.pkg),
    [props.instance, props.pkg],
  );
  if (!props.instance || !pkg) return null;
  return (
    <AppParamsDialogBody
      key={`${props.instance.install_id}:${props.initialEdit ? 'edit' : 'view'}`}
      {...props}
      instance={props.instance}
      pkg={pkg}
    />
  );
}

function splitUrl(url: string): { proto: 'http://' | 'https://'; rest: string } {
  if (url.startsWith('https://')) return { proto: 'https://', rest: url.slice(8) };
  if (url.startsWith('http://')) return { proto: 'http://', rest: url.slice(7) };
  return { proto: 'http://', rest: url };
}

function AppParamsDialogBody({
  instance,
  pkg,
  hostLimits,
  initialEdit = false,
  onClose,
  onUpdated,
  onTaskStarted,
}: Omit<AppParamsDialogProps, 'instance' | 'pkg'> & {
  instance: InstalledAppInstance;
  pkg: AppPackage;
}) {
  const { locale, t } = useI18n();
  const { isAdmin } = useAuth();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const formId = useId();

  const containerMode = isContainerApp(instance);
  const displayName =
    instance.name && instance.name !== instance.package
      ? `${instance.app_name} (${instance.name})`
      : instance.app_name;
  const installAction = useMemo(
    () => instance.actions.find((a) => a.id === 'install'),
    [instance.actions],
  );
  const installFields = useMemo(() => installAction?.fields ?? [], [installAction]);
  const editableFields = installFields.filter(
    (field) => !field.install_only && !releaseField(field),
  );
  const initialFields = installFields.filter((field) => field.install_only && field.key !== 'tag');

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [retry, setRetry] = useState(0);
  const [config, setConfig] = useState<AppSavedConfig | null>(null);
  const [editRequested, setEditing] = useState(initialEdit);
  const issue = containerMode ? compatibilityMessage(t, instance.unavailable) : '';
  const canEdit = isAdmin && containerMode && !!config?.config_revision && !issue;
  const editing = canEdit && editRequested;
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});

  // Inline WebUI URL editor state
  const [editingWebUI, setEditingWebUI] = useState(false);
  const [webUIProto, setWebUIProto] = useState<'http://' | 'https://'>('http://');
  const [webUIRest, setWebUIRest] = useState('');
  const [savingWebUI, setSavingWebUI] = useState(false);

  // Edit-mode form state
  const [formValues, setFormValues] = useState<Record<string, string>>({});
  const editableValues = Object.fromEntries(
    editableFields.map((field) => [
      field.key,
      formValues[field.key] ??
        config?.params[field.key] ??
        (field.version_default ? (config?.version ?? instance.version) : (field.default ?? '')),
    ]),
  );
  const [advanced, setAdvanced] = useState<ContainerAdvancedConfig>(() =>
    defaultContainerAdvanced(),
  );
  const [composeYaml, setComposeYaml] = useState('');
  const [fromHistory, setFromHistory] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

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

  async function saveWebUI() {
    if (!isAdmin || savingWebUI) return;
    const nextUrl = webUIRest.trim() ? `${webUIProto}${webUIRest.trim()}` : '';
    setSavingWebUI(true);
    try {
      await api.put(`/apps/installed/${instance.install_id}/config`, {
        web_ui_only: true,
        web_ui: nextUrl,
      });
      setConfig((prev) => (prev ? { ...prev, web_ui: nextUrl } : prev));
      setEditingWebUI(false);
      await onUpdated();
      toast.success(t('common.success'));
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

  const rebuildWarning = t(
    containerMode && config?.advanced?.edit_compose && !advanced.edit_compose
      ? 'apps.resetComposeWarn'
      : 'apps.reconfigureWarn',
  );

  async function handleSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!editing || submitting || !config?.config_revision) return;

    const params = buildActionParams(
      editableFields,
      editableValues,
      containerMode ? advanced : undefined,
    );
    const issue = portError(params, t);
    if (issue) {
      setFormError(issue);
      return;
    }
    const missing = editableFields.filter((f) => f.required && !params[f.key].trim());
    if (missing.length > 0) {
      const names = missing.map((f) => pickLocalized(f.label, locale, f.key));
      setFormError(t('apps.requiredFields', { fields: names.join(', ') }));
      return;
    }
    if (containerMode && advanced.edit_compose && !composeYaml.trim()) {
      setFormError(t('apps.composeEmpty'));
      return;
    }

    const ok = await confirm({
      title: t('apps.saveAndRebuild'),
      description: rebuildWarning,
      confirmText: t('apps.saveAndRebuild'),
    });
    if (!ok) return;

    setSubmitting(true);
    setFormError('');
    try {
      const res = await api.put<{ id: number; status: string }>(
        `/apps/installed/${instance.install_id}/config`,
        {
          params,
          revision: config.config_revision,
          advanced: containerMode ? advanced : undefined,
          docker_compose: containerMode && advanced.edit_compose ? composeYaml : undefined,
        },
      );
      toast.success(t('apps.actionQueued'));
      onClose();
      onTaskStarted(res.id, t('apps.paramsModalTitle', { app: displayName }));
    } catch (err) {
      setFormError(
        err instanceof ApiRequestError && err.status === 409
          ? t('apps.snap.stale')
          : errorMessage(err),
      );
    } finally {
      setSubmitting(false);
    }
  }

  const effectiveWebUI =
    config?.web_ui ||
    (instance.port && hostLimits?.host_ip ? `http://${hostLimits.host_ip}:${instance.port}` : '');

  return (
    <AppDialog
      onClose={onClose}
      title={t('apps.paramsModalTitle', { app: displayName })}
      busy={submitting}
      actions={
        canEdit && !loading ? (
          <button
            type="button"
            disabled={submitting}
            onClick={() => {
              setEditing((v) => !v);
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
        {containerMode && !loading && !!config && !config.config_revision && (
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
          <div className="w-full min-w-0 space-y-5">
            <div className="w-full overflow-hidden rounded-[8px] border border-border bg-card">
              <table className="w-full border-collapse text-sm">
                <tbody className="divide-y divide-border">
                  <tr>
                    <th className="w-[180px] border-r border-border bg-muted/55 px-4 py-3.5 text-left font-semibold text-subtle-foreground">
                      {t('apps.webUI')}
                    </th>
                    <td className="px-4 py-3.5 text-foreground">
                      {!editingWebUI ? (
                        <div className="flex flex-wrap items-center gap-2.5">
                          {effectiveWebUI && (
                            <a
                              href={effectiveWebUI}
                              target="_blank"
                              rel="noreferrer"
                              title={effectiveWebUI}
                              className="inline-flex items-center gap-1 font-mono text-sm break-all text-primary hover:underline"
                            >
                              <span>{effectiveWebUI}</span>
                              <ExternalLink className="size-3.5 shrink-0" />
                            </a>
                          )}
                          {isAdmin && (
                            <Button
                              type="button"
                              variant="outline"
                              size="default"
                              className="shrink-0"
                              onClick={() => setEditingWebUI(true)}
                            >
                              {t('apps.webUICustom')}
                            </Button>
                          )}
                        </div>
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <NativeSelect
                            aria-label={t('common.protocol')}
                            value={webUIProto}
                            onChange={(e) =>
                              setWebUIProto(e.target.value === 'https://' ? 'https://' : 'http://')
                            }
                            wrapperClassName="w-[96px] shrink-0"
                          >
                            <NativeSelectOption value="http://">http://</NativeSelectOption>
                            <NativeSelectOption value="https://">https://</NativeSelectOption>
                          </NativeSelect>
                          <Input
                            value={webUIRest}
                            placeholder={t('apps.webUIPlaceholder')}
                            onChange={(e) => setWebUIRest(e.target.value)}
                            className="min-w-0 flex-1 font-mono text-sm"
                          />
                          <Button
                            type="button"
                            size="default"
                            className="shrink-0"
                            disabled={savingWebUI}
                            onClick={() => void saveWebUI()}
                          >
                            {t('common.save')}
                          </Button>
                        </div>
                      )}
                    </td>
                  </tr>

                  {installFields.map((field) => {
                    const installedValue = releaseField(field)
                      ? (config?.version ?? instance.version)
                      : (config?.params[field.key] ?? '');
                    const val =
                      containerMode &&
                      field.key === 'bind' &&
                      config?.advanced?.allow_port &&
                      config.advanced.specify_ip?.trim()
                        ? config.advanced.specify_ip.trim()
                        : installedValue;
                    const isPwd = field.type === 'password';
                    const showPwd = Boolean(revealed[field.key]);
                    const displayVal =
                      field.type === 'multiple'
                        ? val
                            .split(',')
                            .map((item) => {
                              const [key, version] = item.split(':');
                              const name = pickLocalized(field.display?.[key], locale, key);
                              return version ? name + ' ' + version : name;
                            })
                            .join(' · ')
                        : pickLocalized(field.display?.[val], locale, val);
                    return (
                      <tr key={field.key}>
                        <th className="w-[180px] border-r border-border bg-muted/55 px-4 py-3.5 text-left font-semibold text-subtle-foreground">
                          {pickLocalized(field.label, locale, field.key)}
                        </th>
                        <td className="px-4 py-3.5 text-foreground">
                          <div className="flex items-center gap-2">
                            <span className="text-sm text-foreground [overflow-wrap:anywhere]">
                              {!val ? '—' : isPwd && !showPwd ? '••••••••••••' : displayVal}
                            </span>
                            {isPwd && val && (
                              <button
                                type="button"
                                onClick={() =>
                                  setRevealed((prev) => ({ ...prev, [field.key]: !showPwd }))
                                }
                                className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                              >
                                {showPwd ? (
                                  <EyeOff className="size-4" />
                                ) : (
                                  <Eye className="size-4" />
                                )}
                              </button>
                            )}
                            {val && (
                              <CopyButton
                                text={val}
                                variant="ghost"
                                size="icon-xs"
                                className="shrink-0 text-muted-foreground"
                              />
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}

                  {containerMode && config && (
                    <>
                      <tr>
                        <th className="w-[180px] border-r border-border bg-muted/55 px-4 py-3.5 text-left font-semibold text-subtle-foreground">
                          {t('apps.containerName')}
                        </th>
                        <td className="px-4 py-3.5 font-mono text-sm text-foreground">
                          {config.advanced.container_name || `armilore-${instance.name}`}
                        </td>
                      </tr>
                      <tr>
                        <th className="w-[180px] border-r border-border bg-muted/55 px-4 py-3.5 text-left font-semibold text-subtle-foreground">
                          {t('apps.restartPolicy')}
                        </th>
                        <td className="px-4 py-3.5 font-mono text-sm text-foreground">
                          {config.advanced.restart_policy || 'unless-stopped'}
                        </td>
                      </tr>
                      <tr>
                        <th className="w-[180px] border-r border-border bg-muted/55 px-4 py-3.5 text-left font-semibold text-subtle-foreground">
                          {t('apps.cpuQuota')} / {t('apps.memoryLimit')}
                        </th>
                        <td className="px-4 py-3.5 font-mono text-sm text-foreground tabular-nums">
                          {config.advanced.cpu_quota > 0
                            ? `${config.advanced.cpu_quota} ${t('apps.cpuUnit')}`
                            : '∞'}{' '}
                          ·{' '}
                          {config.advanced.memory_limit > 0
                            ? `${config.advanced.memory_limit}${config.advanced.memory_unit}B`
                            : '∞'}
                        </td>
                      </tr>
                    </>
                  )}
                </tbody>
              </table>
            </div>

            {instance.mounts && instance.mounts.length > 0 && (
              <div className="w-full min-w-0 space-y-2">
                <div className="text-sm font-medium text-muted-foreground">{t('apps.mounts')}</div>
                <div className="w-full min-w-0 divide-y divide-border overflow-hidden rounded-[8px] border border-border bg-card">
                  {instance.mounts.map((m) => {
                    const resolved = resolveMountPath(m.host, hostLimits?.root_dir);
                    return (
                      <div
                        key={m.host}
                        className="flex min-w-0 items-center justify-between gap-3 px-4 py-3 text-sm"
                      >
                        <div className="min-w-0 flex-1">
                          <div title={resolved} className="truncate font-mono text-foreground">
                            {resolved}
                          </div>
                          {m.description && (
                            <div className="mt-0.5 truncate text-sm text-muted-foreground">
                              {pickLocalized(m.description, locale, '')}
                            </div>
                          )}
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          size="default"
                          className="shrink-0"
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
          </div>
        ) : (
          <form id={formId} onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-5">
            <Alert variant="warning">
              <AlertDescription className="text-sm">{rebuildWarning}</AlertDescription>
            </Alert>

            {fromHistory && (
              <Alert>
                <AlertDescription>{t('apps.snap.draftNote')}</AlertDescription>
              </Alert>
            )}
            {installFields.some((field) => field.install_only && field.key === 'tag') && (
              <p className="text-sm text-muted-foreground">
                {t('apps.managedImage', {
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
            <ManifestFields
              app={pkg}
              fields={editableFields}
              values={editableValues}
              onChange={handleFieldChange}
              disabled={submitting}
              hiddenKeys={containerMode ? ['bind'] : []}
            />

            {containerMode && (
              <ContainerAdvancedSection
                hasBind={installFields.some((field) => field.key === 'bind')}
                appId={instance.name}
                config={advanced}
                onChange={handleAdvancedChange}
                composeYaml={composeYaml}
                onComposeChange={setComposeYaml}
                rawComposeTemplate={config?.raw_compose}
                onShowDiff={config?.raw_compose ? () => setDiffOpen(true) : undefined}
                hostLimits={hostLimits}
                showPullImage={false}
                disabled={submitting}
              />
            )}

            {formError && (
              <Alert variant="destructive">
                <AlertDescription>{formError}</AlertDescription>
              </Alert>
            )}
          </form>
        )}
      </div>

      <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t px-5 py-3 justify-end">
        {isAdmin && containerMode && config?.config_revision && (
          <div className="mr-auto">
            <ConfigHistory
              mode="compose"
              instance={instance}
              disabled={submitting || savingWebUI || editingWebUI}
              revision={config.config_revision}
              onDraft={(draft) => {
                setFormValues(draft.params);
                setAdvanced(draft.advanced);
                setComposeYaml(draft.docker_compose);
                setRevealed({});
                setFromHistory(true);
                setFormError('');
                setEditing(true);
              }}
            />
          </div>
        )}
        <Button type="button" variant="outline" disabled={submitting} onClick={onClose}>
          {editing ? t('common.cancel') : t('common.close')}
        </Button>
        {editing && (
          <Button
            type="submit"
            form={formId}
            disabled={submitting}
            aria-busy={submitting || undefined}
          >
            {submitting && <Spinner />}
            {t('apps.saveAndRebuild')}
          </Button>
        )}
      </footer>

      <ComposeDiffDialog
        open={diffOpen}
        original={config?.raw_compose || ''}
        modified={composeYaml}
        onClose={() => setDiffOpen(false)}
      />
    </AppDialog>
  );
}
