import { packageForInstance } from '@/lib/app-catalog';
import { useEffect, useId, useMemo, useState, type SubmitEvent } from 'react';
import { toast } from 'sonner';

import { ManifestFields } from '@/components/apps/manifest-fields';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import {
  buildInitialFieldValues,
  isContainerApp,
  pickLocalized,
  type AppPackage,
  type DeleteReference,
  type InstalledAppInstance,
  type StoreSettings,
} from '@/lib/app-catalog';

interface AppUninstallDialogProps {
  instance: InstalledAppInstance | null;
  pkg: AppPackage | null;
  storeSettings?: StoreSettings;
  onClose: () => void;
  onTaskStarted: (taskId: number, title: string) => void;
}

/**
 * 1Panel-style safe Uninstall Dialog with live Dependency Check:
 * - Queries `GET /apps/installed/{install_id}/delete-check` to warn about dependent websites/apps.
 * - Container options: Force uninstall, Delete local image (default from Store Settings),
 *   Delete persistent data dir (OFF by default to protect data).
 * - Requires typing the instance identifier (with a 1-click Auto Fill helper button).
 */
export function AppUninstallDialog(props: AppUninstallDialogProps) {
  const pkg = useMemo(
    () => packageForInstance(props.instance, props.pkg),
    [props.instance, props.pkg],
  );
  if (!props.instance || !pkg) return null;
  return (
    <AppUninstallDialogBody
      key={props.instance.install_id}
      {...props}
      instance={props.instance}
      pkg={pkg}
    />
  );
}

