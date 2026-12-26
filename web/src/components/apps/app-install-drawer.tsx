import { useEffect, useId, useMemo, useState, type SubmitEvent } from 'react';
import { CaretRight, Storefront as Store, X } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { ComposeDiffDialog } from '@/components/apps/compose-diff-dialog';
import { ContainerAdvancedSection, ManifestFields } from '@/components/apps/manifest-fields';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { api, apiUrl, errorMessage } from '@/lib/api';
import {
  buildInitialFieldValues,
  defaultContainerAdvanced,
  isContainerApp,
  pickLocalized,
  type AppAction,
  type AppDetail,
  type AppPackage,
  type ContainerAdvancedConfig,
  type HostLimits,
  type InstalledAppInstance,
  type StoreSettings,
} from '@/lib/app-catalog';
import { cn } from '@/lib/utils';

interface AppInstallDrawerProps {
  app: AppPackage | null;
  allApps: AppPackage[];
  installedInstances?: InstalledAppInstance[];
  storeSettings?: StoreSettings;
  hostLimits: HostLimits | null;
  onClose: () => void;
  onSwitchApp?: (app: AppPackage) => void;
  onTaskStarted: (taskId: number, title: string) => void;
}

/**
 * Unified Centered Install Dialog for both Native/Runtime and Container apps:
 * - Compact adaptive height for lightweight native/runtime installs (zero wasted whitespace).
 * - Smoothly expands & widens for Container apps when Advanced Settings or Compose YAML editor is toggled.
 */
export function AppInstallDrawer(props: AppInstallDrawerProps) {
  if (!props.app) return null;
  return <AppInstallDrawerBody key={props.app.id} {...props} app={props.app} />;
}

function suggestInstanceName(app: AppPackage, installedInstances?: InstalledAppInstance[]): string {
  const existing = new Set(
    (installedInstances ?? []).filter((i) => i.package === app.id).map((i) => i.name),
  );
  if (existing.size === 0 && app.installed_count === 0) return app.id;
  for (let n = Math.max(2, app.installed_count + 1); n < 999; n++) {
    const candidate = `${app.id}-${n}`;
    if (!existing.has(candidate)) return candidate;
  }
  return `${app.id}-${Date.now() % 10000}`;
}

