import { useCallback, useEffect, useState } from 'react';
import { PlugsConnected, Plus, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { CardContent } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';

export interface StorageTarget {
  id: number;
  name: string;
  kind: string;
  endpoint: string;
  bucket: string;
  region: string;
  prefix: string;
  username: string;
  extra?: Record<string, unknown>;
}

export function CloudStorageTab() {
  const { t } = useI18n();
  const [targets, setTargets] = useState<StorageTarget[]>([]);
  const [open, setOpen] = useState(false);

  const [name, setName] = useState('');
  const [kind, setKind] = useState('s3');
  const [endpoint, setEndpoint] = useState('');
  const [bucket, setBucket] = useState('');
  const [region, setRegion] = useState('us-east-1');
  const [prefix, setPrefix] = useState('armilore');
  const [username, setUsername] = useState('');
  const [secret, setSecret] = useState('');
  const [virtualHost, setVirtualHost] = useState(false);
  const [sftpPort, setSftpPort] = useState('22');
  const [sftpKeyPath, setSftpKeyPath] = useState('');

  const load = useCallback(async () => {
    try {
      const list = await api.get<StorageTarget[]>('/backup-targets');
      setTargets(list || []);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  function onKindChange(next: string) {
    if (next !== kind) {
      setSecret('');
      setSftpKeyPath('');
      setUsername('');
      setEndpoint('');
      setBucket('');
    }
    setKind(next);
    if (next === 'oss' || next === 'cos') {
      setVirtualHost(true);
    } else if (next === 's3' || next === 'r2') {
      setVirtualHost(false);
    }
    if (next === 'sftp' && !prefix.startsWith('/')) {
      setPrefix('/var/backups/armilore');
    } else if (next !== 'sftp' && prefix === '/var/backups/armilore') {
      setPrefix('armilore');
    }
  }

  async function save() {
    const extra: Record<string, unknown> = {};
    if (['s3', 'oss', 'cos', 'r2'].includes(kind)) {
      extra.virtual_host = virtualHost;
    } else if (kind === 'sftp') {
      extra.port = sftpPort.trim() === '' ? 22 : Number(sftpPort);
      if (sftpKeyPath.trim()) extra.identity_file = sftpKeyPath.trim();
    }
    try {
      await api.post('/backup-targets', {
        name: name.trim(),
        kind,
        endpoint: endpoint.trim(),
        bucket: bucket.trim(),
        region: region.trim(),
        prefix: prefix.trim(),
        username: username.trim(),
        secret,
        extra,
      });
      toast.success(t('common.save'));
      setOpen(false);
      setName('');
      setSecret('');
      setSftpKeyPath('');
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  async function testTarget(id: number) {
    try {
      const res = await api.post<{ reachable: boolean; error?: string }>(
        `/backup-targets/${id}/test`,
        {},
      );
      if (res.reachable) toast.success(t('bk.testOk'));
      else toast.error(res.error || t('common.failed'));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  const isS3Like = ['s3', 'oss', 'cos', 'r2'].includes(kind);

  return (
    <CardContent className="space-y-4 p-4">
      <div className="flex items-center justify-end">
        <Button size="sm" onClick={() => setOpen(true)}>
          <Plus weight="bold" className="size-3.5" />
          {t('bk.addStorage')}
        </Button>
      </div>
      <div className="overflow-hidden rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('common.name')}</TableHead>
              <TableHead>{t('bk.storageType')}</TableHead>
              <TableHead>{t('bk.endpoint')}</TableHead>
              <TableHead>{t('bk.bucket')}</TableHead>
              <TableHead className="text-right">{t('common.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {targets.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="py-10 text-center text-muted-foreground">
                  {t('common.empty')}
                </TableCell>
              </TableRow>
            ) : (
              targets.map((tg) => (
                <TableRow key={tg.id}>
                  <TableCell className="font-medium">{tg.name}</TableCell>
                  <TableCell>
                    <Badge variant="outline" className="font-mono uppercase">
                      {tg.kind}
                    </Badge>
                  </TableCell>
                  <TableCell className="max-w-64 truncate font-mono text-xs">
                    {tg.endpoint}
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {tg.bucket || '—'}
                    {tg.prefix ? (tg.prefix.startsWith('/') ? tg.prefix : `/${tg.prefix}`) : ''}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="inline-flex items-center gap-1.5">
                      <AsyncButton size="sm" variant="outline" onClick={() => testTarget(tg.id)}>
                        <PlugsConnected className="size-3.5" />
                        {t('bk.testTarget')}
                      </AsyncButton>
                      <AsyncButton
                        size="icon-sm"
                        variant="ghost"
                        onClick={async () => {
                          await api.delete(`/backup-targets/${tg.id}`);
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

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[86vh] max-w-lg overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t('bk.addStorage')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('common.name')}
              />
              <NativeSelect value={kind} onChange={(e) => onKindChange(e.target.value)}>
                <NativeSelectOption value="s3">S3 / MinIO</NativeSelectOption>
                <NativeSelectOption value="oss">Aliyun OSS</NativeSelectOption>
                <NativeSelectOption value="cos">Tencent COS</NativeSelectOption>
                <NativeSelectOption value="r2">Cloudflare R2</NativeSelectOption>
                <NativeSelectOption value="webdav">WebDAV</NativeSelectOption>
                <NativeSelectOption value="sftp">SFTP (SSH)</NativeSelectOption>
              </NativeSelect>
            </div>

            {kind === 'sftp' ? (
              <>
                <div className="grid grid-cols-12 gap-2">
                  <Input
                    className="col-span-8 font-mono"
                    value={endpoint}
                    onChange={(e) => setEndpoint(e.target.value)}
                    placeholder="backup.example.com"
                  />
                  <Input
                    className="col-span-4 font-mono"
                    type="number"
                    min={1}
                    max={65535}
                    value={sftpPort}
                    onChange={(e) => setSftpPort(e.target.value)}
                    placeholder={t('bk.sftpPort')}
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <Input
                    className="font-mono"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="root"
                  />
                  <Input
                    className="font-mono"
                    value={prefix}
                    onChange={(e) => setPrefix(e.target.value)}
                    placeholder="/var/backups/armilore"
                  />
                </div>
                <Input
                  className="font-mono"
                  value={sftpKeyPath}
                  onChange={(e) => setSftpKeyPath(e.target.value)}
                  placeholder={t('bk.sftpKeyPath')}
                />
                <div className="space-y-1">
                  <Label className="text-2xs text-muted-foreground">{t('bk.sftpKeyPem')}</Label>
                  <Textarea
                    rows={4}
                    className="font-mono text-xs"
                    value={secret}
                    onChange={(e) => setSecret(e.target.value)}
                    placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                  />
                </div>
              </>
            ) : (
              <>
                <Input
                  className="font-mono"
                  value={endpoint}
                  onChange={(e) => setEndpoint(e.target.value)}
                  placeholder={
                    kind === 'oss'
                      ? 'https://oss-cn-hangzhou.aliyuncs.com'
                      : kind === 'cos'
                        ? 'https://cos.ap-shanghai.myqcloud.com'
                        : 'https://s3.example.com'
                  }
                />
                {isS3Like && (
                  <>
                    <div className="grid grid-cols-2 gap-3">
                      <Input
                        value={bucket}
                        onChange={(e) => setBucket(e.target.value)}
                        placeholder={t('bk.bucket')}
                        className="font-mono"
                      />
                      <Input
                        value={region}
                        onChange={(e) => setRegion(e.target.value)}
                        placeholder={t('bk.region')}
                        className="font-mono"
                      />
                    </div>
                    <label className="flex items-center justify-between rounded-md border px-3 py-2 text-xs">
                      <span>{t('bk.virtualHost')}</span>
                      <Switch checked={virtualHost} onCheckedChange={setVirtualHost} />
                    </label>
                  </>
                )}
                <Input
                  value={prefix}
                  onChange={(e) => setPrefix(e.target.value)}
                  placeholder={t('bk.prefix')}
                  className="font-mono"
                />
                <div className="grid grid-cols-2 gap-3">
                  <Input
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder={t('bk.accessKey')}
                    className="font-mono"
                  />
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={secret}
                    onChange={(e) => setSecret(e.target.value)}
                    placeholder={t('bk.secretKey')}
                  />
                </div>
              </>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {t('common.cancel')}
            </Button>
            <AsyncButton onClick={save}>{t('common.save')}</AsyncButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </CardContent>
  );
}
