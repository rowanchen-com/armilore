import { usePanelTab } from '@/hooks/use-panel-cache-state';
import { useCallback, useState } from 'react';
import { DownloadButton } from '@/components/common/download-button';
import { Archive, Trash as Trash2 } from '@phosphor-icons/react';
import { Link, useSearchParams } from 'react-router';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { ConfigSnapshotsTab } from '@/components/backups/config-snapshots-tab';
import { CloudStorageTab } from '@/components/backups/cloud-storage-tab';
import { ObjectBackupsTab } from '@/components/backups/object-backups-tab';
import { CopyButton } from '@/components/common/copy-button';
import { NativeInput } from '@/components/ui/native-input';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { useBackupActions } from '@/components/backups/use-backup-actions';
import { api, apiUpload, ApiRequestError, errorMessage } from '@/lib/api';
import { StorageSelect } from '@/components/backups/storage-select';
import type { StorageTarget } from '@/lib/backup-storage';
import { useConfirm } from '@/hooks/use-confirm';
import { getCachedResponse } from '@/lib/query-cache';
import { formatBytes, formatTimestamp } from '@/lib/format';

interface BackupFile {
  name: string;
  size: number;
  registered: boolean;
  revision: string;
  modified: number;
}

interface BackupsResponse {
  dir: string;
  items: BackupFile[];
  root: string;
}

