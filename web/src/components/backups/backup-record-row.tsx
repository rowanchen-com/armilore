import { Link } from 'react-router';
import { CopyButton } from '@/components/common/copy-button';
import { StatusBadge } from '@/components/common/status-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { TableCell, TableRow } from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { api } from '@/lib/api';
import { formatBytes, formatTimestamp } from '@/lib/format';
import type { SubmittedTask } from '@/lib/tasks/status';
import { CloudCopies } from './cloud-copies';
import { scopeLabels } from './backup-sources';
import { ExclusionList } from './directory-target';
import { recordLabel } from './backup-record';
import { BackupActivity } from './backup-record-activity';
import { BackupRecordActions, type RecordActionsProps } from './backup-record-actions';

interface Props extends RecordActionsProps {
  appImport?: boolean;
  currentDirectory?: string;
  onShowTask: (id: number) => void;
  onLeave?: () => void;
}
export function BackupRecordRow({
  appImport,
  currentDirectory,
  onShowTask,
  onLeave,
  ...actions
}: Props) {
  const { t } = useI18n();
  const { record: r, busy, change, onSubmitted } = actions;
  return (
    <TableRow>
      {!appImport && (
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
            {recordLabel(r)}
            {r.scope === 'instance_database' && !r.instance_install_id && (
              <p className="mt-1 text-xs font-normal text-muted-foreground">
                {t('bk.instanceChoose')}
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
            r.app_version && <div className="text-xs text-muted-foreground">{r.app_version}</div>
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
      )}
      <TableCell className="min-w-52 max-w-80 font-mono text-xs">
        <div className="break-all">
          <span className="text-muted-foreground">#{r.id} </span>
          {r.filename}
        </div>
        {appImport && (
          <div className="mt-1 space-y-1 break-all font-sans text-muted-foreground">
            <p>
              {formatTimestamp(r.created_at)} · {formatBytes(r.size)}
            </p>
            <p>
              {r.app_version} · {r.storage_id ? r.storage_name : t('bk.localOnly')}
            </p>
            {r.app_unavailable && <p>{t('bk.appUnavailable')}</p>}
            {r.rollback_install_id != null && <p>{t('bk.rollbackBeforeRestore')}</p>}
            {r.external_sources > 0 && (
              <p>{t('bk.externalSources', { count: r.external_sources })}</p>
            )}
          </div>
        )}
        {!r.local && (
          <Badge
            variant={r.local_released_at && r.remote_path ? 'outline' : 'warning'}
            title={r.local_released_at ? formatTimestamp(r.local_released_at) : undefined}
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
      {!appImport && (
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
              working={busy}
              submit={(action) =>
                change(async () => {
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
      )}
      {!appImport && (
        <TableCell className="font-mono text-xs tabular-nums">{formatBytes(r.size)}</TableCell>
      )}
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
                onClick={onLeave}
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
      {!appImport && (
        <TableCell className="font-mono text-xs tabular-nums">
          {formatTimestamp(r.created_at)}
        </TableCell>
      )}
      <TableCell className="text-right">
        <BackupRecordActions {...actions} restoreOnly={appImport} />
      </TableCell>
    </TableRow>
  );
}
