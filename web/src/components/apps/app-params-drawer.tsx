import { packageForInstance } from '@/lib/app-catalog';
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

import { ComposeDiffDialog } from '@/components/apps/compose-diff-dialog';
import { ContainerAdvancedSection, ManifestFields } from '@/components/apps/manifest-fields';
import { CopyButton } from '@/components/copy-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Sheet, SheetBody, SheetContent, SheetFooter, SheetHeader } from '@/components/ui/sheet';
import { Spinner } from '@/components/ui/spinner';
import { useAuth } from '@/hooks/use-auth';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import {
  defaultContainerAdvanced,
  isContainerApp,
  pickLocalized,
  resolveMountPath,
  type AppPackage,
  type AppSavedConfig,
  type ContainerAdvancedConfig,
  type HostLimits,
  type InstalledAppInstance,
} from '@/lib/app-catalog';

interface AppParamsDrawerProps {
  instance: InstalledAppInstance | null;
  pkg: AppPackage | null;
  hostLimits: HostLimits | null;
  initialEdit?: boolean;
  onClose: () => void;
  onUpdated: () => Promise<void>;
  onTaskStarted: (taskId: number, title: string) => void;
}

/**
 * Post-Install Parameters & Configuration Adjustment Drawer:
 * - Header: `← 返回 | 参数配置 | [✎ 编辑 / 详情]` (right beside title with vertical divider).
 * - View mode: crisp 2-column bordered table (14px human-scale text, WebUI custom editor, password reveal/copy, resource summary, mount directories).
 * - Edit mode: 14px form controls + Advanced Settings + Compose YAML editor + Diff comparison -> Save & Rebuild.
 */
