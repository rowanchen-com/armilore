import { isContainerApp, packageForInstance } from '@/lib/apps/instances';
import { useEffect, useId, useMemo, useState, type SubmitEvent } from 'react';
import { toast } from 'sonner';

import { ManifestFields } from '@/components/apps/manifest-fields';
import { AsyncButton } from '@/components/common/async-button';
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
import { formatBytes } from '@/lib/format';
import { api, errorMessage } from '@/lib/api';
import { buildInitialFieldValues, pickLocalized } from '@/lib/apps/fields';
import {
  type AppPackage,
  type DeleteReference,
  type InstalledAppInstance,
  type StoreSettings,
} from '@/lib/apps/types';

interface HistorySummary {
  count: number;
  size: number;
  unavailable: number;
  revision: string;
}

interface RemovalReview {
  references: DeleteReference[];
  history: HistorySummary | null;
  history_error: string | null;
}

interface AppUninstallDialogProps {
  instance: InstalledAppInstance | null;
  pkg: AppPackage | null;
  storeSettings?: StoreSettings;
  onClose: () => void;
  onTaskStarted: (taskId: number, title: string) => void;
}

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

  const [review, setReview] = useState<RemovalReview>();
  const [reviewError, setReviewError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [pausing, setPausing] = useState(false);
  const [formValues, setFormValues] = useState<Record<string, string>>(() =>
    buildInitialFieldValues(pkg, uninstallAction),
  );
  const [forceDelete, setForceDelete] = useState(false);
  const [deleteImage, setDeleteImage] = useState(
    () => storeSettings?.uninstall_delete_image ?? false,
  );
  const [deleteData, setDeleteData] = useState(false);
  const history = review?.history;
  const historyError = review?.history_error;
  const [purgeHistory, setPurgeHistory] = useState(
    () => storeSettings?.uninstall_delete_backup ?? false,
  );
  const [confirmText, setConfirmText] = useState('');
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    api
      .get<RemovalReview>(`/apps/installed/${instance.install_id}/delete-check`, true)
      .then((res) => {
        if (active) setReview(res);
      })
      .catch((err: unknown) => {
        if (active) setReviewError(errorMessage(err));
      });
    return () => {
      active = false;
    };
  }, [instance.install_id, refresh]);

  function recheck() {
    setReview(undefined);
    setReviewError('');
    setFormError('');
    setConfirmText('');
    setRefresh((value) => value + 1);
  }

  const canConfirm = review?.references.length === 0 && confirmText.trim() === confirmToken;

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
          purge_snapshot_revision:
            purgeHistory && history?.count && !history.unavailable ? history.revision : undefined,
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
    <Dialog open onOpenChange={(open) => !open && !submitting && !pausing && onClose()}>
      <DialogContent className="max-w-[520px]" showCloseButton={!pausing && !submitting}>
        <DialogHeader>
          <DialogTitle>{t('apps.uninstallModalTitle', { app: displayName })}</DialogTitle>
          <DialogDescription>{t('apps.confirmDestructive')}</DialogDescription>
        </DialogHeader>

        {!review || review.references.length ? (
          <RemovalBlockers
            review={review}
            reviewError={reviewError}
            pausing={pausing}
            setPausing={setPausing}
            onClose={onClose}
            recheck={recheck}
          />
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-4">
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

            {!!history?.count && !history.unavailable && (
              <div className="space-y-1 rounded-lg border p-3">
                <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium">
                  <input
                    type="checkbox"
                    checked={purgeHistory}
                    disabled={submitting}
                    className="size-4 rounded border-border accent-destructive"
                    onChange={(e) => setPurgeHistory(e.target.checked)}
                  />
                  {t('apps.snap.purge', { count: history.count, size: formatBytes(history.size) })}
                </label>
                <p className="pl-6 text-xs text-muted-foreground">
                  {t(purgeHistory ? 'apps.snap.purgeHint' : 'apps.snap.keepHint')}
                </p>
              </div>
            )}
            {(!!historyError || !!history?.unavailable) && (
              <Alert variant="warning">
                <AlertDescription>
                  {t('apps.snap.keepHint')}{' '}
                  {historyError || t('apps.snap.unavailable', { count: history?.unavailable ?? 0 })}
                </AlertDescription>
              </Alert>
            )}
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
                <AlertDescription>
                  {formError}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={submitting}
                    onClick={recheck}
                  >
                    {t('common.refresh')}
                  </Button>
                </AlertDescription>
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
        )}
      </DialogContent>
    </Dialog>
  );
}

function RemovalBlockers({
  review,
  reviewError,
  pausing,
  setPausing,
  onClose,
  recheck,
}: {
  review?: RemovalReview;
  reviewError: string;
  pausing: boolean;
  setPausing: (value: boolean) => void;
  onClose: () => void;
  recheck: () => void;
}) {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  if (!review && !reviewError)
    return (
      <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner /> {t('common.loading')}
      </div>
    );
  return (
    <div className="space-y-3">
      <Alert variant={reviewError ? 'destructive' : 'warning'}>
        <AlertDescription className="text-sm wrap-anywhere">
          {reviewError || t('apps.uninstallRefsWarn')}
        </AlertDescription>
      </Alert>
      {review && (
        <ul className="divide-y text-sm">
          {review.references.map((ref, index) => (
            <li className="flex items-center gap-3 py-2" key={ref.kind + index}>
              <div className="min-w-0 flex-1 wrap-anywhere">
                <div className="text-xs text-muted-foreground">
                  {t(
                    ref.kind === 'schedule'
                      ? 'nav.schedules'
                      : ref.kind === 'website'
                        ? 'nav.websites'
                        : 'dash.installedApps',
                  )}
                </div>
                {ref.name}
              </div>
              {ref.kind === 'schedule' && (
                <AsyncButton
                  size="sm"
                  variant="outline"
                  disabled={pausing || !isAdmin}
                  confirm={{
                    title: t('jobs.pause') + ' · ' + ref.name,
                    description: t('apps.pauseBackupHint'),
                    confirmText: t('jobs.pause'),
                  }}
                  onClick={async () => {
                    setPausing(true);
                    try {
                      await api.put('/schedules/' + ref.id + '/pause', { revision: ref.revision });
                      toast.success(t('apps.backupPaused', { name: ref.name }));
                    } finally {
                      setPausing(false);
                      recheck();
                    }
                  }}
                >
                  {t('jobs.pause')}
                </AsyncButton>
              )}
            </li>
          ))}
        </ul>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" disabled={pausing} onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button type="button" disabled={pausing} onClick={recheck}>
          {t('common.refresh')}
        </Button>
      </DialogFooter>
    </div>
  );
}
