import { packageForInstance } from '@/lib/app-catalog';
import { useId, useMemo, useState, type SubmitEvent } from 'react';
import { ArrowCounterClockwise as RotateCcw } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { ManifestFields } from '@/components/apps/manifest-fields';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { AppDialog } from '@/components/apps/app-dialog';
import { Spinner } from '@/components/ui/spinner';
import { useAuth } from '@/hooks/use-auth';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import {
  buildInitialFieldValues,
  isContainerApp,
  pickLocalized,
  type AppPackage,
  type InstalledAppInstance,
  type StoreSettings,
} from '@/lib/app-catalog';

interface AppUpgradeDrawerProps {
  instance: InstalledAppInstance | null;
  pkg: AppPackage | null;
  storeSettings?: StoreSettings;
  onClose: () => void;
  onTaskStarted: (taskId: number, title: string) => void;
}

export function AppUpgradeDrawer(props: AppUpgradeDrawerProps) {
  const pkg = useMemo(
    () => packageForInstance(props.instance, props.pkg),
    [props.instance, props.pkg],
  );
  if (!props.instance || !pkg) return null;
  return (
    <AppUpgradeDrawerBody
      key={props.instance.install_id}
      {...props}
      instance={props.instance}
      pkg={pkg}
    />
  );
}