export function AppParamsDrawer(props: AppParamsDrawerProps) {
  const pkg = useMemo(
    () => packageForInstance(props.instance, props.pkg),
    [props.instance, props.pkg],
  );
  if (!props.instance || !pkg) return null;
  return (
    <AppParamsDrawerBody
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

function AppParamsDrawerBody({
  instance,
  pkg,
  hostLimits,
  initialEdit = false,
  onClose,
  onUpdated,
  onTaskStarted,
}: Omit<AppParamsDrawerProps, 'instance' | 'pkg'> & {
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

  const [loading, setLoading] = useState(true);
  const [config, setConfig] = useState<AppSavedConfig | null>(null);
  const [editing, setEditing] = useState(initialEdit && containerMode);
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});

  // Inline WebUI URL editor state
  const [editingWebUI, setEditingWebUI] = useState(false);
  const [webUIProto, setWebUIProto] = useState<'http://' | 'https://'>('http://');
  const [webUIRest, setWebUIRest] = useState('');
  const [savingWebUI, setSavingWebUI] = useState(false);

  // Edit-mode form state
  const [formValues, setFormValues] = useState<Record<string, string>>({});
  const [advancedOpen, setAdvancedOpen] = useState(containerMode);
  const [advanced, setAdvanced] = useState<ContainerAdvancedConfig>(() =>
    defaultContainerAdvanced(),
  );
  const [composeYaml, setComposeYaml] = useState('');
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
        setFormValues(res.params || {});
        setAdvanced({ ...defaultContainerAdvanced(), ...(res.advanced || {}) });
        setComposeYaml(res.docker_compose || res.raw_compose || '');
        const split = splitUrl(res.web_ui || '');
        setWebUIProto(split.proto);
        setWebUIRest(split.rest);
      })
      .catch((err: unknown) => {
        if (active) toast.error(errorMessage(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [instance.install_id]);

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
      toast.success(t('common.save'));
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSavingWebUI(false);
    }
  }

  function handleFieldChange(key: string, value: string) {
    setFormValues((prev) => ({ ...prev, [key]: value }));
    setFormError('');
    if (containerMode && key === 'bind') {
      const external = value !== '127.0.0.1';
      setAdvanced((prev) => ({
        ...prev,
        allow_port: external,
        specify_ip: external && value !== '0.0.0.0' ? value : '',
      }));
    }
  }

  function handleAdvancedChange(next: ContainerAdvancedConfig) {
    setAdvanced(next);
    setFormError('');
    if (containerMode && installFields.some((f) => f.key === 'bind')) {
      const bindVal = next.allow_port ? next.specify_ip.trim() || '0.0.0.0' : '127.0.0.1';
      setFormValues((prev) => ({ ...prev, bind: bindVal }));
    }
  }

  async function handleSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!isAdmin || submitting) return;

    const missing = installFields.filter((f) => f.required && !(formValues[f.key] ?? '').trim());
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
      description: t('apps.reconfigureWarn'),
      confirmText: t('apps.saveAndRebuild'),
    });
    if (!ok) return;

    const params: Record<string, string> = {};
    for (const f of installFields) params[f.key] = formValues[f.key] ?? '';

    setSubmitting(true);
    setFormError('');
    try {
      const res = await api.put<{ id: number; status: string }>(
        `/apps/installed/${instance.install_id}/config`,
        {
          params,
          advanced: containerMode ? advanced : undefined,
          docker_compose: containerMode && advanced.edit_compose ? composeYaml : undefined,
        },
      );
      toast.success(t('apps.actionQueued'));
      onClose();
      onTaskStarted(res.id, t('apps.paramsModalTitle', { app: displayName }));
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  const effectiveWebUI =
    config?.web_ui ||
    (instance.port && hostLimits?.host_ip ? `http://${hostLimits.host_ip}:${instance.port}` : '');

  return (
    <Sheet open onOpenChange={(open) => !open && !submitting && onClose()}>
      <SheetContent size="lg">
        <SheetHeader
          backLabel={t('apps.back')}
          title={t('apps.paramsModalTitle', { app: displayName })}
          onBack={onClose}
          disabled={submitting}
          titleAction={
            isAdmin && containerMode && !loading ? (
              <button
                type="button"
                disabled={submitting}
                onClick={() => {
                  setEditing((v) => !v);
                  setFormError('');
                }}
                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[7px] border border-border-strong bg-card px-3 text-[13px] font-medium text-foreground shadow-[0_1px_1px_rgba(16,18,24,0.03)] transition-colors hover:border-foreground/40 hover:bg-muted/70 disabled:pointer-events-none disabled:opacity-50 dark:shadow-none"
              >
                {!editing && <Pencil className="size-3.5" />}
                {editing ? t('apps.detail') : t('apps.editParams')}
              </button>
            ) : null
          }
        />

        <SheetBody>
          {loading ? (
            <div className="flex items-center justify-center py-16 text-muted-foreground">
              <Spinner className="size-5" />
            </div>
          ) : !editing ? (
            /* VIEW MODE — Crisp 2-column bordered table (14px readable text) */
            <div className="w-full min-w-0 space-y-5">
              <div className="w-full overflow-hidden rounded-[8px] border border-border bg-card">
                <table className="w-full border-collapse text-sm">
                  <tbody className="divide-y divide-border">
                    {/* Web UI Row */}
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
                                className="inline-flex items-center gap-1 font-mono text-[13px] break-all text-primary hover:underline"
                              >
                                <span>{effectiveWebUI}</span>
                                <ExternalLink className="size-3.5 shrink-0" />
                              </a>
                            )}
                            {isAdmin && (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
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
                              aria-label="Protocol"
                              value={webUIProto}
                              onChange={(e) =>
                                setWebUIProto(
                                  e.target.value === 'https://' ? 'https://' : 'http://',
                                )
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
                              className="min-w-0 flex-1 font-mono text-[13px]"
                            />
                            <Button
                              type="button"
                              size="sm"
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

                    {/* Saved Manifest Parameters */}
                    {installFields.map((field) => {
                      const val = config?.params?.[field.key] ?? field.default ?? '';
                      const isPwd = field.type === 'password';
                      const showPwd = Boolean(revealed[field.key]);
                      const displayVal = field.display?.[val]
                        ? pickLocalized(field.display[val], locale, val)
                        : val;
                      return (
                        <tr key={field.key}>
                          <th className="w-[180px] border-r border-border bg-muted/55 px-4 py-3.5 text-left font-semibold text-subtle-foreground">
                            {pickLocalized(field.label, locale, field.key)}
                          </th>
                          <td className="px-4 py-3.5 text-foreground">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-sm break-all text-foreground">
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

                    {/* Container Resource Summary */}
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

              {/* Clickable Mount Directories */}
              {instance.mounts && instance.mounts.length > 0 && (
                <div className="w-full min-w-0 space-y-2">
                  <div className="text-[13px] font-medium text-muted-foreground">
                    {t('apps.mounts')}
                  </div>
                  <div className="w-full min-w-0 divide-y divide-border overflow-hidden rounded-[8px] border border-border bg-card">
                    {instance.mounts.map((m) => {
                      const resolved = resolveMountPath(m.host, hostLimits?.root_dir);
                      return (
                        <div
                          key={m.host}
                          className="flex min-w-0 items-center justify-between gap-3 px-4 py-3 text-[13px]"
                        >
                          <div className="min-w-0 flex-1">
                            <div title={resolved} className="truncate font-mono text-foreground">
                              {resolved}
                            </div>
                            {m.description && (
                              <div className="mt-0.5 truncate text-xs text-muted-foreground">
                                {pickLocalized(m.description, locale, '')}
                              </div>
                            )}
                          </div>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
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
            /* EDIT MODE — Generous 14px controls + Advanced Settings + Compose Diff */
            <form
              id={formId}
              onSubmit={(e) => void handleSubmit(e)}
              noValidate
              className="space-y-5"
            >
              <Alert variant="warning">
                <AlertDescription className="text-[13px]">
                  {t('apps.reconfigureWarn')}
                </AlertDescription>
              </Alert>

              <ManifestFields
                app={pkg}
                fields={installFields}
                values={formValues}
                onChange={handleFieldChange}
                disabled={submitting}
                hiddenKeys={containerMode ? ['bind'] : []}
              />

              {containerMode && (
                <ContainerAdvancedSection
                  appId={instance.name}
                  expanded={advancedOpen}
                  onExpandedChange={setAdvancedOpen}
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
        </SheetBody>

        <SheetFooter>
          <Button type="button" variant="outline" disabled={submitting} onClick={onClose}>
            {editing ? t('common.cancel') : t('common.close')}
          </Button>
          {editing && (
            <Button
              type="submit"
              form={formId}
              disabled={!isAdmin || submitting}
              aria-busy={submitting || undefined}
            >
              {submitting && <Spinner />}
              {t('apps.saveAndRebuild')}
            </Button>
          )}
        </SheetFooter>
      </SheetContent>

      <ComposeDiffDialog
        open={diffOpen}
        original={config?.raw_compose || ''}
        modified={composeYaml}
        onClose={() => setDiffOpen(false)}
      />
    </Sheet>
  );
}
