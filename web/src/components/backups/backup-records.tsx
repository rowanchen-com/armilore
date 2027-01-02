import { useCallback, useState } from 'react';
import { useNavigate } from 'react-router';
import { ArrowsClockwise } from '@phosphor-icons/react';
import { DialogPresence } from '@/components/ui/dialog';
import type { SubmittedTask } from '@/lib/tasks/status';
import { AppDialog } from '@/components/apps/app-dialog';
import { DeploymentRollback } from '@/components/apps/deployment-rollback';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { CursorPagination } from '@/components/common/table-pagination';
import { usePageSize } from '@/hooks/use-table-page';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { getCachedResponse } from '@/lib/query-cache';
import { useBackupActions } from './use-backup-actions';
import { submitRestore } from './restore';
import { InstanceRestore } from './instance-restore';
import { ComposeRestore } from './compose-backup';
import { DirectoryRestore } from './directory-target';
import { recordLabel, type BackupRecord } from './backup-record';
import { BackupRecordRow } from './backup-record-row';

export function BackupRecords({
  filter,
  currentDirectory,
  version,
  onSubmitted,
  onShowTask,
  onLeave,
  onShowService,
  linkedWebsiteId,
  appImport,
  exclusive = appImport,
  working,
  setWorking,
}: {
  filter: string;
  currentDirectory?: string;
  version: number;
  onSubmitted: (job: SubmittedTask) => void;
  onShowTask: (id: number) => void;
  onLeave?: () => void;
  onShowService?: () => void;
  linkedWebsiteId?: number;
  appImport?: boolean;
  exclusive?: boolean;
  working: boolean;
  setWorking: (v: boolean) => void;
}) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const [rollback, setRollback] = useState<BackupRecord>();
  const [rollbackError, setRollbackError] = useState('');
  const [instanceRestore, setInstanceRestore] = useState<BackupRecord>();
  const [restoreDir, setRestoreDir] = useState<BackupRecord>();
  const [cursors, setCursors] = useState<number[]>([]);
  const [pageSize, setPageSize] = usePageSize('backups.records', 50);
  const cursor = cursors.at(-1);
  const { pending, mark, run } = useBackupActions<number>();
  const query = new URLSearchParams(filter);
  query.set('limit', String(pageSize + 1));
  if (cursor) query.set('before', String(cursor));
  const path = '/backup-records?' + query;
  const [page, setPage] = useState<{ path: string; rows: BackupRecord[] }>();
  const records = page?.path === path ? page.rows : getCachedResponse<BackupRecord[]>(path);
  const readPage = useCallback(
    async (read: PollFetcher) => {
      const rows = await read<BackupRecord[]>(path);
      setPage({ path, rows });
    },
    [path],
  );
  const polling = records?.some(
    (item) =>
      !!item.active_task || item.restore_state === 'applying' || item.status === 'uploading',
  );
  const { loadError, loading, refresh } = usePolling(readPage, {
    trackProgress: false,
    pollMs: polling ? 4000 : 0,
    refreshKey: version,
    delayMs: query.has('filename') || filter.startsWith('scope=directory&') ? 300 : 0,
  });
  function change(record: BackupRecord, action: () => Promise<void>) {
    return run(record.id, async () => {
      if (exclusive) setWorking(true);
      try {
        await action();
      } finally {
        if (exclusive) setWorking(false);
        refresh();
      }
    });
  }
  function restore(r: BackupRecord, safety = false) {
    return change(r, async () => {
      const result = await submitRestore(
        t,
        confirm,
        r,
        safety,
        (app) => {
          if (onShowService) onShowService();
          else {
            onLeave?.();
            void navigate(
              '/apps?' +
                new URLSearchParams({ focus: app.package, instance: String(app.install_id) }),
            );
          }
        },
        linkedWebsiteId,
      );
      if (result) onSubmitted(result);
    });
  }
  return (
    <>
      <DialogPresence>
        {rollback?.rollback_install_id != null && (
          <AppDialog
            title={recordLabel(rollback) + ' · ' + t('bk.history') + ' #' + rollback.id}
            busy={working}
            onClose={() => setRollback(undefined)}
          >
            <div className="space-y-3 overflow-y-auto px-5 pb-5">
              <DeploymentRollback
                installId={rollback.rollback_install_id}
                forBackup={rollback.id}
                displayName={recordLabel(rollback)}
                submitting={working}
                pending={working}
                setBusy={setWorking}
                setFormError={setRollbackError}
                onQueued={(id) => {
                  setRollback(undefined);
                  onSubmitted({ task_id: id });
                }}
              />
              {rollbackError && (
                <p role="alert" className="text-destructive">
                  {rollbackError}
                </p>
              )}
            </div>
          </AppDialog>
        )}
      </DialogPresence>
      <DialogPresence>
        {instanceRestore && (
          <InstanceRestore
            record={instanceRestore}
            close={() => setInstanceRestore(undefined)}
            onSubmitted={onSubmitted}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {restoreDir?.scope === 'compose' ? (
          <ComposeRestore
            record={restoreDir}
            close={() => setRestoreDir(undefined)}
            onSubmitted={onSubmitted}
          />
        ) : (
          restoreDir && (
            <DirectoryRestore
              record={restoreDir}
              previous={!!currentDirectory && restoreDir.directory_identity !== currentDirectory}
              close={() => setRestoreDir(undefined)}
              onSubmitted={onSubmitted}
            />
          )
        )}
      </DialogPresence>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">{t(filter ? 'bk.targetHistory' : 'bk.history')}</h3>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={refresh}
          disabled={loading || working}
        >
          <ArrowsClockwise className={loading ? 'size-3.5 animate-spin' : 'size-3.5'} />
          {t('common.refresh')}
        </Button>
      </div>
      {loadError && (
        <p role="alert" className="text-sm break-all text-destructive">
          {loadError}
        </p>
      )}
      <div className="overflow-hidden rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              {!appImport && <TableHead>{t('bk.scope')}</TableHead>}
              <TableHead>{t('backups.fileName')}</TableHead>
              {!appImport && <TableHead>{t('bk.storage')}</TableHead>}
              {!appImport && <TableHead>{t('backups.size')}</TableHead>}
              <TableHead>{t('common.status')}</TableHead>
              {!appImport && <TableHead>{t('backups.time')}</TableHead>}
              <TableHead className="text-right">{t('common.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!records?.length ? (
              <TableRow>
                <TableCell
                  colSpan={appImport ? 3 : 7}
                  className="py-10 text-center text-muted-foreground"
                >
                  {records
                    ? t(query.has('filename') ? 'common.noResults' : 'common.empty')
                    : loadError
                      ? '—'
                      : t('common.loading')}
                </TableCell>
              </TableRow>
            ) : (
              records.slice(0, pageSize).map((r) => (
                <BackupRecordRow
                  key={r.id}
                  record={r}
                  appImport={appImport}
                  currentDirectory={currentDirectory}
                  onShowTask={onShowTask}
                  onLeave={onLeave}
                  onSubmitted={onSubmitted}
                  busy={pending.has(r.id) || (!!exclusive && working)}
                  onBusy={(value) => {
                    if (exclusive) setWorking(value);
                    mark(r.id, value);
                  }}
                  change={(action) => change(r, action)}
                  restore={(safety) => restore(r, safety)}
                  onRollback={() => {
                    setRollbackError('');
                    setRollback(r);
                  }}
                  onInstanceRestore={() => setInstanceRestore(r)}
                  onDirectoryRestore={() => setRestoreDir(r)}
                />
              ))
            )}
          </TableBody>
        </Table>
      </div>
      <CursorPagination
        cursors={cursors}
        setCursors={setCursors}
        next={records && records.length > pageSize ? records[pageSize - 1]?.id : undefined}
        disabled={working || loading}
        pageSize={pageSize}
        onPageSizeChange={setPageSize}
      />
    </>
  );
}
