import { RuntimeSwitchDialog } from './runtime-switch-dialog';
import { DialogPresence } from '@/components/ui/dialog';
import {
  backupMountLabel,
  instanceVersionAction,
  instanceVersionLabel,
  isContainerApp,
  packageForInstance,
} from '@/lib/apps/instances';
import { useId, useMemo, useState, type SubmitEvent } from 'react';
import { useDeploymentReview } from './use-deployment-review';
import { UpgradeBackupField, type BackupMode } from './upgrade-backup-field';
import type { ProjectBackupPlan } from '@/components/backups/project-backup';
import { DeploymentRollback } from './deployment-rollback';
import { toast } from 'sonner';

import { ManifestFields } from '@/components/apps/manifest-fields';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { AppDialog } from '@/components/apps/app-dialog';
import { Spinner } from '@/components/ui/spinner';
import { useAuth } from '@/hooks/use-auth';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import {
  buildActionParams,
  buildInitialFieldValues,
  pickLocalized,
  releaseField,
  releasePayload,
} from '@/lib/apps/fields';
import {
  type AppPackage,
  type HostLimits,
  type InstalledAppInstance,
  type StoreSettings,
} from '@/lib/apps/types';

interface AppUpgradeDialogProps {
  instance: InstalledAppInstance | null;
  pkg: AppPackage | null;
  storeSettings?: StoreSettings;
  hostLimits: HostLimits | null;
  onClose: () => void;
  onUpdated: () => Promise<void>;
  onTaskStarted: (taskId: number, title: string) => void;
}

export function AppUpgradeDialog(props: AppUpgradeDialogProps) {
  const pkg = useMemo(
    () => packageForInstance(props.instance, props.pkg),
    [props.instance, props.pkg],
  );
  return (
    <DialogPresence>
      {props.instance && pkg && (
        <AppUpgradeDialogBody
          key={props.instance.install_id}
          {...props}
          instance={props.instance}
          pkg={pkg}
        />
      )}
    </DialogPresence>
  );
}