function AppInstallDrawerBody({
  app,
  allApps,
  installedInstances,
  storeSettings,
  hostLimits,
  onClose,
  onSwitchApp,
  onTaskStarted,
}: Omit<AppInstallDrawerProps, 'app'> & { app: AppPackage }) {
  const { locale, t } = useI18n();
  const { isAdmin } = useAuth();
  const formId = useId();

  const containerMode = isContainerApp(app);
  const defaultAllowPort = storeSettings?.install_allow_port ?? false;
  const deployment = app.deployment;
  const [instanceName, setInstanceName] = useState(() =>
    containerMode ? suggestInstanceName(app, installedInstances) : '',
  );
  const [selectedVersion, setSelectedVersion] = useState(() => {
    const action = app.actions.find((a) => a.id === 'install');
    const preferred = action?.fields?.find((f) => f.key === 'version' || f.key === 'tag')?.default;
    const versions = app.versions ?? [];
    const fallback =
      preferred && versions.includes(preferred) ? preferred : versions[0] || app.version;
    if (action?.resource !== 'version') return fallback;
    const used = new Set(
      (installedInstances ?? [])
        .filter((i) => i.package === app.id && i.deployment === app.deployment)
        .map((i) => i.version),
    );
    return used.has(fallback) ? versions.find((v) => !used.has(v)) || fallback : fallback;
  });
  const [formValues, setFormValues] = useState<Record<string, string>>(() => {
    const installAct = app.actions.find((a) => a.id === 'install');
    const vals = buildInitialFieldValues(app, installAct);
    if (containerMode && defaultAllowPort && 'bind' in vals) {
      vals.bind = '0.0.0.0';
    }
    if (installAct?.resource === 'version' && 'version' in vals) vals.version = selectedVersion;
    return vals;
  });
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [advanced, setAdvanced] = useState<ContainerAdvancedConfig>(() =>
    defaultContainerAdvanced(defaultAllowPort),
  );
  const [composeYaml, setComposeYaml] = useState('');
  const [rawCompose, setRawCompose] = useState('');
  const [diffOpen, setDiffOpen] = useState(false);
  const [pinHome, setPinHome] = useState(false);
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const installAction = useMemo<AppAction>(
    () =>
      app.actions.find((a) => a.id === 'install') ?? {
        id: 'install',
        destructive: false,
        label: {},
      },
    [app],
  );

  useEffect(() => {
    if (!containerMode) return;
    let active = true;
    const qs = new URLSearchParams({ locale });
    if (selectedVersion) qs.set('version', selectedVersion);
    api
      .get<AppDetail>(`/apps/${app.id}/detail?${qs.toString()}`, true)
      .then((res) => {
        if (!active) return;

        if (res.docker_compose) {
          setRawCompose(res.docker_compose);
          setComposeYaml((prev) => (prev ? prev : res.docker_compose));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [app.id, selectedVersion, locale, containerMode]);

  // Prerequisite / conflict inspection against catalog state.
  const missingDeps = useMemo(() => {
    return (app.requires ?? [])
      .map((depId) => allApps.find((a) => a.id === depId))
      .filter((dep): dep is AppPackage => Boolean(dep && !dep.installed));
  }, [app.requires, allApps]);

  const activeConflicts = useMemo(() => {
    // Conflicts only apply between mutually exclusive NATIVE system packages; Docker containers coexist freely.
    if (containerMode || deployment === 'container') return [];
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
  }, [app.conflicts, allApps, containerMode, deployment, installedInstances]);

  const dockerAlternative = useMemo(
    () => allApps.find((a) => a.id === `${app.id}-docker` && isContainerApp(a)) ?? null,
    [allApps, app.id],
  );

  function handleVersionChange(nextVer: string) {
    setSelectedVersion(nextVer);
    setComposeYaml('');
    // Keep manifest `tag` or `version` field synchronized.
    const fields = installAction.fields ?? [];
    setFormValues((prev) => {
      const next = { ...prev };
      if (fields.some((f) => f.key === 'tag')) next.tag = nextVer;
      if (fields.some((f) => f.key === 'version')) next.version = nextVer;
      return next;
    });
  }

  function handleFieldChange(key: string, value: string) {
    if (key === 'version' && app.versions.includes(value)) setSelectedVersion(value);
    setFormValues((prev) => {
      const next = { ...prev, [key]: value };
      if (next.profile === 'extended' && next.build === 'prebuilt') {
        if (key === 'build') next.profile = 'standard';
        if (key === 'profile') next.build = 'source';
      }
      return next;
    });
    setFormError('');
    // Two-way sync between manifest `bind` field and 1Panel `allow_port` toggle.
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
    if (containerMode && (installAction.fields ?? []).some((f) => f.key === 'bind')) {
      const bindVal = next.allow_port ? next.specify_ip.trim() || '0.0.0.0' : '127.0.0.1';
      setFormValues((prev) => ({ ...prev, bind: bindVal }));
    }
  }

  // Keep the version and mandatory connection fields visible on first open.
  const fields = installAction.fields ?? [];
  const extraFields = containerMode
    ? []
    : fields.filter((field) => field.key === 'profile' || field.key === 'build' || !field.required);
  const primaryFields = fields
    .filter((f) => !extraFields.includes(f) && (!containerMode || f.key !== 'bind'))
    .sort((a, b) => Number(b.key === 'version') - Number(a.key === 'version'));
  const hasManifestVersionField = (installAction.fields ?? []).some((f) => f.key === 'version');

  async function handleSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!isAdmin || submitting || activeConflicts.length > 0) return;

    const fields = installAction.fields ?? [];
    const missing = fields.filter((f) => f.required && !(formValues[f.key] ?? '').trim());
    if (missing.length > 0) {
      if (missing.some((field) => extraFields.includes(field)))
        e.currentTarget.querySelector('details')?.setAttribute('open', '');
      const names = missing.map((f) => pickLocalized(f.label, locale, f.key));
      setFormError(t('apps.requiredFields', { fields: names.join(', ') }));
      return;
    }

    if (containerMode && advanced.edit_compose && !composeYaml.trim()) {
      setFormError(t('apps.composeEmpty'));
      return;
    }

    const params: Record<string, string> = {};
    for (const f of fields) {
      params[f.key] = formValues[f.key] ?? '';
    }

    setSubmitting(true);
    setFormError('');
    try {
      const res = await api.post<{ id: number; status: string }>(`/apps/${app.id}/install`, {
        name: containerMode ? instanceName.trim() || app.id : '',
        version: hasManifestVersionField ? params.version : selectedVersion,
        deployment,
        params,
        advanced: containerMode ? advanced : defaultContainerAdvanced(),
        docker_compose: containerMode && advanced.edit_compose ? composeYaml : '',
        pin_home: pinHome,
      });
      toast.success(t('apps.actionQueued'));
      onClose();
      onTaskStarted(res.id, t('apps.installModalTitle', { app: app.name }));
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  const modalWidthClass =
    containerMode && advancedOpen && advanced.edit_compose
      ? 'max-w-[740px]'
      : containerMode
        ? 'max-w-[580px]'
        : 'max-w-[550px]';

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
          {/* Integrated App Installer Header */}
          <div className="flex shrink-0 items-start gap-3.5 border-b border-border/80 px-6 py-4">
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

            <div className="min-w-0 flex-1 pt-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <DialogTitle className="text-[16px] leading-snug font-semibold tracking-[-0.015em] text-foreground">
                  {t('apps.installModalTitle', { app: app.name })}
                </DialogTitle>
                {!containerMode && formValues.build === 'source' && (
                  <Badge variant="secondary">{t('apps.deploy.source')}</Badge>
                )}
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

          {/* Scrollable Form Body */}
          <div className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-4 py-5 [overflow-wrap:anywhere] sm:px-6">
            <form
              id={formId}
              onSubmit={(e) => void handleSubmit(e)}
              noValidate
              className="space-y-4"
            >
              {/* Dependency / Conflict Warnings */}
              {missingDeps.length > 0 && (
                <Alert variant="warning">
                  <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span>
                      {t('apps.requiresMissing', {
                        items: missingDeps.map((d) => d.name).join(', '),
                      })}
                    </span>
                    {onSwitchApp && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => onSwitchApp(missingDeps[0])}
                      >
                        {t('apps.goInstallDep')} {missingDeps[0].name}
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

              {/* Instance Name (1Panel style for container apps) */}
              {containerMode && (
                <div className="space-y-1.5">
                  <Label
                    htmlFor={`${formId}-name`}
                    className="text-[13px] font-medium text-foreground"
                  >
                    <span className="mr-1 text-destructive" aria-hidden="true">
                      *
                    </span>
                    {t('apps.instanceName')}
                  </Label>
                  <Input
                    id={`${formId}-name`}
                    value={instanceName}
                    required
                    disabled={submitting}
                    placeholder={t('apps.instanceNamePlaceholder')}
                    onChange={(e) => setInstanceName(e.target.value)}
                  />
                </div>
              )}

              {/* Version Selector (when catalog has versions and manifest doesn't already render a version field) */}
              {!hasManifestVersionField && (
                <div className="space-y-1.5">
                  <Label
                    htmlFor={`${formId}-ver`}
                    className="text-[13px] font-medium text-foreground"
                  >
                    <span className="mr-1 text-destructive" aria-hidden="true">
                      *
                    </span>
                    {t('apps.version')}
                  </Label>
                  {app.versions.length > 0 ? (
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
                  ) : (
                    <Input
                      id={`${formId}-ver`}
                      value={`${t('apps.systemDefaultVersion')} (v${app.version})`}
                      disabled
                    />
                  )}
                </div>
              )}

              {/* Manifest-declared Install Parameters */}
              <ManifestFields
                app={app}
                fields={primaryFields}
                values={formValues}
                onChange={handleFieldChange}
                disabled={submitting}
              />
              {extraFields.length > 0 && (
                <details className="group rounded-lg border">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3.5 py-3 text-[13px] font-medium">
                    {t('apps.advanced')}{' '}
                    <CaretRight className="size-3.5 transition-transform group-open:rotate-90" />
                  </summary>
                  <div className="min-w-0 border-t p-3.5">
                    <ManifestFields
                      app={app}
                      fields={extraFields}
                      values={formValues}
                      onChange={handleFieldChange}
                      disabled={submitting}
                    />
                  </div>
                </details>
              )}

              {/* 1Panel-style Advanced Settings for Container Apps */}
              {containerMode && (
                <ContainerAdvancedSection
                  appId={app.id}
                  expanded={advancedOpen}
                  onExpandedChange={setAdvancedOpen}
                  config={advanced}
                  onChange={handleAdvancedChange}
                  composeYaml={composeYaml}
                  onComposeChange={setComposeYaml}
                  rawComposeTemplate={rawCompose}
                  onShowDiff={rawCompose ? () => setDiffOpen(true) : undefined}
                  hostLimits={hostLimits}
                  showPullImage
                  disabled={submitting}
                />
              )}

              {/* Pin to Home Toggle */}
              <div className="flex items-center justify-between rounded-[8px] border border-border bg-muted/35 px-3.5 py-2.5">
                <span className="text-[13px] text-foreground">{t('apps.pinHome')}</span>
                <Switch checked={pinHome} disabled={submitting} onCheckedChange={setPinHome} />
              </div>

              {formError && (
                <Alert variant="destructive">
                  <AlertDescription>{formError}</AlertDescription>
                </Alert>
              )}
            </form>
          </div>

          {/* Sticky Modal Footer */}
          <div className="flex shrink-0 items-center justify-end gap-2.5 border-t border-border/80 bg-muted/20 px-6 py-3.5">
            <Button type="button" variant="outline" disabled={submitting} onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              form={formId}
              disabled={!isAdmin || submitting || activeConflicts.length > 0}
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
