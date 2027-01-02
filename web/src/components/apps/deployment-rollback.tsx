import { useState } from 'react';
import { Link } from 'react-router';
import { useDeploymentReview } from '@/hooks/use-deployment-review';
import { ArrowCounterClockwise as RotateCcw } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, ApiRequestError, errorMessage } from '@/lib/api';

interface RollbackTarget {
  revision: string;
  version: string;
  tag: string;
  container: string;
  image_id: string;
  needs_migration: boolean;
  local: boolean;
  downloadable: boolean;
  supports_stopped: boolean;
  backup_record: number | null;
}

interface RollbackProps {
  installId: number;
  displayName: string;
  submitting: boolean;
  pending: boolean;
  setBusy: (value: boolean) => void;
  setFormError: (message: string) => void;
  onNavigate?: () => void;
  forBackup?: number;
  onQueued: (taskId: number, title: string) => void;
}

export function DeploymentRollback({
  installId,
  displayName,
  submitting,
  pending,
  setBusy,
  setFormError,
  onQueued,
  onNavigate,
  forBackup,
}: RollbackProps) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const {
    review,
    loading,
    error,
    refresh: refreshReview,
  } = useDeploymentReview<{ target: RollbackTarget | null }>(installId, 'rollback');
  const rollback = review?.target;
  const changed =
    forBackup != null && (rollback?.backup_record !== forBackup || !rollback.supports_stopped);
  const [selection, setSelection] = useState<{ revision: string; stopped: boolean }>();
  const keepStopped =
    !!rollback?.supports_stopped &&
    (forBackup != null ||
      (selection?.revision === rollback.revision ? selection.stopped : !!rollback.backup_record));
  const scope = t(
    keepStopped
      ? 'apps.stoppedRollbackHint'
      : rollback?.supports_stopped
        ? 'apps.startRollbackHint'
        : 'apps.rollbackScope',
  );
  const available =
    rollback && !changed && !rollback.needs_migration && (rollback.local || rollback.downloadable);
  const summary = rollback
    ? t('apps.rollbackTarget', {
        version: rollback.version,
        tag: rollback.tag,
        name: rollback.container,
        image: rollback.image_id.slice(7, 19),
      })
    : '';
  async function handleRollback() {
    if (submitting || !rollback || !available) return;
    const ok = await confirm({
      title: t('apps.confirmTitle', { action: t('apps.rollback'), app: displayName }),
      description: summary + ' · ' + scope,
      confirmText: t('apps.rollback'),
      destructive: true,
    });
    if (!ok) return;

    setBusy(true);
    setFormError('');
    try {
      const res = await api.post<{ id: number; status: string }>(
        `/apps/installed/${installId}/operate`,
        { action: 'rollback', rollback_revision: rollback.revision, keep_stopped: keepStopped },
      );
      if (forBackup == null) toast.success(t('apps.actionQueued'));
      onQueued(res.id, `${t('apps.rollback')} / ${displayName}`);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 409) refreshReview();
      setFormError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={forBackup ? 'space-y-3' : 'space-y-2 border-t border-border pt-4'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">{t('apps.rollbackAction')}</h3>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={submitting || loading}
          onClick={refreshReview}
        >
          {t('common.refresh')}
        </Button>
      </div>
      <div
        className="space-y-1 text-sm text-muted-foreground [overflow-wrap:anywhere]"
        aria-live="polite"
      >
        {loading ? (
          <Spinner />
        ) : error ? (
          <p className="text-destructive">{error}</p>
        ) : changed ? (
          <p className="text-destructive">{t('bk.planChanged')}</p>
        ) : !rollback ? (
          <p>{t('apps.rollbackNone')}</p>
        ) : (
          <>
            <p className="text-foreground" title={rollback.image_id}>
              {summary}
            </p>
            <p className={available ? undefined : 'text-destructive'}>
              {t(
                rollback.needs_migration
                  ? 'apps.rollbackMigration'
                  : rollback.local
                    ? 'apps.rollbackLocal'
                    : rollback.downloadable
                      ? 'apps.rollbackPull'
                      : 'apps.rollbackMissing',
              )}
            </p>
            {forBackup == null && rollback.backup_record != null && (
              <Link
                className="inline-block text-foreground underline underline-offset-4"
                to={'/backups?record=' + rollback.backup_record}
                onClick={onNavigate}
              >
                {t('bk.history')} #{rollback.backup_record}
              </Link>
            )}
            {forBackup == null && available && rollback.supports_stopped && (
              <label className="flex items-center gap-2 py-1 font-medium text-foreground">
                <NativeInput
                  type="checkbox"
                  checked={keepStopped}
                  disabled={submitting}
                  onChange={(event) =>
                    setSelection({ revision: rollback.revision, stopped: event.target.checked })
                  }
                />
                {t('apps.keepStopped')}
              </label>
            )}
            {available && <p>{scope}</p>}
          </>
        )}
      </div>
      {rollback && (
        <Button
          type="button"
          variant="outline"
          disabled={!available || submitting}
          onClick={() => void handleRollback()}
        >
          {pending ? <Spinner /> : <RotateCcw weight="regular" className="size-3.5" />}
          {t(forBackup ? 'bk.rollbackStopped' : 'apps.rollback')}
        </Button>
      )}
    </section>
  );
}
