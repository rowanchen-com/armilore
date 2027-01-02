import { ArrowCounterClockwise, CloudArrowDown, DotsThree, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api } from '@/lib/api';
import type { SubmittedTask } from '@/lib/tasks/status';
import { LocalCopy } from './local-copy';
import { RetryUpload } from './retry-upload';
import type { BackupRecord } from './backup-record';

export interface RecordActionsProps {
  restoreOnly?: boolean;
  record: BackupRecord;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onSubmitted: (job: SubmittedTask) => void;
  change: (action: () => Promise<void>) => Promise<void>;
  restore: (safety?: boolean) => Promise<void>;
  onRollback: () => void;
  onInstanceRestore: () => void;
  onDirectoryRestore: () => void;
}

export function BackupRecordActions({
  record: r,
  restoreOnly,
  busy,
  onBusy,
  onSubmitted,
  change,
  restore,
  onRollback,
  onInstanceRestore,
  onDirectoryRestore,
}: RecordActionsProps) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const canSafetyRecover =
    !r.site_unavailable &&
    !r.app_unavailable &&
    r.safety_id > 0 &&
    !!r.safety_sha256 &&
    ['failed', 'interrupted'].includes(r.restore_state);
  const canRetrieve = !r.local && !!r.remote_path;
  const canRollback = r.rollback_install_id != null && r.local;
  const canInstanceRestore =
    r.scope === 'instance_database' &&
    !!r.instance_source &&
    (r.local || (r.status === 'success' && !!r.remote_path && r.has_storage));
  const canStandardRestore =
    r.scope !== 'panel' &&
    r.scope !== 'instance_database' &&
    r.rollback_install_id == null &&
    !r.site_unavailable &&
    !r.app_unavailable &&
    (r.local || !!r.remote_path);
  const deleteDisabled =
    busy ||
    r.status === 'uploading' ||
    r.protected ||
    r.rollback_install_id != null ||
    r.restore_state === 'applying' ||
    (r.safety_id > 0 && ['failed', 'interrupted'].includes(r.restore_state));
  const showOverflowRetrieve =
    canRetrieve && (canSafetyRecover || canInstanceRestore || canStandardRestore);

  function retrieve() {
    return change(async () => {
      onSubmitted(await api.post<SubmittedTask>('/backup-records/' + r.id + '/retrieve', {}));
    });
  }

  return (
    <fieldset
      disabled={busy || !!r.active_task}
      className="inline-flex items-center justify-end gap-1.5"
    >
      {!restoreOnly && r.local && r.has_storage && !r.remote_path && r.status === 'partial' && (
        <RetryUpload
          record={r}
          onSubmitted={onSubmitted}
          onBusy={onBusy}
          disabled={busy || r.restore_state === 'applying'}
        />
      )}
      {canSafetyRecover && (
        <AsyncButton
          size="sm"
          disabled={busy || (!!r.safety_combined && (r.binding_changed || r.needs_maintenance))}
          onClick={() => restore(true)}
        >
          {t('bk.recover')}
        </AsyncButton>
      )}
      {canRetrieve && !showOverflowRetrieve && (
        <AsyncButton variant="outline" size="sm" disabled={busy} onClick={retrieve}>
          {t('bk.retrieve')}
        </AsyncButton>
      )}
      {canRollback && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy || r.restore_state === 'applying'}
          onClick={onRollback}
        >
          <ArrowCounterClockwise className="size-3.5" />
          {t('bk.rollbackStopped')}
        </Button>
      )}
      {canInstanceRestore && (
        <Button
          size="sm"
          variant="outline"
          disabled={busy || r.status === 'uploading' || r.restore_state === 'applying'}
          onClick={onInstanceRestore}
        >
          <ArrowCounterClockwise className="size-3.5" />
          {t('bk.restore')}
        </Button>
      )}
      {canStandardRestore && (
        <AsyncButton
          size="sm"
          variant="outline"
          disabled={
            busy ||
            r.binding_changed ||
            r.needs_maintenance ||
            r.status === 'uploading' ||
            r.restore_state === 'applying'
          }
          onClick={async () =>
            r.scope === 'directory' || r.scope === 'compose' ? onDirectoryRestore() : restore()
          }
        >
          <ArrowCounterClockwise className="size-3.5" />
          {t(
            r.scope === 'compose'
              ? 'bk.restoreCompose'
              : r.scope === 'directory'
                ? 'bk.restoreDirectory'
                : 'bk.restore',
          )}
        </AsyncButton>
      )}
      {!restoreOnly && r.local && (
        <LocalCopy key={[r.id, r.revision, r.sha256].join(':')} record={r} />
      )}
      {!restoreOnly && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={t('common.actions')}
              title={t('common.actions')}
            >
              <DotsThree weight="bold" className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-40">
            {showOverflowRetrieve && (
              <>
                <DropdownMenuItem disabled={busy} onSelect={() => void retrieve()}>
                  <CloudArrowDown className="size-4" />
                  {t('bk.retrieve')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuItem
              variant="destructive"
              disabled={deleteDisabled}
              onSelect={async () => {
                const ok = await confirm({
                  title: t('common.delete'),
                  description: t(
                    !r.local && r.remote_path ? 'bk.removeLastCloud' : 'bk.removeCopies',
                    { name: r.filename },
                  ),
                  destructive: true,
                });
                if (!ok) return;
                await change(async () => {
                  await api.delete(`/backup-records/${r.id}`);
                  toast.success(t('backups.deleted') + ' · ' + r.filename);
                });
              }}
            >
              <Trash className="size-4" />
              {t('common.delete')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </fieldset>
  );
}