function AppUninstallDialogBody({
  instance,
  pkg,
  storeSettings,
  onClose,
  onTaskStarted,
}: Omit<AppUninstallDialogProps, 'instance' | 'pkg'> & {
  instance: InstalledAppInstance;
  pkg: AppPackage;
}) {
  const { locale, t } = useI18n();
  const { isAdmin } = useAuth();
  const inputId = useId();

  const containerMode = isContainerApp(instance);
  const confirmToken = instance.name || instance.package;
  const displayName =
    instance.name && instance.name !== instance.package
      ? `${instance.app_name} (${instance.name})`
      : instance.app_name;

  const uninstallAction = useMemo(
    () => instance.actions.find((a) => a.id === 'uninstall'),
    [instance.actions],
  );
  const uninstallFields = useMemo(() => uninstallAction?.fields ?? [], [uninstallAction]);

  const [refs, setRefs] = useState<DeleteReference[]>([]);
  const [checked, setChecked] = useState(false);
  const [formValues, setFormValues] = useState<Record<string, string>>(() => {
    const initial = buildInitialFieldValues(pkg, uninstallAction);
    if ('version' in initial && instance.version) {
      initial.version = instance.version;
    }
    return initial;
  });
  const [forceDelete, setForceDelete] = useState(false);
  const [deleteImage, setDeleteImage] = useState(
    () => storeSettings?.uninstall_delete_image ?? false,
  );
  const [deleteData, setDeleteData] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    api
      .get<{ references?: DeleteReference[] }>(
        `/apps/installed/${instance.install_id}/delete-check`,
        true,
      )
      .then((res) => {
        if (active && Array.isArray(res?.references)) {
          setRefs(res.references);
          setChecked(true);
        }
      })
      .catch((err: unknown) => {
        if (active) setFormError(errorMessage(err));
      });
    return () => {
      active = false;
    };
  }, [instance.install_id]);

  const canConfirm =
    checked &&
    confirmText.trim() === confirmToken &&
    (refs.length === 0 || (containerMode && forceDelete));

  async function handleSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!isAdmin || submitting || !canConfirm) return;

    const missing = uninstallFields.filter((f) => f.required && !(formValues[f.key] ?? '').trim());
    if (missing.length > 0) {
      const names = missing.map((f) => pickLocalized(f.label, locale, f.key));
      setFormError(t('apps.requiredFields', { fields: names.join(', ') }));
      return;
    }

    const params: Record<string, string> = {};
    for (const f of uninstallFields) params[f.key] = formValues[f.key] ?? '';

    setSubmitting(true);
    setFormError('');
    try {
      const res = await api.post<{ id: number; status: string }>(
        `/apps/installed/${instance.install_id}/operate`,
        {
          action: 'uninstall',
          force_delete: containerMode ? forceDelete : false,
          delete_image: containerMode ? deleteImage : false,
          delete_data: containerMode ? deleteData : false,
          params: Object.keys(params).length > 0 ? params : undefined,
        },
      );
      toast.success(t('apps.actionQueued'));
      onClose();
      onTaskStarted(res.id, t('apps.uninstallModalTitle', { app: displayName }));
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !submitting && onClose()}>
      <DialogContent className="max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{t('apps.uninstallModalTitle', { app: displayName })}</DialogTitle>
          <DialogDescription>{t('apps.confirmDestructive')}</DialogDescription>
        </DialogHeader>

        <form onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-4">
          {/* Live Dependency Check Warning */}
          {refs.length > 0 && (
            <Alert variant="warning">
              <AlertDescription className="text-xs leading-relaxed">
                {t('apps.uninstallRefsWarn', {
                  items: refs.map((r) => r.name).join('、'),
                })}
              </AlertDescription>
            </Alert>
          )}

          {/* Manifest fields (e.g. PHP version selector, pre-filled to this instance's version) */}
          <ManifestFields
            app={pkg}
            fields={uninstallFields}
            values={formValues}
            onChange={(k, v) => {
              setFormValues((prev) => ({ ...prev, [k]: v }));
              setFormError('');
            }}
            disabled={submitting}
          />

          {/* 1Panel-style Container Cleanup Checkboxes */}
          {containerMode && (
            <div className="space-y-3 rounded-[8px] border border-border bg-muted/35 p-3.5">
              <div className="space-y-0.5">
                <label className="inline-flex cursor-pointer items-center gap-2 select-none">
                  <input
                    type="checkbox"
                    checked={forceDelete}
                    disabled={submitting}
                    onChange={(e) => setForceDelete(e.target.checked)}
                    className="size-4 rounded border-border accent-primary"
                  />
                  <span className="text-xs font-medium text-foreground">
                    {t('apps.uninstallForce')}
                  </span>
                </label>
                <p className="pl-6 text-2xs text-muted-foreground">
                  {t('apps.uninstallForceHint')}
                </p>
              </div>

              <div className="space-y-0.5">
                <label className="inline-flex cursor-pointer items-center gap-2 select-none">
                  <input
                    type="checkbox"
                    checked={deleteImage}
                    disabled={submitting}
                    onChange={(e) => setDeleteImage(e.target.checked)}
                    className="size-4 rounded border-border accent-primary"
                  />
                  <span className="text-xs font-medium text-foreground">
                    {t('apps.uninstallDeleteImage')}
                  </span>
                </label>
                <p className="pl-6 text-2xs text-muted-foreground">
                  {t('apps.uninstallDeleteImageHint')}
                </p>
              </div>

              <div className="space-y-0.5">
                <label className="inline-flex cursor-pointer items-center gap-2 select-none">
                  <input
                    type="checkbox"
                    checked={deleteData}
                    disabled={submitting}
                    onChange={(e) => setDeleteData(e.target.checked)}
                    className="size-4 rounded border-border accent-destructive"
                  />
                  <span className="text-xs font-medium text-destructive">
                    {t('apps.uninstallDeleteData')}
                  </span>
                </label>
                <p className="pl-6 text-2xs text-muted-foreground">
                  {t('apps.uninstallDeleteDataHint', {
                    dir: instance.install_dir || `/opt/armilore/docker/apps/${instance.name}`,
                  })}
                </p>
              </div>
            </div>
          )}

          {/* Safety Confirmation Input + Auto Fill */}
          <div className="space-y-1.5">
            <Label htmlFor={inputId} className="text-xs font-medium text-foreground">
              {t('apps.uninstallConfirmLabel', { name: confirmToken })}
            </Label>
            <div className="flex items-stretch gap-2">
              <Input
                id={inputId}
                value={confirmText}
                disabled={submitting}
                placeholder={confirmToken}
                className="font-mono"
                onChange={(e) => setConfirmText(e.target.value)}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={submitting}
                onClick={() => setConfirmText(confirmToken)}
                className="shrink-0"
              >
                {t('apps.autoFill')}
              </Button>
            </div>
          </div>

          {formError && (
            <Alert variant="destructive">
              <AlertDescription>{formError}</AlertDescription>
            </Alert>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" disabled={submitting} onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              variant="destructive"
              disabled={!isAdmin || submitting || !canConfirm}
            >
              {submitting && <Spinner />}
              {t('apps.confirmUninstall')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