function AppUpgradeDialogBody({
  instance,
  pkg,
  storeSettings,
  hostLimits,
  onClose,
  onUpdated,
  onTaskStarted,
}: Omit<AppUpgradeDialogProps, 'instance' | 'pkg'> & {
  instance: InstalledAppInstance;
  pkg: AppPackage;
}) {
  const { locale, t } = useI18n();
  const { isAdmin } = useAuth();
  const confirm = useConfirm();
  const formId = useId();

  const versionAction = instanceVersionAction(instance);
  const canSwitch = versionAction === 'apps.runtimeOptions' && isAdmin;
  const rollbackOnly = versionAction === 'apps.rollback';
  const [switching, setSwitching] = useState(canSwitch);
  const containerMode = isContainerApp(instance);
  const displayName =
    instance.name && instance.name !== instance.package
      ? `${instance.app_name} (${instance.name})`
      : instance.app_name;
  const upgradeAction = useMemo(
    () => instance.actions.find((a) => a.id === 'upgrade'),
    [instance.actions],
  );
  const canReview =
    containerMode && isAdmin && instance.actions.some((action) => action.id === 'rollback');
  const upgradeFields = useMemo(
    () =>
      [...(upgradeAction?.fields ?? [])].sort(
        (a, b) => Number(b.key === 'version') - Number(a.key === 'version'),
      ),
    [upgradeAction],
  );

  const recommended = instance.update?.ignored ? undefined : instance.update?.version;
  const [originalVersion] = useState(() =>
    containerMode ? instance.image_tag || instance.version : instance.version,
  );
  const selector = upgradeFields.find(releaseField);
  const [templateVersion, setTemplateVersion] = useState(
    () =>
      recommended ??
      (upgradeAction?.resource === 'version' ||
      (((containerMode && !selector) || upgradeFields.some((f) => f.key === 'profile')) &&
        instance.versions.includes(instance.version))
        ? instance.version
        : instance.latest_version),
  );
  const [originalProfile] = useState(() => instance.build_profile ?? '');
  const [formValues, setFormValues] = useState<Record<string, string>>(() => {
    const values = buildInitialFieldValues(pkg, upgradeAction, templateVersion);
    for (const field of upgradeFields) {
      const saved =
        field.key === 'build'
          ? instance.build_method
          : field.key === 'profile'
            ? instance.build_profile
            : undefined;
      if (saved && field.type === 'multiple') {
        values[field.key] = saved
          .split(',')
          .filter((key) => field.options?.includes(key))
          .join(',');
      } else if (saved && field.options?.includes(saved)) values[field.key] = saved;
    }
    if (!selector && containerMode && 'tag' in values)
      values.tag = recommended ?? (instance.image_tag || instance.version);
    return values;
  });
  const targetVersion = selector ? formValues[selector.key] : templateVersion;
  const [backupMode, setBackupMode] = useState<BackupMode>(() =>
    storeSettings?.upgrade_backup === false ? 'none' : 'settings',
  );
  const backup = backupMode !== 'none';
  const canArchive = containerMode && instance.supports_upgrade_backup && !rollbackOnly;
  const offline = canArchive && backupMode === 'directory';
  const preview = useDeploymentReview<ProjectBackupPlan>(
    instance.install_id,
    'upgrade-backup',
    offline,
  );
  const backupPending = offline && !preview.review?.space.sufficient;
  const [pullImage, setPullImage] = useState(true);
  const [deleteImage, setDeleteImage] = useState(
    () => storeSettings?.upgrade_delete_image ?? false,
  );
  const [formError, setFormError] = useState('');
  const [upgrading, setUpgrading] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);
  const submitting = upgrading || rollingBack;

  const rebuild = 'profile' in formValues && targetVersion === instance.version;
  const operationTitle = rebuild
    ? t('apps.rebuild') + ' · ' + displayName
    : t('apps.upgradeModalTitle', { app: displayName });

  const profile = upgradeFields.find(
    (field) => field.key === 'profile' && field.type === 'multiple',
  );
  const params = buildActionParams(upgradeFields, formValues);
  const original = profile ? originalProfile.split(',').filter(Boolean) : [];
  const next = profile ? params.profile.split(',').filter(Boolean) : [];
  const added = next.filter((key) => !original.includes(key));
  const removed = original.filter((key) => !next.includes(key));
  const moduleNames = (keys: string[]) =>
    keys.map((key) => pickLocalized(profile?.display?.[key], locale, key)).join(' · ');
  const removalText = t('apps.removeBuildModules', { items: moduleNames(removed) });

  async function handleSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!isAdmin || submitting || !upgradeAction || rollbackOnly || backupPending) return;

    const missing = upgradeFields.filter((f) => f.required && !params[f.key].trim());
    if (missing.length > 0) {
      const names = missing.map((f) => pickLocalized(f.label, locale, f.key));
      setFormError(t('apps.requiredFields', { fields: names.join(', ') }));
      return;
    }

    const risks = [
      removed.length ? removalText : undefined,
      ...(offline && preview.review
        ? [
            t(preview.review.running ? 'apps.archiveRunning' : 'apps.archiveStopped'),
            preview.review.directory,
            ...preview.review.extras.map((m) => backupMountLabel(t, m)),
            t('apps.archiveScope'),
          ]
        : []),
    ].filter(Boolean);
    if (
      risks.length &&
      !(await confirm({
        title: operationTitle,
        description: risks.join('\n'),
        confirmText: t(rebuild ? 'apps.rebuild' : 'apps.confirmUpgrade'),
        destructive: true,
      }))
    )
      return;
    setUpgrading(true);
    setFormError('');
    try {
      const res = await api.post<{ id: number; status: string }>(
        `/apps/installed/${instance.install_id}/operate`,
        {
          action: 'upgrade',
          expected_version: originalVersion,
          remove_modules: removed.length ? removed : undefined,
          ...releasePayload(targetVersion, selector, params),
          backup,
          upgrade_backup_revision: offline ? preview.review?.revision : undefined,
          pull_image: containerMode ? pullImage : undefined,
          delete_image: containerMode && !offline ? deleteImage : undefined,
        },
      );
      toast.success(t('apps.actionQueued'));
      onClose();
      onTaskStarted(res.id, operationTitle);
    } catch (err) {
      if (offline) preview.refresh();
      setFormError(errorMessage(err));
    } finally {
      setUpgrading(false);
    }
  }

  if (!versionAction || !isAdmin) return null;
  const switchView = canSwitch && switching && (
    <RuntimeSwitchDialog
      hostLimits={hostLimits}
      storeSettings={storeSettings}
      onUpdated={onUpdated}
      source={instance}
      onClose={onClose}
      onRebuild={
        upgradeAction && instance.runner_available ? () => setSwitching(false) : undefined
      }
    />
  );

  const upgradeView = !switchView && (
    <AppDialog
      onClose={onClose}
      title={rollbackOnly ? t('apps.rollback') + ' · ' + displayName : operationTitle}
      busy={submitting}
      actions={
        <Badge variant="secondary" className="font-mono">
          {instanceVersionLabel(instance, t)}
        </Badge>
      }
    >
      <div className="min-h-0 min-w-0 flex-auto space-y-5 overflow-y-auto px-5 py-4 sm:px-6">
        {!rollbackOnly && (
          <form id={formId} onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-5">
            <Alert variant="warning">
              <AlertDescription className="text-sm">
                {t(canSwitch ? 'apps.rebuildScope' : 'apps.upgradeWarn')}
              </AlertDescription>
            </Alert>

            {canSwitch && (
              <Button
                type="button"
                variant="outline"
                disabled={submitting}
                onClick={() => setSwitching(true)}
              >
                {t('siteBatch.php')}
              </Button>
            )}

            {/* Target Version selector when not explicitly covered by manifest fields */}
            {!selector && upgradeAction?.resource !== 'version' && instance.versions.length > 1 && (
              <div className="space-y-1.5">
                <Label htmlFor={`${formId}-ver`} className="text-sm font-medium">
                  {t('apps.upgradeTarget')}
                </Label>
                <NativeSelect
                  id={`${formId}-ver`}
                  value={targetVersion}
                  disabled={submitting}
                  onChange={(e) => setTemplateVersion(e.target.value)}
                >
                  {instance.versions.map((ver) => (
                    <NativeSelectOption key={ver} value={ver}>
                      {ver}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
            )}

            <ManifestFields
              app={pkg}
              hostLimits={hostLimits}
              fields={upgradeFields}
              values={formValues}
              onChange={(k, v) => {
                setFormValues((prev) => ({ ...prev, [k]: v }));
                setFormError('');
              }}
              disabled={submitting}
            />

            {(added.length > 0 || removed.length > 0) && (
              <Alert variant={removed.length ? 'warning' : 'default'}>
                <AlertDescription className="space-y-1 text-sm [overflow-wrap:anywhere]">
                  {!!added.length && (
                    <p>{t('apps.addBuildModules', { items: moduleNames(added) })}</p>
                  )}
                  {!!removed.length && <p>{removalText}</p>}
                </AlertDescription>
              </Alert>
            )}

            <div className="space-y-3 border-t border-border pt-4">
              {canArchive ? (
                <UpgradeBackupField
                  mode={backupMode}
                  disabled={submitting}
                  preview={preview}
                  onChange={(mode) => {
                    setBackupMode(mode);
                    setFormError('');
                  }}
                />
              ) : (
                <div className="space-y-1">
                  <label className="inline-flex cursor-pointer items-center gap-2 select-none">
                    <input
                      type="checkbox"
                      checked={backup}
                      disabled={submitting}
                      onChange={(e) => setBackupMode(e.target.checked ? 'settings' : 'none')}
                      className="size-4 rounded border-border accent-primary"
                    />
                    <span className="text-sm font-medium text-foreground">
                      {t('apps.upgradeBackup')}
                    </span>
                  </label>
                  <p className="text-sm text-muted-foreground">{t('apps.upgradeBackupHint')}</p>
                </div>
              )}

              {containerMode && (
                <>
                  <div className="space-y-1">
                    <label className="inline-flex cursor-pointer items-center gap-2 select-none">
                      <input
                        type="checkbox"
                        checked={pullImage}
                        disabled={submitting}
                        onChange={(e) => setPullImage(e.target.checked)}
                        className="size-4 rounded border-border accent-primary"
                      />
                      <span className="text-sm font-medium text-foreground">
                        {t('apps.pullImage')}
                      </span>
                    </label>
                    <p className="text-sm text-muted-foreground">{t('apps.pullImageHint')}</p>
                  </div>
                  {!offline && (
                    <div className="space-y-1">
                      <label className="inline-flex cursor-pointer items-center gap-2 select-none">
                        <input
                          type="checkbox"
                          checked={deleteImage}
                          disabled={submitting}
                          onChange={(e) => setDeleteImage(e.target.checked)}
                          className="size-4 rounded border-border accent-primary"
                        />
                        <span className="text-sm font-medium text-foreground">
                          {t('apps.storeSettings.upgradeDeleteImage')}
                        </span>
                      </label>
                      <p className="text-sm text-muted-foreground">
                        {t('apps.storeSettings.upgradeDeleteImageDesc')}
                      </p>
                    </div>
                  )}
                </>
              )}
            </div>
          </form>
        )}

        {canReview && (
          <DeploymentRollback
            installId={instance.install_id}
            displayName={displayName}
            onNavigate={onClose}
            submitting={submitting}
            pending={rollingBack}
            setBusy={setRollingBack}
            setFormError={setFormError}
            onQueued={(taskId, title) => {
              onClose();
              onTaskStarted(taskId, title);
            }}
          />
        )}

        {formError && (
          <Alert variant="destructive">
            <AlertDescription>{formError}</AlertDescription>
          </Alert>
        )}
      </div>

      <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t px-5 py-3 justify-end">
        <Button type="button" variant="outline" disabled={submitting} onClick={onClose}>
          {t('common.cancel')}
        </Button>
        {!rollbackOnly && (
          <Button
            type="submit"
            form={formId}
            disabled={!upgradeAction || submitting || backupPending}
          >
            {upgrading && <Spinner />}
            {t(rebuild ? 'apps.rebuild' : 'apps.confirmUpgrade')}
          </Button>
        )}
      </footer>
    </AppDialog>
  );
  return (
    <>
      <DialogPresence>{upgradeView}</DialogPresence>
      <DialogPresence>{switchView}</DialogPresence>
    </>
  );
}
