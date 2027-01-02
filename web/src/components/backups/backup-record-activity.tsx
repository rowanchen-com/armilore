import { Link } from 'react-router';
import { StatusBadge } from '@/components/common/status-badge';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/hooks/use-i18n';
import { instanceDatabaseLink } from '@/lib/databases/instance';
import { formatTimestamp } from '@/lib/format';
import { restoreStates, type BackupRecord } from './backup-record';

// Preflight can fail without changing the previous restore or its safety copy.
export function BackupActivity({
  record: r,
  onShowTask,
  onLeave,
}: {
  record: BackupRecord;
  onShowTask: (id: number) => void;
  onLeave?: () => void;
}) {
  const { t } = useI18n();
  const active = r.active_task;
  const imported = r.import_task_id;
  const last = r.restore_task_id;
  const restart = r.resume_task_id;
  const state = r.restore_state;
  const target = r.instance_restore_instance;
  const restored = r.instance_restore_target;
  const destination = target ? target.name + ' #' + target.instance + ' / ' + restored : restored;
  const isFailure = state === 'failed' || state === 'interrupted' || state === 'files_recovered';
  return (
    <>
      {active && active !== last && (
        <Button type="button" size="xs" variant="link" onClick={() => onShowTask(active)}>
          {t('tasks.log')} #{active}
        </Button>
      )}
      {imported && imported !== active && (
        <Button
          type="button"
          size="xs"
          variant="link"
          className="mt-1 block h-auto px-0"
          onClick={() => onShowTask(imported)}
        >
          {t('bk.importApp')} #{imported}
        </Button>
      )}
      {r.resume_failed && (
        <div className="mt-1 max-w-52 text-xs text-destructive">
          <p>{t('bk.resumeFailed')}</p>
          {restart && restart !== active && (
            <Button
              type="button"
              size="xs"
              variant="link"
              className="h-auto px-0"
              onClick={() => onShowTask(restart)}
            >
              {t('tasks.log')} #{restart}
            </Button>
          )}
        </div>
      )}
      {last && r.restore_task_status && (
        <div className="mt-1 flex items-center gap-1">
          <Button
            type="button"
            size="xs"
            variant="link"
            className="h-auto px-0"
            onClick={() => onShowTask(last)}
          >
            {t('bk.restore')} #{last}
          </Button>
          <StatusBadge status={r.restore_task_status} />
        </div>
      )}
      {r.restored_directory && (
        <Link
          className="mt-1 block max-w-64 break-all text-xs text-primary hover:underline"
          to={
            (r.scope === 'compose' ? '/containers?compose=' : '/files?path=') +
            encodeURIComponent(r.restored_directory)
          }
        >
          {t(r.scope === 'compose' ? 'bk.newCompose' : 'bk.lastDirectory')} · {r.restored_directory}
        </Link>
      )}
      {state && (
        <div className="mt-1 max-w-64 text-xs">
          <span className={isFailure ? 'text-destructive' : 'text-muted-foreground'}>
            {t(restoreStates[state])} · {formatTimestamp(r.restore_time)}
          </span>
          {r.instance_restore_target && (
            <div className="wrap-anywhere">
              {t('sqlImport.target')} ·{' '}
              {target && state === 'restored' ? (
                <Link
                  className="text-primary hover:underline"
                  onClick={onLeave}
                  to={instanceDatabaseLink(target, r.instance_restore_target)}
                >
                  {destination}
                </Link>
              ) : (
                destination
              )}
            </div>
          )}
          {r.restore_error && (
            <div className="line-clamp-3 break-words text-destructive" title={r.restore_error}>
              {r.restore_error}
            </div>
          )}
          {r.safety_id > 0 && (
            <div>
              {t('bk.safety', { id: r.safety_id })}
              {r.linked_database && ' · ' + t(r.safety_combined ? 'bk.pair' : 'bk.siteFiles')}
            </div>
          )}
        </div>
      )}
    </>
  );
}
