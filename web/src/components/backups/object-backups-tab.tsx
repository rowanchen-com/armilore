import { useCallback, useEffect, useState } from 'react';
import { Archive, ArrowCounterClockwise, DownloadSimple, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { DatabaseTarget } from '@/components/backups/database-target';
import { AsyncButton } from '@/components/async-button';
import type { StorageTarget } from '@/components/backups/cloud-storage-tab';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { api, apiUrl, errorMessage } from '@/lib/api';
import { formatBytes, formatTimestamp } from '@/lib/format';

interface BackupRecord {
  id: number;
  scope: string;
  target_name: string;
  database_name: string;
  storage_name: string;
  filename: string;
  remote_path: string;
  size: number;
  sha256: string;
  status: string;
  error: string;
  created_at: number;
  local: boolean;
  restore_state: string;
  restore_time: number;
  restore_error: string;
  safety_id: number;
  safety_sha256?: string;
  protected: boolean;
}

function label(r: BackupRecord) {
  return r.database_name ? r.target_name + ' / ' + r.database_name : r.target_name;
}
export function ObjectBackupsTab({ siteId }: { siteId?: string | null }) {
  const { t } = useI18n();
  const [cursors, setCursors] = useState<number[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const cursor = cursors.at(-1);
  const [records, setRecords] = useState<BackupRecord[]>([]);
  const [targets, setTargets] = useState<StorageTarget[]>([]);
  const [scope, setScope] = useState<'panel' | 'website' | 'database' | 'app'>('panel');
  const [database, setDatabase] = useState('');
  const [targetName, setTargetName] = useState('');
  const [working, setWorking] = useState(false);
  const [resolving, setResolving] = useState(!!siteId);
  useEffect(() => {
    if (!siteId) return;
    let live = true;
    void api
      .get<{ id: number; spec?: { database?: { profile: string; name: string } } }[]>(
        '/websites',
        true,
      )
      .then((rows) => {
        if (!live) return;
        const linked = rows.find((s) => String(s.id) === siteId)?.spec?.database;
        if (!linked) {
          toast.error(t('siteLink.missing'));
          return;
        }
        setScope('database');
        setTargetName(linked.profile);
        setDatabase(linked.name);
      })
      .catch((e: unknown) => {
        if (live) toast.error(errorMessage(e));
      })
      .finally(() => {
        if (live) setResolving(false);
      });
    return () => {
      live = false;
    };
  }, [siteId, t]);
  const [storageId, setStorageId] = useState('0');

  const load = useCallback(async () => {
    try {
      const [recs, tgs] = await Promise.all([
        api.get<BackupRecord[]>('/backup-records?limit=51' + (cursor ? '&before=' + cursor : '')),
        api.get<StorageTarget[]>('/backup-targets'),
      ]);
      setHasMore(recs.length > 50);
      setRecords(recs.slice(0, 50));
      setTargets(tgs || []);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }, [cursor]);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  useEffect(() => {
    if (!records.some((r) => r.restore_state === 'applying')) return;
    const timer = window.setTimeout(() => void load(), 4000);
    return () => window.clearTimeout(timer);
  }, [records, load]);

  async function restore(r: BackupRecord, safety = false) {
    setWorking(true);
    try {
      const id = safety ? r.safety_id : r.id;
      const sha256 = safety ? r.safety_sha256 : r.sha256;
      await api.post(`/backup-records/${id}/restore`, {
        target_name: r.target_name,
        database_name: r.database_name,
        sha256,
      });
      toast.success(t('bk.restored'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      await load();
      setWorking(false);
    }
  }

  if (resolving) return <CardContent>{t('common.loading')}</CardContent>;
  async function runBackup() {
    try {
      const result = await api.post<BackupRecord>('/backup-records', {
        scope,
        target_name: targetName.trim(),
        database_name: scope === 'database' ? database.trim() : '',
        storage_id: Number(storageId) || 0,
      });
      if (result.status === 'partial') toast.warning(result.error || t('jobs.uploadFailed'));
      else toast.success(t('common.success'));
      setTargetName('');
      setDatabase('');
      if (cursor) setCursors([]);
      else await load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <CardContent className="space-y-4 p-4">
      <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/25 p-3">
        <NativeSelect
          wrapperClassName="w-44"
          value={scope}
          onChange={(e) => {
            setScope(e.target.value as 'panel' | 'website' | 'database' | 'app');
            setTargetName('');
            setDatabase('');
          }}
        >
          <NativeSelectOption value="panel">{t('bk.scopePanel')}</NativeSelectOption>
          <NativeSelectOption value="website">{t('bk.scopeWebsite')}</NativeSelectOption>
          <NativeSelectOption value="database">{t('bk.scopeDatabase')}</NativeSelectOption>
          <NativeSelectOption value="app">{t('bk.scopeApp')}</NativeSelectOption>
        </NativeSelect>
        {scope === 'database' ? (
          <DatabaseTarget
            profile={targetName}
            database={database}
            onChange={(profile, name) => {
              setTargetName(profile);
              setDatabase(name);
            }}
          />
        ) : (
          scope !== 'panel' && (
            <Input
              className="max-w-xs font-mono"
              placeholder={t('bk.targetName')}
              value={targetName}
              onChange={(e) => setTargetName(e.target.value)}
            />
          )
        )}
        <NativeSelect
          wrapperClassName="w-48"
          value={storageId}
          onChange={(e) => setStorageId(e.target.value)}
        >
          <NativeSelectOption value="0">{t('bk.localOnly')}</NativeSelectOption>
          {targets.map((tg) => (
            <NativeSelectOption key={tg.id} value={String(tg.id)}>
              {tg.name} ({tg.kind.toUpperCase()})
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <AsyncButton
          size="sm"
          disabled={working || (scope !== 'panel' && !targetName.trim())}
          onClick={runBackup}
        >
          <Archive className="size-3.5" />
          {t('bk.createObject')}
        </AsyncButton>
      </div>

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
            {records.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="py-10 text-center text-muted-foreground">
                  {t('common.empty')}
                </TableCell>
              </TableRow>
            ) : (
              records.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>
                    <Badge variant="outline" className="font-mono uppercase">
                      {r.scope}
                    </Badge>
                    <div className="mt-0.5 text-2xs text-muted-foreground">{label(r)}</div>
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    <div>
                      <span className="text-muted-foreground">#{r.id} </span>
                      {r.filename}
                    </div>
                    {!r.local && (
                      <Badge variant="warning">
                        {t(r.remote_path ? 'bk.remoteOnly' : 'bk.missing')}
                      </Badge>
                    )}
                    {r.protected && <Badge variant="outline">{t('bk.protected')}</Badge>}
                    <div className="text-2xs text-muted-foreground">{r.sha256.slice(0, 16)}…</div>
                  </TableCell>
                  <TableCell className="text-xs">
                    <div>{r.storage_name}</div>
                    {r.remote_path && (
                      <div
                        className="max-w-44 truncate font-mono text-2xs text-muted-foreground"
                        title={r.remote_path}
                      >
                        {r.remote_path}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="font-mono text-xs tabular-nums">
                    {formatBytes(r.size)}
                  </TableCell>
                  <TableCell>
                    <Badge variant={r.status === 'success' ? 'success' : 'warning'}>
                      {r.status}
                    </Badge>
                    {r.restore_state && (
                      <div className="mt-1 max-w-64 text-xs">
                        <span
                          className={
                            ['failed', 'interrupted'].includes(r.restore_state)
                              ? 'text-destructive'
                              : 'text-muted-foreground'
                          }
                        >
                          {t(
                            r.restore_state === 'applying'
                              ? 'bk.applying'
                              : r.restore_state === 'interrupted'
                                ? 'bk.interrupted'
                                : r.restore_state === 'failed'
                                  ? 'bk.restoreFailed'
                                  : r.restore_state === 'recovered'
                                    ? 'bk.recovered'
                                    : 'bk.restored',
                          )}
                          {' · '}
                          {formatTimestamp(r.restore_time)}
                        </span>
                        {r.restore_error && (
                          <div className="break-words text-destructive">{r.restore_error}</div>
                        )}
                        {r.safety_id > 0 && <div>{t('bk.safety', { id: r.safety_id })}</div>}
                      </div>
                    )}
                    {r.error && (
                      <div className="max-w-44 truncate text-2xs text-destructive" title={r.error}>
                        {r.error}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="font-mono text-xs tabular-nums">
                    {formatTimestamp(r.created_at)}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="inline-flex items-center gap-1">
                      {r.safety_id > 0 &&
                        r.safety_sha256 &&
                        ['failed', 'interrupted'].includes(r.restore_state) && (
                          <AsyncButton
                            size="sm"
                            disabled={working}
                            confirm={{
                              title: t('bk.recover'),
                              description: t('bk.recoverHint', {
                                id: r.safety_id,
                                name: label(r),
                              }),
                              typeToConfirm: r.database_name || r.target_name,
                              destructive: true,
                            }}
                            onClick={() => restore(r, true)}
                          >
                            {t('bk.recover')}
                          </AsyncButton>
                        )}
                      {!r.local && r.remote_path && (
                        <AsyncButton
                          variant="outline"
                          size="sm"
                          disabled={working}
                          onClick={async () => {
                            setWorking(true);
                            try {
                              await api.post(`/backup-records/${r.id}/retrieve`, {});
                              toast.success(t('bk.retrieved'));
                              await load();
                            } catch (e) {
                              toast.error(errorMessage(e));
                            } finally {
                              setWorking(false);
                            }
                          }}
                        >
                          {t('bk.retrieve')}
                        </AsyncButton>
                      )}
                      {r.scope !== 'panel' && (r.local || r.remote_path) && (
                        <AsyncButton
                          size="sm"
                          variant="outline"
                          confirm={{
                            title: t('bk.restoreTitle', { name: label(r) || r.filename }),
                            description: t(
                              r.database_name
                                ? 'bk.restoreSingle'
                                : r.scope === 'database'
                                  ? 'bk.restoreDatabase'
                                  : 'bk.restoreDesc',
                            ),
                            typeToConfirm:
                              r.scope === 'database' ? r.database_name || r.target_name : undefined,
                            confirmText: t('bk.restore'),
                            destructive: true,
                          }}
                          disabled={working || r.restore_state === 'applying'}
                          onClick={() => restore(r)}
                        >
                          <ArrowCounterClockwise className="size-3.5" />
                          {t('bk.restore')}
                        </AsyncButton>
                      )}
                      {r.local && (
                        <Button
                          asChild
                          size="icon-sm"
                          variant="ghost"
                          aria-label={t('backups.download')}
                          title={t('backups.download')}
                        >
                          <a href={apiUrl(`/backup-records/${r.id}/download`)}>
                            <DownloadSimple className="size-4" />
                          </a>
                        </Button>
                      )}
                      <AsyncButton
                        disabled={
                          working ||
                          r.protected ||
                          r.restore_state === 'applying' ||
                          (r.safety_id > 0 && ['failed', 'interrupted'].includes(r.restore_state))
                        }
                        size="icon-sm"
                        variant="ghost"
                        confirm={{
                          title: t('common.delete'),
                          description: t('bk.removeCopies', { name: r.filename }),
                          destructive: true,
                        }}
                        onClick={async () => {
                          await api.delete(`/backup-records/${r.id}`);
                          await load();
                        }}
                      >
                        <Trash className="text-destructive" />
                      </AsyncButton>
                    </div>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
      {(cursor || hasMore) && (
        <div className="flex items-center justify-end gap-3 text-xs">
          <Button
            size="sm"
            variant="outline"
            disabled={!cursor || working}
            onClick={() => setCursors((prev) => prev.slice(0, -1))}
          >
            ‹
          </Button>
          {cursors.length + 1}
          <Button
            size="sm"
            variant="outline"
            disabled={!hasMore || working}
            onClick={() => setCursors((prev) => [...prev, records.at(-1)!.id])}
          >
            ›
          </Button>
        </div>
      )}
    </CardContent>
  );
}
