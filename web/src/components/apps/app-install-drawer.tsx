import { useEffect, useId, useMemo, useState, type SubmitEvent } from 'react';
import { BookOpen, CaretRight, Folder, Storefront as Store, X } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { ComposeDiffDialog } from '@/components/apps/compose-diff-dialog';
import { ContainerAdvancedSection, ManifestFields } from '@/components/apps/manifest-fields';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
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
  resolveMountPath,
  type AppAction,
  type AppDetail,
  type AppPackage,
  type ContainerAdvancedConfig,
  type HostLimits,
  type InstalledAppInstance,
  type StoreSettings,
} from '@/lib/app-catalog';
import type { MessageKey } from '@/lib/i18n';
import { cn } from '@/lib/utils';

const DEPLOY_KEYS: Record<string, MessageKey> = {
  standalone: 'apps.deploy.standalone',
  system: 'apps.deploy.system',
  container: 'apps.deploy.container',
};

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
  const deploymentChoices = useMemo(() => {
    const primary = {
      deployment: app.deployment || 'standalone',
      description: app.description,
      mounts: app.mounts ?? [],
      actions: app.actions,
    };
    const alts = (app.alternatives ?? [])
      .filter((a) => a.deployment && a.deployment !== primary.deployment)
      .map((a) => ({
        deployment: a.deployment,
        description: a.description,
        mounts: a.mounts?.length ? a.mounts : (app.mounts ?? []),
        actions: a.actions,
      }));
    return [primary, ...alts];
  }, [app]);

  const [deployment, setDeployment] = useState(() => app.deployment || 'standalone');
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
  const [readme, setReadme] = useState('');
  const [readmeOpen, setReadmeOpen] = useState(false);
  const [pinHome, setPinHome] = useState(false);
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const activeVariant = useMemo(
    () => deploymentChoices.find((c) => c.deployment === deployment) ?? deploymentChoices[0],
    [deploymentChoices, deployment],
  );

  const installAction = useMemo<AppAction>(
    () =>
      activeVariant.actions.find((a) => a.id === 'install') ?? {
        id: 'install',
        destructive: false,
        label: {},
      },
    [activeVariant],
  );

  // Load README and Compose template for the selected version.
  useEffect(() => {
    let active = true;
    const qs = new URLSearchParams({ locale });
    if (selectedVersion) qs.set('version', selectedVersion);
    api
      .get<AppDetail>(`/apps/${app.id}/detail?${qs.toString()}`, true)
      .then((res) => {
        if (!active) return;
        setReadme(res.readme || '');
        if (res.docker_compose) {
          setRawCompose(res.docker_compose);
          setComposeYaml((prev) => (prev ? prev : res.docker_compose));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [app.id, selectedVersion, locale]);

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

  function handleDeploymentChange(nextDep: string) {
    if (submitting) return;
    setDeployment(nextDep);
    const nextVariant = deploymentChoices.find((c) => c.deployment === nextDep);
    const nextInstall = nextVariant?.actions.find((a) => a.id === 'install');
    const values = buildInitialFieldValues(app, nextInstall);
    if (nextInstall?.resource === 'version' && values.version) setSelectedVersion(values.version);
    setFormValues(values);
    setFormError('');
  }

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
    setFormValues((prev) => ({ ...prev, [key]: value }));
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

  // Hide duplicate version/bind fields when handled by top-level selectors.
  const hiddenFieldKeys = useMemo(() => {
    const keys: string[] = [];
    if (containerMode) {
      // Container top section already shows Version selector (and syncs `tag`), while Advanced
      // section controls External Port Access (which syncs `bind`). Still keep `tag` editable if user wants custom tag.
      keys.push('bind');
    }
    return keys;
  }, [containerMode]);

  const hasManifestVersionField = (installAction.fields ?? []).some((f) => f.key === 'version');

  async function handleSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!isAdmin || submitting || activeConflicts.length > 0) return;

    const fields = installAction.fields ?? [];
    const missing = fields.filter((f) => f.required && !(formValues[f.key] ?? '').trim());
    if (missing.length > 0) {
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
        version: hasManifestVersionField
          ? params.version
          : activeVariant.deployment === 'system'
            ? ''
            : selectedVersion,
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

  const appSummary = pickLocalized(
    activeVariant.description,
    locale,
    pickLocalized(app.description, locale, app.id),
  );
  const modalWidthClass =
    containerMode && advancedOpen && advanced.edit_compose
      ? 'max-w-[740px]'
      : containerMode
        ? 'max-w-[580px]'
        : 'max-w-[520px]';

  return (
    <>
      <Dialog open onOpenChange={(open) => !open && !submitting && onClose()}>
        <DialogContent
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
                <Badge variant="secondary" className="font-mono text-2xs">
                  {DEPLOY_KEYS[deployment] ? t(DEPLOY_KEYS[deployment]) : deployment}
                </Badge>
              </div>
              <DialogDescription className="mt-1 line-clamp-2 text-[13px] leading-relaxed text-muted-foreground">
                {appSummary}
              </DialogDescription>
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
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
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

              {/* Native Deployment Mode Switcher (AcePanel channel style) */}
              {deploymentChoices.length > 1 && (
                <div className="space-y-2">
                  <Label className="text-[13px] font-medium text-foreground">
                    <span className="mr-1 text-destructive" aria-hidden="true">
                      *
                    </span>
                    {t('apps.deploymentMode')}
                  </Label>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {deploymentChoices.map((choice) => {
                      const active = choice.deployment === deployment;
                      const labelKey = DEPLOY_KEYS[choice.deployment];
                      return (
                        <button
                          key={choice.deployment}
                          type="button"
                          disabled={submitting}
                          onClick={() => handleDeploymentChange(choice.deployment)}
                          className={cn(
                            'flex cursor-pointer flex-col items-start gap-1 rounded-[10px] border p-3 text-left transition-colors',
                            active
                              ? 'border-primary bg-primary/6 ring-2 ring-primary/15'
                              : 'border-border bg-card hover:border-primary/40 hover:bg-muted/35',
                          )}
                        >
                          <div className="flex w-full items-center justify-between gap-2">
                            <span className="text-sm font-semibold text-foreground">
                              {labelKey ? t(labelKey) : choice.deployment}
                            </span>
                            <span
                              className={cn(
                                'size-3.5 rounded-full border-2',
                                active ? 'border-primary bg-primary' : 'border-border-strong',
                              )}
                            />
                          </div>
                          <span className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                            {pickLocalized(choice.description, locale, choice.deployment)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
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
              {!hasManifestVersionField && activeVariant.deployment !== 'system' && (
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
                fields={installAction.fields ?? []}
                values={formValues}
                onChange={handleFieldChange}
                disabled={submitting}
                hiddenKeys={hiddenFieldKeys}
              />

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

              {/* Storage / Mount Directories Preview */}
              {activeVariant.mounts.length > 0 && (
                <div className="space-y-1.5 border-t border-border pt-4">
                  <div className="text-xs font-medium text-muted-foreground">
                    {t('apps.mounts')}
                  </div>
                  <div className="divide-y divide-border overflow-hidden rounded-[8px] border border-border bg-muted/35">
                    {activeVariant.mounts.map((m) => {
                      const resolved = resolveMountPath(m.host, hostLimits?.root_dir);
                      return (
                        <div key={m.host} className="space-y-0.5 px-3.5 py-2.5 text-xs">
                          <div
                            title={resolved}
                            className="flex items-center gap-1.5 font-mono text-2xs text-foreground"
                          >
                            <Folder className="size-3.5 shrink-0 text-muted-foreground" />
                            <span className="truncate">{resolved}</span>
                            {m.container && (
                              <span className="shrink-0 text-muted-foreground">
                                → {m.container}
                              </span>
                            )}
                          </div>
                          {m.description && (
                            <div className="pl-5 text-2xs text-muted-foreground">
                              {pickLocalized(m.description, locale, '')}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Pin to Home Toggle */}
              <div className="flex items-center justify-between rounded-[8px] border border-border bg-muted/35 px-3.5 py-2.5">
                <span className="text-[13px] text-foreground">{t('apps.pinHome')}</span>
                <Switch checked={pinHome} disabled={submitting} onCheckedChange={setPinHome} />
              </div>

              {/* Collapsible README Note for Native Apps */}
              {!containerMode && readme && (
                <div className="overflow-hidden rounded-[9px] border border-border bg-muted/20">
                  <button
                    type="button"
                    onClick={() => setReadmeOpen((prev) => !prev)}
                    className="flex w-full cursor-pointer items-center justify-between gap-2 px-3.5 py-2.5 text-left text-[13px] font-medium text-subtle-foreground transition-colors hover:bg-muted/40 hover:text-foreground"
                  >
                    <span className="inline-flex items-center gap-2">
                      <BookOpen className="size-4 text-muted-foreground" />
                      <span>{t('apps.readme')}</span>
                    </span>
                    <CaretRight
                      weight="bold"
                      className={cn(
                        'size-3.5 shrink-0 text-muted-foreground transition-transform duration-150',
                        readmeOpen && 'rotate-90',
                      )}
                    />
                  </button>
                  {readmeOpen && (
                    <div className="border-t border-border/80 bg-card px-3.5 py-3 text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground">
                      {readme}
                    </div>
                  )}
                </div>
              )}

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
