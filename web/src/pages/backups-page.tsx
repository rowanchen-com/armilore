import { useCallback, useEffect, useState } from 'react';
import { DownloadButton } from '@/components/common/download-button';
import { Archive, Trash as Trash2 } from '@phosphor-icons/react';
import { Link, useSearchParams } from 'react-router';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { ConfigSnapshotsTab } from '@/components/backups/config-snapshots-tab';
import { CloudStorageTab } from '@/components/backups/cloud-storage-tab';
import { ObjectBackupsTab } from '@/components/backups/object-backups-tab';
import { CopyButton } from '@/components/common/copy-button';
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
import { usePageRefresh } from '@/hooks/use-page-refresh';
import { api, ApiRequestError, errorMessage } from '@/lib/api';
import { getCachedResponse, setCachedResponse } from '@/lib/query-cache';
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
  const requestedTab = params.get('tab');
  const tab =
    siteId !== null ||
    record !== null ||
    compose !== undefined ||
    directory !== undefined ||
    requestedTab === 'objects'
      ? 'objects'
      : requestedTab === 'configs'
        ? 'configs'
        : requestedTab === 'cloud'
          ? 'cloud'
          : 'snapshots';
  const initialBackups = getCachedResponse<BackupsResponse>('/backups');
  const [dir, setDir] = useState(() => initialBackups?.dir ?? '');
  const [keepAgents, setKeepAgents] = useState(false);
  const [working, setWorking] = useState(false);
  const [verified, setVerified] = useState<{ name: string; sha: string; restore: boolean }>();
  const [root, setRoot] = useState(() => initialBackups?.root ?? '');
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
  const [items, setItems] = useState<BackupFile[]>(() => initialBackups?.items ?? []);
  const [loading, setLoading] = useState(() => initialBackups === undefined);
  const [loadError, setLoadError] = useState('');

  const load = useCallback((silent = false) => {
    if (!silent) setLoading(true);
    return api
      .get<BackupsResponse>('/backups', silent)
      .then((res) => {
        setCachedResponse('/backups', res);
        setDir(res.dir);
        setRoot(res.root);
        setItems(res.items || []);
        setLoadError('');
      })
      .catch((err: unknown) => {
        const message = errorMessage(err);
        setLoadError(message);
        if (!silent) toast.error(message);
      })
      .finally(() => {
        setLoading(false);
      });
  }, []);

  useEffect(() => {
    if (tab !== 'snapshots') return;
    const warm = getCachedResponse<BackupsResponse>('/backups') !== undefined;
    queueMicrotask(() => {
      void load(warm);
    });
  }, [load, tab]);

  usePageRefresh(() => {
    if (tab === 'snapshots') void load(false);
  });

  async function reportError(err: unknown) {
    if (err instanceof ApiRequestError && [404, 409].includes(err.status)) {
      toast.error(t('fs.outputChanged'));
      await load();
    } else {
      toast.error(errorMessage(err));
    }
  }

  async function check(item?: BackupFile, restore = false) {
    setWorking(true);
    try {
      if (item) {
        const { name, revision } = item;
        const { sha256 } = await api.post<{ sha256: string }>(
          '/backups/' + encodeURIComponent(name) + '/verify?' + new URLSearchParams({ revision }),
          {},
        );
        setKeepAgents(false);
        setVerified({ name, sha: sha256, restore });
        toast.success(t('common.backupVerified'));
      } else {
        await api.post('/backups', {});
        await load();
        toast.success(t('common.backupCreated'));
      }
    } catch (e) {
      await reportError(e);
    } finally {
      setWorking(false);
    }
  }

  async function removeBackup({ name, revision }: BackupFile) {
    setWorking(true);
    try {
      await api.delete(
        '/backups/' + encodeURIComponent(name) + '?' + new URLSearchParams({ revision }),
      );
      toast.success(t('backups.deleted'));
      await load();
    } catch (e) {
      await reportError(e);
    } finally {
      setWorking(false);
    }
  }

  return (
    <Card>
      <CardHeader className="flex-wrap gap-3">
        <div className="min-w-0 max-w-full space-y-2">
          <Tabs
            value={tab}
            className="min-w-0 max-w-full overflow-x-auto"
            onValueChange={(v) => setParams(v === 'snapshots' ? {} : { tab: v })}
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
          <AsyncButton disabled={working} onClick={() => check()}>
            <Archive />
            {t('jobs.backup')}
          </AsyncButton>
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
          {loadError ? (
            <Alert variant="destructive" className="m-4">
              <AlertDescription className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 break-words">{loadError}</span>
                <Button size="sm" variant="outline" onClick={() => void load()}>
                  {t('common.refresh')}
                </Button>
              </AlertDescription>
            </Alert>
          ) : (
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
                      {t(loading ? 'common.loading' : 'common.empty')}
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
                                disabled={working}
                                onClick={() => check(item)}
                              >
                                {t('jobs.check')}
                              </AsyncButton>
                              <AsyncButton
                                size="sm"
                                variant="outline"
                                disabled={working}
                                onClick={() => check(item, true)}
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
                            disabled={working}
                            aria-label={t('common.delete')}
                            title={t('common.delete')}
                            confirm={{
                              title: t('backups.deleteTitle', { name: item.name }),
                              description: t('backups.deleteDesc'),
                              confirmText: t('common.delete'),
                              destructive: true,
                            }}
                            onClick={() => removeBackup(item)}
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
        open={!!verified}
        onOpenChange={(open) => {
          if (!open) setVerified(undefined);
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
                <input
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