function AppUpgradeDrawerBody({
  instance,
  pkg,
  storeSettings,
  onClose,
  onTaskStarted,
}: Omit<AppUpgradeDrawerProps, 'instance' | 'pkg'> & {
  instance: InstalledAppInstance;
  pkg: AppPackage;
}) {
  const { locale, t } = useI18n();
  const { isAdmin } = useAuth();
  const confirm = useConfirm();
  const formId = useId();

  const containerMode = isContainerApp(instance);
  const displayName =
    instance.name && instance.name !== instance.package
      ? `${instance.app_name} (${instance.name})`
      : instance.app_name;
  const upgradeAction = useMemo(
    () => instance.actions.find((a) => a.id === 'upgrade'),
    [instance.actions],
  );
  const rollbackAction = useMemo(
    () => instance.actions.find((a) => a.id === 'rollback'),
    [instance.actions],
  );
  const upgradeFields = useMemo(() => upgradeAction?.fields ?? [], [upgradeAction]);

  const [targetVersion, setTargetVersion] = useState(() =>
    upgradeAction?.resource === 'version'
      ? instance.version
      : instance.versions?.[0] || instance.version || pkg.version,
  );
  const [formValues, setFormValues] = useState<Record<string, string>>(() => {
    const values = buildInitialFieldValues(pkg, upgradeAction);
    for (const field of upgradeFields) {
      const saved =
        field.key === 'build'
          ? instance.build_method
          : field.key === 'profile'
            ? instance.build_profile
            : undefined;
      if (saved && field.options?.includes(saved)) values[field.key] = saved;
    }
    if (values.build === 'prebuilt' && 'profile' in values) values.profile = 'standard';
    if (upgradeAction?.resource === 'version' && 'version' in values)
      values.version = instance.version;
    return values;
  });
  const [backup, setBackup] = useState(() => storeSettings?.upgrade_backup ?? true);
  const [pullImage, setPullImage] = useState(true);
  const [deleteImage, setDeleteImage] = useState(
    () => storeSettings?.upgrade_delete_image ?? false,
  );
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const hasCustomTagField = upgradeFields.some((f) => f.key === 'tag' || f.key === 'version');

  async function handleSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!isAdmin || submitting) return;

    const missing = upgradeFields.filter((f) => f.required && !(formValues[f.key] ?? '').trim());
    if (missing.length > 0) {
      const names = missing.map((f) => pickLocalized(f.label, locale, f.key));
      setFormError(t('apps.requiredFields', { fields: names.join(', ') }));
      return;
    }

    const params: Record<string, string> = {};
    for (const f of upgradeFields) params[f.key] = formValues[f.key] ?? '';

    setSubmitting(true);
    setFormError('');
    try {
      const res = await api.post<{ id: number; status: string }>(
        `/apps/installed/${instance.install_id}/operate`,
        {
          action: 'upgrade',
          version: params.version || params.tag || targetVersion,
          backup,
          pull_image: containerMode ? pullImage : undefined,
          delete_image: containerMode ? deleteImage : undefined,
          params: Object.keys(params).length > 0 ? params : undefined,
        },
      );
      toast.success(t('apps.actionQueued'));
      onClose();
      onTaskStarted(res.id, t('apps.upgradeModalTitle', { app: displayName }));
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRollback() {
    if (!isAdmin || submitting || !rollbackAction) return;
    const ok = await confirm({
      title: t('apps.confirmTitle', { action: t('apps.rollback'), app: displayName }),
      description: t('apps.confirmDestructive'),
      confirmText: t('apps.rollback'),
      destructive: true,
    });
    if (!ok) return;

    setSubmitting(true);
    try {
      const res = await api.post<{ id: number; status: string }>(
        `/apps/installed/${instance.install_id}/operate`,
        { action: 'rollback' },
      );
      toast.success(t('apps.actionQueued'));
      onClose();
      onTaskStarted(res.id, `${t('apps.rollback')} / ${displayName}`);
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AppDialog
      onClose={onClose}
      title={t('apps.upgradeModalTitle', { app: displayName })}
      busy={submitting}
      actions={
        <Badge variant="secondary" className="font-mono">
          {instance.version ? `v${instance.version}` : t('apps.unknownVersion')}
        </Badge>
      }
    >
      <div className="min-h-0 min-w-0 flex-auto space-y-5 overflow-y-auto px-5 py-4 sm:px-6">
        <form id={formId} onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-5">
          <Alert variant="warning">
            <AlertDescription className="text-sm">{t('apps.upgradeWarn')}</AlertDescription>
          </Alert>

          {/* Target Version selector when not explicitly covered by manifest fields */}
          {!hasCustomTagField && (
            <div className="space-y-1.5">
              <Label htmlFor={`${formId}-ver`} className="text-sm font-medium">
                {t('apps.upgradeTarget')}
              </Label>
              {instance.versions.length > 0 ? (
                <NativeSelect
                  id={`${formId}-ver`}
                  value={targetVersion}
                  disabled={submitting}
                  onChange={(e) => setTargetVersion(e.target.value)}
                >
                  {instance.versions.map((ver) => (
                    <NativeSelectOption key={ver} value={ver}>
                      {ver}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              ) : (
                <Input
                  id={`${formId}-ver`}
                  value={`${t('apps.systemDefaultVersion')} (v${pkg.version})`}
                  disabled
                />
              )}
            </div>
          )}

          <ManifestFields
            app={pkg}
            fields={upgradeFields}
            values={formValues}
            onChange={(k, v) => {
              setFormValues((prev) => ({
                ...prev,
                [k]: v,
                ...(k === 'build' && v === 'prebuilt' && 'profile' in prev
                  ? { profile: 'standard' }
                  : {}),
              }));
              if (k === 'version' || (k === 'tag' && instance.versions.includes(v)))
                setTargetVersion(v);
              setFormError('');
            }}
            disabled={submitting}
          />

          <div className="space-y-3 border-t border-border pt-4">
            <div className="space-y-1">
              <label className="inline-flex cursor-pointer items-center gap-2 select-none">
                <input
                  type="checkbox"
                  checked={backup}
                  disabled={submitting}
                  onChange={(e) => setBackup(e.target.checked)}
                  className="size-4 rounded border-border accent-primary"
                />
                <span className="text-sm font-medium text-foreground">
                  {t('apps.upgradeBackup')}
                </span>
              </label>
              <p className="text-sm text-muted-foreground">{t('apps.upgradeBackupHint')}</p>
            </div>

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
              </>
            )}
          </div>

          {rollbackAction && (
            <div className="border-t border-border pt-4">
              <Button
                type="button"
                variant="outline"
                size="default"
                disabled={!isAdmin || submitting}
                onClick={() => void handleRollback()}
              >
                <RotateCcw weight="regular" className="size-3.5" />
                {t('apps.rollbackAction')}
              </Button>
            </div>
          )}

          {formError && (
            <Alert variant="destructive">
              <AlertDescription>{formError}</AlertDescription>
            </Alert>
          )}
        </form>
      </div>

      <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t px-5 py-3 justify-end">
        <Button type="button" variant="outline" disabled={submitting} onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" form={formId} disabled={!isAdmin || submitting}>
          {submitting && <Spinner />}
          {t('apps.confirmUpgrade')}
        </Button>
      </footer>
    </AppDialog>
  );
}