export function BackupsPage() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const siteId = params.get('site');
  const record = params.get('record');
  const compose = params.get('compose') || undefined;
  const directory = params.get('directory') ?? undefined;
  const linkedObject =
    siteId !== null || record !== null || compose !== undefined || directory !== undefined;
  const tab = usePanelTab(
    'backups',
    params.get('tab') ?? (linkedObject ? 'objects' : null),
    ['snapshots', 'objects', 'configs', 'cloud'],
    'snapshots',
  );
  const [backups, setBackups] = useState(() => getCachedResponse<BackupsResponse>('/backups'));
  const { dir, root, items } = backups ?? { dir: '', root: '', items: [] };
  const snapshots = tab === 'snapshots';
  const confirm = useConfirm();
  const [accounts, setAccounts] = useState<StorageTarget[]>([]);
  const [destination, setDestination] = useState(0);
  const [queued, setQueued] = useState(false);
  const readSnapshots = useCallback(
    async (read: PollFetcher) => {
      if (snapshots) setBackups(await read<BackupsResponse>('/backups'));
      if (snapshots) setAccounts(await read<StorageTarget[]>('/backup-targets'));
    },
    [snapshots],
  );
  const { loading, loadError, refresh } = usePolling(readSnapshots, {
    trackProgress: true,
    pollMs: 0,
    paused: !snapshots,
  });
  const { pending, run } = useBackupActions<string>();
  const [keepAgents, setKeepAgents] = useState(false);
  const [completed, setCompleted] = useState<{ name: string; sha: string; restore: boolean }[]>([]);
  const verified = completed[0];
  const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
  const command = verified
    ? 'armilore restore --root ' +
      quote(root) +
      ' --backup ' +
      quote(verified.name) +
      ' --sha256 ' +
      quote(verified.sha) +
      ' --confirm' +
      (keepAgents ? ' --keep-agents' : '')
    : '';
  function reportError(err: unknown) {
    if (err instanceof ApiRequestError && [404, 409].includes(err.status)) {
      toast.error(t('fs.outputChanged'));
      refresh();
    } else {
      toast.error(errorMessage(err));
    }
  }

  async function check(item?: BackupFile, restore = false) {
    try {
      if (item) {
        const { name, revision } = item;
        const { sha256 } = await api.post<{ sha256: string }>(
          '/backups/' + encodeURIComponent(name) + '/verify?' + new URLSearchParams({ revision }),
          {},
        );
        setCompleted((queue) => [...queue, { name, sha: sha256, restore }]);
        toast.success(t('common.backupVerified') + ' · ' + name);
      } else {
        const account = accounts.find((a) => a.id === destination);
        const name = await (async () => {
          if (!destination) return (await api.post<{ name: string }>('/backups', {})).name;
          if (!account) throw new Error(t('common.refresh'));
          const record = await api.post<{ filename: string; status: string; error: string }>(
            '/backups/cloud',
            { id: account.id, revision: account.revision },
          );
          if (record.status !== 'success') {
            refresh();
            throw new Error(record.error);
          }
          return record.filename;
        })();
        refresh();
        toast.success(t('common.backupCreated') + ' · ' + name);
      }
    } catch (e) {
      reportError(e);
    }
  }

  async function removeBackup({ name, revision }: BackupFile) {
    try {
      await api.delete(
        '/backups/' + encodeURIComponent(name) + '?' + new URLSearchParams({ revision }),
      );
      toast.success(t('backups.deleted') + ' · ' + name);
      refresh();
    } catch (e) {
      reportError(e);
    }
  }

  return (
    <Card>
      <CardHeader className="flex-wrap gap-3">
        <div className="min-w-0 max-w-full space-y-2">
          <Tabs
            value={tab}
            className="min-w-0 max-w-full overflow-x-auto"
            onValueChange={(v) => setParams({ tab: v })}
          >
            <TabsList>
              <TabsTrigger value="snapshots">{t('bk.tabSnapshots')}</TabsTrigger>
              <TabsTrigger value="objects">{t('bk.tabObjects')}</TabsTrigger>
              <TabsTrigger value="configs">{t('apps.snap.tab')}</TabsTrigger>
              <TabsTrigger value="cloud">{t('bk.tabCloud')}</TabsTrigger>
            </TabsList>
          </Tabs>
          {tab === 'snapshots' && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle className="text-sm">{t('backups.scope')}</CardTitle>
                {dir && (
                  <span className="rounded-md border border-border bg-muted/50 px-2 py-0.5 text-xs text-muted-foreground tabular-nums">
                    {dir}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span>{t('backups.scopeHint')}</span>
                <Link to="/databases" className="font-medium text-primary hover:underline">
                  {t('backups.business')}
                </Link>
              </div>
            </>
          )}
        </div>
        {tab === 'snapshots' && (
          <div className="flex flex-wrap items-center gap-2">
            <StorageSelect
              targets={accounts}
              value={destination}
              onChange={setDestination}
              className="max-w-52"
            />
            <Button asChild variant="outline" disabled={pending.has('import')}>
              <label>
                {t('bk.importApp')}
                <NativeInput
                  type="file"
                  className="sr-only"
                  accept=".sqlite"
                  disabled={pending.has('import')}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (!file) return;
                    void run('import', async () => {
                      if (
                        !(await confirm({
                          title: t('bk.importApp'),
                          description: t('backups.trust') + ' ' + file.name,
                        }))
                      )
                        return;
                      await apiUpload(
                        '/backups/import',
                        file,
                        new AbortController().signal,
                        () => {},
                      );
                      refresh();
                      toast.success(t('common.created'));
                    });
                  }}
                />
              </label>
            </Button>
            <AsyncButton onClick={() => check()}>
              <Archive />
              {t('jobs.backup')}
            </AsyncButton>
          </div>
        )}
      </CardHeader>
      {tab === 'objects' ? (
        <ObjectBackupsTab
          siteId={siteId}
          record={record}
          directory={directory}
          compose={compose}
          key={JSON.stringify([record, siteId, directory, compose])}
          siteScope={params.get('scope') === 'website' ? 'website' : 'database'}
        />
      ) : tab === 'configs' ? (
        <ConfigSnapshotsTab />
      ) : tab === 'cloud' ? (
        <CloudStorageTab />
      ) : (
        <CardContent className="p-0">
          {loadError && (
            <Alert variant="destructive" className="m-4">
              <AlertDescription className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 break-words">{loadError}</span>
                <Button size="sm" variant="outline" onClick={refresh}>
                  {t('common.refresh')}
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {(!loadError || items.length > 0) && (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('backups.fileName')}</TableHead>
                  <TableHead>{t('backups.size')}</TableHead>
                  <TableHead>{t('backups.time')}</TableHead>
                  <TableHead className="text-right">{t('common.actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={4} className="py-10 text-center text-muted-foreground">
                      {t(loading || !backups ? 'common.loading' : 'common.empty')}
                    </TableCell>
                  </TableRow>
                ) : (
                  items.map((item) => (
                    <TableRow key={item.name + ':' + item.revision}>
                      <TableCell className="font-medium tabular-nums">{item.name}</TableCell>
                      <TableCell className="tabular-nums">{formatBytes(item.size)}</TableCell>
                      <TableCell className="tabular-nums">
                        {formatTimestamp(item.modified)}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="inline-flex items-center gap-1.5">
                          {item.registered ? (
                            <>
                              <AsyncButton
                                size="sm"
                                variant="outline"
                                disabled={pending.has(item.name)}
                                onClick={() => run(item.name, () => check(item))}
                              >
                                {t('jobs.check')}
                              </AsyncButton>
                              <AsyncButton
                                size="sm"
                                variant="outline"
                                disabled={pending.has(item.name)}
                                onClick={() => run(item.name, () => check(item, true))}
                              >
                                {t('backups.restore')}
                              </AsyncButton>
                            </>
                          ) : (
                            <Badge variant="warning" className="mr-1">
                              {t('backups.unregistered')}
                            </Badge>
                          )}
                          <DownloadButton
                            variant="ghost"
                            size="icon-sm"
                            label={t('backups.download')}
                            source={{
                              endpoint: '/backups/' + encodeURIComponent(item.name) + '/download',
                              name: item.name,
                              revision: item.revision,
                              size: item.size,
                            }}
                          />
                          <AsyncButton
                            size="icon-sm"
                            variant="ghost"
                            disabled={pending.has(item.name)}
                            aria-label={t('common.delete')}
                            title={t('common.delete')}
                            confirm={{
                              title: t('backups.deleteTitle', { name: item.name }),
                              description: t('backups.deleteDesc'),
                              confirmText: t('common.delete'),
                              destructive: true,
                            }}
                            onClick={() => run(item.name, () => removeBackup(item))}
                          >
                            <Trash2 className="text-destructive" />
                          </AsyncButton>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          )}
        </CardContent>
      )}
      <Dialog
        open={snapshots && !!verified}
        onOpenChange={(open) => {
          if (!open && !pending.has('restore')) {
            setKeepAgents(false);
            setCompleted((queue) => queue.slice(1));
          }
        }}
      >
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t('backups.verified')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-1 rounded-md border border-border bg-muted/45 p-3.5 font-mono text-xs break-all">
            <div className="font-medium text-foreground">{verified?.name}</div>
            <div className="text-muted-foreground">SHA-256 {verified?.sha}</div>
          </div>
          {verified?.restore && (
            <div className="space-y-3 text-sm">
              <Alert variant="warning">
                <AlertDescription className="text-xs leading-relaxed">
                  {t('backups.warning')}
                </AlertDescription>
              </Alert>
              <label className="flex items-start gap-2 rounded-md border p-3">
                <NativeInput
                  className="mt-1 accent-primary"
                  type="checkbox"
                  checked={keepAgents}
                  onChange={(e) => setKeepAgents(e.target.checked)}
                />
                <span className="space-y-1">
                  <span className="block font-medium">{t('bk.keepAgents')}</span>
                  <span className="block text-xs leading-relaxed text-muted-foreground">
                    {t('bk.keepHint')}
                  </span>
                </span>
              </label>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t('backups.procedure')}
              </p>
              <Button
                variant="destructive"
                disabled={queued || pending.has('restore')}
                onClick={() =>
                  void run('restore', async () => {
                    if (
                      !(await confirm({
                        title: t('backups.restartRestore'),
                        description: t('backups.warning'),
                        typeToConfirm: verified.name,
                        destructive: true,
                      }))
                    )
                      return;
                    await api.post('/backups/restore', {
                      name: verified.name,
                      confirm: verified.name,
                      sha: verified.sha,
                      keep_agents: keepAgents,
                    });
                    setQueued(true);
                    toast.success(t('jobs.queued'));
                  })
                }
              >
                {t(queued ? 'jobs.queued' : 'backups.restartRestore')}
              </Button>
              <div className="min-w-0 max-w-full space-y-2">
                {[
                  'systemctl stop armilore.service',
                  command,
                  'systemctl start armilore.service',
                ].map((line, index) => (
                  <div
                    key={line}
                    className="flex items-center gap-3 rounded-md border border-border bg-muted/25 px-3 py-2.5"
                  >
                    <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-mono text-xs font-semibold text-muted-foreground">
                      {index + 1}
                    </span>
                    <code className="flex-1 text-xs break-all text-foreground">{line}</code>
                    <CopyButton text={line} size="icon-sm" variant="outline" />
                  </div>
                ))}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
