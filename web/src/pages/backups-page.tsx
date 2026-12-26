import { useCallback, useEffect, useState } from 'react';
import { Archive, DownloadSimple, Trash as Trash2 } from '@phosphor-icons/react';
import { Link } from 'react-router';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { CloudStorageTab } from '@/components/backups/cloud-storage-tab';
import { useSearchParams } from 'react-router';
import { ObjectBackupsTab } from '@/components/backups/object-backups-tab';
import { CopyButton } from '@/components/copy-button';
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
import { api, apiUrl, errorMessage } from '@/lib/api';
import { formatBytes, formatTimestamp } from '@/lib/format';

interface BackupFile {
  name: string;
  size: number;
  registered: boolean;
  modified: number;
}

export function BackupsPage() {
  const { t } = useI18n();
  const [params] = useSearchParams();
  const siteId = params.get('site');
  const [tab, setTab] = useState<'snapshots' | 'objects' | 'cloud'>(
    siteId ? 'objects' : 'snapshots',
  );
  const [dir, setDir] = useState('');
  const [keepAgents, setKeepAgents] = useState(false);
  const [working, setWorking] = useState(false);
  const [verified, setVerified] = useState<{ name: string; sha: string; restore: boolean }>();
  const [root, setRoot] = useState('');
  const [canRestore, setCanRestore] = useState(false);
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
  const [items, setItems] = useState<BackupFile[]>([]);

  const load = useCallback(
    () =>
      api
        .get<{ dir: string; items: BackupFile[]; root: string; offline_restore: boolean }>(
          '/backups',
        )
        .then((res) => {
          setDir(res.dir);
          setRoot(res.root);
          setCanRestore(res.offline_restore);
          setItems(res.items || []);
        })
        .catch((err: unknown) => {
          toast.error(errorMessage(err));
        }),
    [],
  );

  useEffect(() => {
    void load();
  }, [load]);

  /** Verifies one archive when `name` is given; otherwise creates a new backup. */
  async function check(name?: string, restore = false) {
    setWorking(true);
    try {
      if (name) {
        const { sha256 } = await api.post<{ sha256: string }>(
          '/backups/' + encodeURIComponent(name) + '/verify',
          {},
        );
        setKeepAgents(false);
        setVerified({ name, sha: sha256, restore });
        toast.success(t('common.success'));
      } else {
        await api.post('/backups', {});
        await load();
        toast.success(t('common.success'));
      }
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setWorking(false);
    }
  }

  async function removeBackup(name: string) {
    setWorking(true);
    try {
      await api.delete('/backups/' + encodeURIComponent(name));
      toast.success(t('backups.deleted'));
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setWorking(false);
    }
  }

  return (
    <Card>
      <CardHeader className="flex-wrap gap-3">
        <div className="space-y-2">
          <Tabs value={tab} onValueChange={(v) => setTab(v as 'snapshots' | 'objects' | 'cloud')}>
            <TabsList>
              <TabsTrigger value="snapshots">{t('bk.tabSnapshots')}</TabsTrigger>
              <TabsTrigger value="objects">{t('bk.tabObjects')}</TabsTrigger>
              <TabsTrigger value="cloud">{t('bk.tabCloud')}</TabsTrigger>
            </TabsList>
          </Tabs>
          {tab === 'snapshots' && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle className="text-sm">{t('backups.scope')}</CardTitle>
                {dir && (
                  <span className="rounded-md border border-border bg-muted/50 px-2 py-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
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
        <ObjectBackupsTab siteId={siteId} key={siteId} />
      ) : tab === 'cloud' ? (
        <CloudStorageTab />
      ) : (
        <CardContent className="p-0">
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
                    {t('common.empty')}
                  </TableCell>
                </TableRow>
              ) : (
                items.map((item) => (
                  <TableRow key={item.name}>
                    <TableCell className="font-mono font-medium tabular-nums">
                      {item.name}
                    </TableCell>
                    <TableCell className="font-mono tabular-nums">
                      {formatBytes(item.size)}
                    </TableCell>
                    <TableCell className="font-mono tabular-nums">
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
                              onClick={() => check(item.name)}
                            >
                              {t('jobs.check')}
                            </AsyncButton>
                            <AsyncButton
                              size="sm"
                              variant="outline"
                              disabled={working}
                              onClick={() => check(item.name, true)}
                            >
                              {t('backups.restore')}
                            </AsyncButton>
                          </>
                        ) : (
                          <Badge variant="warning" className="mr-1">
                            {t('backups.unregistered')}
                          </Badge>
                        )}
                        <Button
                          asChild
                          size="icon-sm"
                          variant="ghost"
                          aria-label={t('backups.download')}
                          title={t('backups.download')}
                        >
                          <a href={apiUrl(`/backups/${encodeURIComponent(item.name)}/download`)}>
                            <DownloadSimple className="size-4" />
                          </a>
                        </Button>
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
                          onClick={() => removeBackup(item.name)}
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
          {verified?.restore &&
            (canRestore ? (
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
                <div className="space-y-2">
                  {[
                    'systemctl stop armilore.service',
                    command,
                    'systemctl start armilore.service',
                  ].map((line, index) => (
                    <div
                      key={line}
                      className="flex items-center gap-3 rounded-md border border-border bg-muted/25 px-3 py-2.5"
                    >
                      <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-mono text-[11px] font-semibold text-muted-foreground">
                        {index + 1}
                      </span>
                      <code className="flex-1 text-xs break-all text-foreground">{line}</code>
                      <CopyButton text={line} size="icon-sm" variant="outline" />
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">{t('backups.manual')}</p>
            ))}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
