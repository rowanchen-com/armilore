import { useCallback, useState } from 'react';
import { useNavigate, Link } from 'react-router';
import {
  ArrowCounterClockwise,
  ArrowsClockwise,
  CloudArrowDown,
  DotsThree,
  Trash,
} from '@phosphor-icons/react';
import { DialogPresence } from '@/components/ui/dialog';
import type { SubmittedTask } from '@/lib/tasks/status';
import { AppDialog } from '@/components/apps/app-dialog';
import { DeploymentRollback } from '@/components/apps/deployment-rollback';
import { AsyncButton } from '@/components/common/async-button';
import { CopyButton } from '@/components/common/copy-button';
import { StatusBadge } from '@/components/common/status-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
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
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { LocalCopy } from './local-copy';
import { toast } from 'sonner';
import { getCachedResponse } from '@/lib/query-cache';
import { useBackupActions } from './use-backup-actions';
import { api } from '@/lib/api';
import { nativeDatabaseLink, type NativeSource } from '@/lib/databases/native';
import { formatBytes, formatTimestamp } from '@/lib/format';

import { submitRestore, type RestoreRecord } from './restore';
import { NativeRestore } from './native-restore';
import { ComposeRestore } from './compose-backup';
import { DirectoryRestore, ExclusionList } from './directory-target';
import { RetryUpload } from './retry-upload';
import { CloudCopies } from './cloud-copies';
import { scopeLabels } from './backup-sources';

export interface BackupRecord extends RestoreRecord {
  scope: keyof typeof scopeLabels;
  native_install_id: number | null;
  native_source: NativeSource | null;
  native_restore_instance: NativeSource | null;
  native_restore_target: string | null;
  directory_excludes?: string;
  directory_identity?: string;
  restored_directory?: string;
  site_unavailable: boolean;
  binding_changed: boolean;
  needs_maintenance: boolean;
  app_unavailable: boolean;
  rollback_install_id: number | null;
  app_install_id: number | null;
  app_package: string | null;
  upgrade_tag: string | null;
  upgrade_image: string | null;
  external_sources: number;
  project_backup: boolean;
  resume_failed: boolean;
  resume_task_id: number | null;
  storage_name: string;
  storage_id: number;
  has_storage: boolean;
  filename: string;
  remote_path: string;
  remote_checked_at: number;
  remote_check_ok: boolean;
  remote_check_task: number | null;
  local_released_at: number;
  size: number;
  status: string;
  error: string;
  created_at: number;
  local: boolean;
  revision: string | null;
  active_task: number | null;
  restore_state: keyof typeof restoreStates | '';
  restore_time: number;
  restore_error: string;
  restore_task_id: number | null;
  restore_task_status: string | null;
  protected: boolean;
}

function label(r: BackupRecord) {
  return r.database_name
    ? r.target_name + ' / ' + r.database_name
    : r.current_domain || r.target_name;
}

const restoreStates = {
  applying: 'bk.applying',
  interrupted: 'bk.interrupted',
  failed: 'bk.restoreFailed',
  recovered: 'bk.recovered',
  files_recovered: 'bk.filesRecovered',
  restored: 'bk.restored',
} as const;

// Preflight can fail without changing the previous restore or its safety copy.
function BackupActivity({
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
  const last = r.restore_task_id;
  const restart = r.resume_task_id;
  const state = r.restore_state;
  const target = r.native_restore_instance;
  const restored = r.native_restore_target;
  const destination = target ? target.name + ' #' + target.instance + ' / ' + restored : restored;
  const isFailure = state === 'failed' || state === 'interrupted' || state === 'files_recovered';
  return (
    <>
      {active && active !== last && (
        <Button type="button" size="xs" variant="link" onClick={() => onShowTask(active)}>
          {t('tasks.log')} #{active}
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
          {r.native_restore_target && (
            <div className="wrap-anywhere">
              {t('sqlImport.target')} ·{' '}
              {target && state === 'restored' ? (
                <Link
                  className="text-primary hover:underline"
                  onClick={onLeave}
                  to={nativeDatabaseLink(target, r.native_restore_target)}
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

export function BackupRecords({
  filter,
  currentDirectory,
  version,
  onSubmitted,
  onShowTask,
  onLeave,
  onShowService,
  linkedWebsiteId,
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
  working: boolean;
  setWorking: (v: boolean) => void;
}) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const [rollback, setRollback] = useState<BackupRecord>();
  const [rollbackError, setRollbackError] = useState('');
  const [nativeRestore, setNativeRestore] = useState<BackupRecord>();
  const [restoreDir, setRestoreDir] = useState<BackupRecord>();
  const [cursors, setCursors] = useState<number[]>([]);
  const cursor = cursors.at(-1);
  const { pending, mark, run } = useBackupActions<number>();
  const query = new URLSearchParams(filter);
  query.set('limit', '51');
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
    delayMs: filter.startsWith('scope=directory&') ? 300 : 0,
  });
  function change(record: BackupRecord, action: () => Promise<void>) {
    return run(record.id, async () => {
      try {
        await action();
      } finally {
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
          else
            void navigate(
              '/apps?' +
                new URLSearchParams({ focus: app.package, instance: String(app.install_id) }),
            );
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
            title={label(rollback) + ' · ' + t('bk.history') + ' #' + rollback.id}
            busy={working}
            onClose={() => setRollback(undefined)}
          >
            <div className="space-y-3 overflow-y-auto px-5 pb-5">
              <DeploymentRollback
                installId={rollback.rollback_install_id}
                forBackup={rollback.id}
                displayName={label(rollback)}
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
        {nativeRestore && (
          <NativeRestore
            record={nativeRestore}
            close={() => setNativeRestore(undefined)}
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
              <TableHead>{t('bk.scope')}</TableHead>
              <TableHead>{t('backups.fileName')}</TableHead>
              <TableHead>{t('bk.storage')}</TableHead>
              <TableHead>{t('backups.size')}</TableHead>
              <TableHead>{t('common.status')}</TableHead>
              <TableHead>{t('backups.time')}</TableHead>
              <TableHead className="text-right">{t('common.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!records?.length ? (
              <TableRow>
                <TableCell colSpan={7} className="py-10 text-center text-muted-foreground">
                  {records ? t('common.empty') : loadError ? '—' : t('common.loading')}
                </TableCell>
              </TableRow>
            ) : (
              records.slice(0, 50).map((r) => (
                <TableRow key={r.id}>
                  <TableCell>
                    <Badge variant="outline">
                      {t(
                        r.scope === 'database' && !r.database_name
                          ? 'bk.instance'
                          : r.linked_database
                            ? 'bk.pair'
                            : scopeLabels[r.scope],
                      )}
                    </Badge>
                    <div className="mt-1 min-w-32 max-w-52 break-all text-sm font-medium">
                      {label(r)}
                      {r.scope === 'native_database' && !r.native_install_id && (
                        <p className="mt-1 text-xs font-normal text-muted-foreground">
                          {t('bk.nativeChoose')}
                        </p>
                      )}
                    </div>
                    {r.scope === 'directory' && (
                      <div className="max-w-52">
                        {currentDirectory && currentDirectory !== r.directory_identity && (
                          <p className="mt-1 text-xs text-amber-800 dark:text-amber-300">
                            {t('bk.previousDirectory')}
                          </p>
                        )}
                        <ExclusionList rules={r.directory_excludes} />
                      </div>
                    )}
                    {r.current_domain && r.current_domain !== r.target_name && (
                      <div className="max-w-52 break-all text-xs text-muted-foreground">
                        {t('bk.previousDomain', { domain: r.target_name })}
                      </div>
                    )}
                    {r.upgrade_image && r.upgrade_tag ? (
                      <div className="mt-1 max-w-52 break-all text-xs text-muted-foreground">
                        {t(r.project_backup ? 'apps.backupProject' : 'apps.beforeUpgrade')} ·{' '}
                        <span className="font-mono" title={r.upgrade_image}>
                          {r.upgrade_tag} · {r.upgrade_image.slice(7, 19)}
                        </span>
                        {r.external_sources > 0 && (
                          <div>{t('bk.externalSources', { count: r.external_sources })}</div>
                        )}
                      </div>
                    ) : (
                      r.app_version && (
                        <div className="text-xs text-muted-foreground">{r.app_version}</div>
                      )
                    )}
                    {r.linked_database && (
                      <div className="mt-1 max-w-64 whitespace-normal break-all text-xs">
                        {r.linked_profile} / {r.linked_database}
                        {!r.site_unavailable && (r.binding_changed || r.needs_maintenance) && (
                          <p className="mt-1 break-words text-amber-800 dark:text-amber-300">
                            {t(r.binding_changed ? 'bk.bindingChanged' : 'bk.pairMaintenance')}
                          </p>
                        )}
                      </div>
                    )}
                    {(r.website_root || r.app_root) && (
                      <div
                        className="mt-1 max-w-52 truncate font-mono text-xs text-muted-foreground"
                        title={r.website_root || r.app_root || undefined}
                      >
                        {r.website_root || r.app_root}
                      </div>
                    )}
                    {r.rollback_install_id != null ? (
                      <p className="mt-1 max-w-52 text-xs text-muted-foreground">
                        {t('bk.rollbackBeforeRestore')}
                      </p>
                    ) : (
                      (r.site_unavailable || r.app_unavailable) && (
                        <p className="mt-1 max-w-52 text-xs text-amber-700 dark:text-amber-300">
                          {t(r.app_unavailable ? 'bk.appUnavailable' : 'bk.siteUnavailable')}
                        </p>
                      )
                    )}
                  </TableCell>
                  <TableCell className="min-w-52 max-w-80 font-mono text-xs">
                    <div className="break-all">
                      <span className="text-muted-foreground">#{r.id} </span>
                      {r.filename}
                    </div>
                    {!r.local && (
                      <Badge
                        variant={r.local_released_at && r.remote_path ? 'outline' : 'warning'}
                        title={
                          r.local_released_at ? formatTimestamp(r.local_released_at) : undefined
                        }
                      >
                        {t(
                          r.remote_path
                            ? r.local_released_at
                              ? 'bk.localReleased'
                              : 'bk.remoteOnly'
                            : 'bk.missing',
                        )}
                      </Badge>
                    )}
                    {r.protected && <Badge variant="outline">{t('bk.protected')}</Badge>}
                    <div className="flex items-center gap-1 text-xs text-muted-foreground">
                      <span title={r.sha256}>SHA-256 {r.sha256.slice(0, 12)}…</span>
                      <CopyButton text={r.sha256} size="icon-xs" variant="ghost" />
                    </div>
                  </TableCell>
                  <TableCell className="text-xs">
                    <div>{r.storage_id ? r.storage_name : t('bk.localOnly')}</div>
                    {r.remote_path && (
                      <div
                        className="max-w-44 truncate font-mono text-xs text-muted-foreground"
                        title={r.remote_path}
                      >
                        {r.remote_path}
                      </div>
                    )}
                    {r.remote_check_task &&
                      r.remote_check_task !== r.active_task &&
                      r.remote_check_task !== r.restore_task_id && (
                        <Button
                          type="button"
                          size="xs"
                          variant="link"
                          className="block h-auto px-0"
                          onClick={() => onShowTask(r.remote_check_task!)}
                        >
                          {t('tasks.log')} #{r.remote_check_task}
                        </Button>
                      )}
                    {r.remote_path && r.has_storage && r.status === 'success' && (
                      <CloudCopies
                        record={r}
                        working={pending.has(r.id)}
                        submit={(action) =>
                          change(r, async () => {
                            const job = await api.post<SubmittedTask>(
                              '/backup-records/' + r.id + '/' + action,
                              { sha256: r.sha256, storage_id: r.storage_id },
                            );
                            onSubmitted(job);
                          })
                        }
                      />
                    )}
                  </TableCell>
                  <TableCell className="font-mono text-xs tabular-nums">
                    {formatBytes(r.size)}
                  </TableCell>
                  <TableCell>
                    {r.status === 'uploading' ? (
                      <Badge variant="secondary">{t('fs.uploading')}</Badge>
                    ) : (
                      <StatusBadge status={r.status} />
                    )}
                    <BackupActivity record={r} onShowTask={onShowTask} onLeave={onLeave} />
                    {r.restore_state === 'restored' &&
                      r.app_package &&
                      r.app_install_id != null &&
                      !r.app_unavailable && (
                        <Button size="xs" variant="link" className="px-0" asChild>
                          <Link
                            to={
                              '/apps?' +
                              new URLSearchParams({
                                focus: r.app_package,
                                instance: String(r.app_install_id),
                              })
                            }
                          >
                            {t('apps.tab.status')}
                          </Link>
                        </Button>
                      )}
                    {r.error && (
                      <div className="max-w-44 truncate text-xs text-destructive" title={r.error}>
                        {r.error}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="font-mono text-xs tabular-nums">
                    {formatTimestamp(r.created_at)}
                  </TableCell>
                  <TableCell className="text-right">
                    {(() => {
                      const canSafetyRecover =
                        !r.site_unavailable &&
                        !r.app_unavailable &&
                        r.safety_id > 0 &&
                        !!r.safety_sha256 &&
                        ['failed', 'interrupted'].includes(r.restore_state);
                      const canRetrieve = !r.local && !!r.remote_path;
                      const canRollback = r.rollback_install_id != null && r.local;
                      const canNativeRestore =
                        r.scope === 'native_database' &&
                        !!r.native_source &&
                        (r.local || (r.status === 'success' && !!r.remote_path && r.has_storage));
                      const canStandardRestore =
                        r.scope !== 'panel' &&
                        r.scope !== 'native_database' &&
                        r.rollback_install_id == null &&
                        !r.site_unavailable &&
                        !r.app_unavailable &&
                        (r.local || !!r.remote_path);
                      const deleteDisabled =
                        pending.has(r.id) ||
                        r.status === 'uploading' ||
                        r.protected ||
                        r.rollback_install_id != null ||
                        r.restore_state === 'applying' ||
                        (r.safety_id > 0 && ['failed', 'interrupted'].includes(r.restore_state));
                      const showOverflowRetrieve =
                        canRetrieve && (canSafetyRecover || canNativeRestore || canStandardRestore);
                      return (
                        <fieldset
                          disabled={pending.has(r.id) || !!r.active_task}
                          className="inline-flex items-center justify-end gap-1.5"
                        >
                          {r.local && r.has_storage && !r.remote_path && r.status === 'partial' && (
                            <RetryUpload
                              record={r}
                              onSubmitted={onSubmitted}
                              onBusy={(value) => mark(r.id, value)}
                              disabled={pending.has(r.id) || r.restore_state === 'applying'}
                            />
                          )}
                          {canSafetyRecover && (
                            <AsyncButton
                              size="sm"
                              disabled={
                                pending.has(r.id) ||
                                (!!r.safety_combined && (r.binding_changed || r.needs_maintenance))
                              }
                              onClick={() => restore(r, true)}
                            >
                              {t('bk.recover')}
                            </AsyncButton>
                          )}
                          {canRetrieve && !showOverflowRetrieve && (
                            <AsyncButton
                              variant="outline"
                              size="sm"
                              disabled={pending.has(r.id)}
                              onClick={() =>
                                change(r, async () => {
                                  onSubmitted(
                                    await api.post<SubmittedTask>(
                                      '/backup-records/' + r.id + '/retrieve',
                                      {},
                                    ),
                                  );
                                })
                              }
                            >
                              {t('bk.retrieve')}
                            </AsyncButton>
                          )}
                          {canRollback && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={pending.has(r.id) || r.restore_state === 'applying'}
                              onClick={() => {
                                setRollbackError('');
                                setRollback(r);
                              }}
                            >
                              <ArrowCounterClockwise className="size-3.5" />
                              {t('bk.rollbackStopped')}
                            </Button>
                          )}
                          {canNativeRestore && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={
                                pending.has(r.id) ||
                                r.status === 'uploading' ||
                                r.restore_state === 'applying'
                              }
                              onClick={() => setNativeRestore(r)}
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
                                pending.has(r.id) ||
                                r.binding_changed ||
                                r.needs_maintenance ||
                                r.status === 'uploading' ||
                                r.restore_state === 'applying'
                              }
                              onClick={async () =>
                                r.scope === 'directory' || r.scope === 'compose'
                                  ? setRestoreDir(r)
                                  : restore(r)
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
                          {r.local && (
                            <LocalCopy key={[r.id, r.revision, r.sha256].join(':')} record={r} />
                          )}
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
                                  <DropdownMenuItem
                                    disabled={pending.has(r.id)}
                                    onSelect={() =>
                                      void change(r, async () => {
                                        onSubmitted(
                                          await api.post<SubmittedTask>(
                                            '/backup-records/' + r.id + '/retrieve',
                                            {},
                                          ),
                                        );
                                      })
                                    }
                                  >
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
                                      !r.local && r.remote_path
                                        ? 'bk.removeLastCloud'
                                        : 'bk.removeCopies',
                                      { name: r.filename },
                                    ),
                                    destructive: true,
                                  });
                                  if (!ok) return;
                                  await change(r, async () => {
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
                        </fieldset>
                      );
                    })()}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
      {(cursor || (records && records.length > 50)) && (
        <div className="flex items-center justify-end gap-3 text-xs">
          <Button
            size="sm"
            variant="outline"
            aria-label={t('common.previousPage')}
            disabled={!cursor || working || loading}
            onClick={() => setCursors((prev) => prev.slice(0, -1))}
          >
            ‹
          </Button>
          {cursors.length + 1}
          <Button
            size="sm"
            variant="outline"
            aria-label={t('common.nextPage')}
            disabled={!records || records.length <= 50 || working || loading}
            onClick={() => {
              if (records?.[49]) setCursors((prev) => [...prev, records[49].id]);
            }}
          >
            ›
          </Button>
        </div>
      )}
    </>
  );
}
