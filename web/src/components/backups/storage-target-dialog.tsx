import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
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
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import {
  editStorage,
  linkedTarget,
  newStorage,
  sftpAddress,
  storageKinds,
  type StorageKind,
  type StorageTarget,
} from '@/lib/backups/storage';

const examples: Record<StorageKind, string> = {
  s3: 'https://s3.example.com',
  r2: 'https://<account>.r2.cloudflarestorage.com',
  cos: 'https://cos.ap-shanghai.myqcloud.com',
  oss: 'https://oss-cn-hangzhou.aliyuncs.com',
  webdav: 'https://cloud.example.com/dav',
  sftp: 'backup.example.com',
};

export function StorageTargetDialog({
  target,
  close,
  saved,
}: {
  target: StorageTarget | null;
  close: () => void;
  saved: () => void;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(() => (target ? editStorage(target) : newStorage('s3')));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const {
    name,
    kind,
    endpoint,
    bucket,
    region,
    username,
    prefix,
    port,
    virtualHost,
    keyFile,
    secret,
  } = draft;
  const sftp = kind === 'sftp';
  const object = !sftp && kind !== 'webdav';
  const locked = !!target && linkedTarget(target);
  const requiresHost = kind === 'oss' || kind === 'cos';
  const retainSecret =
    target?.has_secret &&
    target.kind === kind &&
    target.username === username.trim() &&
    target.endpoint === endpoint.trim().replace(/\/+$/, '') &&
    target.bucket === bucket.trim() &&
    target.prefix === prefix.trim() &&
    (!sftp || target.extra.port === Number(port)) &&
    (!object || target.extra.virtual_host === virtualHost);

  function change(patch: Partial<typeof draft>) {
    setDraft((prev) => ({ ...prev, ...patch }));
    setError('');
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      await api.post(
        '/backup-targets',
        {
          id: target?.id,
          revision: target?.revision ?? 0,
          name,
          kind,
          endpoint,
          bucket,
          region,
          username,
          prefix,
          secret,
          extra: sftp
            ? { port: Number(port), identity_file: keyFile.trim() || undefined }
            : object
              ? { virtual_host: virtualHost }
              : {},
        },
        true,
      );
      toast.success(t('bk.storageSaved'));
      saved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) close();
      }}
    >
      <DialogContent
        className="flex max-w-[580px] flex-col gap-0 overflow-hidden p-0"
        showCloseButton={!saving}
      >
        <DialogHeader className="m-0 border-b px-5 py-4 pr-12">
          <DialogTitle>{target ? t('bk.editStorage') : t('bk.addStorage')}</DialogTitle>
        </DialogHeader>
        <form onSubmit={(event) => void save(event)} className="flex min-h-0 flex-col">
          <div className="min-h-0 overflow-y-auto px-5 py-4">
            {locked && (
              <Alert className="mb-4">
                <AlertDescription>
                  {t('bk.storageLinked', { schedules: target.schedules, copies: target.copies })}
                </AlertDescription>
              </Alert>
            )}
            <fieldset
              className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2 [&>label]:min-w-0 [&>label]:flex-col [&>label]:items-stretch [&>label]:gap-1.5"
              disabled={saving}
            >
              <Label>
                {t('common.name')}
                <Input
                  required
                  maxLength={80}
                  value={name}
                  onChange={(e) => change({ name: e.target.value })}
                />
              </Label>
              <Label>
                {t('bk.storageType')}
                <NativeSelect
                  value={kind}
                  disabled={locked}
                  onChange={(e) => change({ ...newStorage(e.target.value as StorageKind), name })}
                >
                  {Object.entries(storageKinds).map(([id, label]) => (
                    <NativeSelectOption key={id} value={id}>
                      {label}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Label>
              <Label className={sftp ? '' : 'sm:col-span-2'}>
                {t('bk.endpoint')}
                <Input
                  required
                  className="font-mono"
                  disabled={locked}
                  value={endpoint}
                  placeholder={examples[kind]}
                  onPaste={(event) => {
                    if (!sftp) return;
                    const input = event.currentTarget;
                    if (
                      input.value &&
                      (input.selectionStart !== 0 || input.selectionEnd !== input.value.length)
                    )
                      return;
                    const parsed = sftpAddress(event.clipboardData.getData('text'));
                    event.preventDefault();
                    change({ endpoint: parsed.endpoint, port: String(parsed.port ?? port) });
                  }}
                  onChange={(e) => change({ endpoint: e.target.value })}
                />
              </Label>
              {sftp && (
                <Label>
                  {t('bk.sftpPort')}
                  <Input
                    required
                    type="number"
                    min={1}
                    max={65535}
                    disabled={locked}
                    value={port}
                    onChange={(e) => change({ port: e.target.value })}
                  />
                </Label>
              )}
              {object && (
                <>
                  <Label>
                    {t('bk.bucket')}
                    <Input
                      required
                      disabled={locked}
                      value={bucket}
                      onChange={(e) => change({ bucket: e.target.value })}
                    />
                  </Label>
                  <Label>
                    {t('bk.region')}
                    <Input
                      value={region}
                      required={requiresHost}
                      placeholder={
                        kind === 'oss'
                          ? 'cn-hangzhou'
                          : kind === 'cos'
                            ? 'ap-shanghai'
                            : 'us-east-1'
                      }
                      onChange={(e) => change({ region: e.target.value })}
                    />
                  </Label>
                </>
              )}
              <Label className={sftp ? '' : 'sm:col-span-2'}>
                {t('bk.prefix')}
                <Input
                  className="font-mono"
                  required={sftp}
                  disabled={locked}
                  value={prefix}
                  onChange={(e) => change({ prefix: e.target.value })}
                />
              </Label>
              <Label>
                {object ? 'Access Key' : t('login.username')}
                <Input
                  required={kind !== 'webdav'}
                  disabled={locked && !object}
                  autoComplete="off"
                  value={username}
                  onChange={(e) => change({ username: e.target.value })}
                />
              </Label>
              {sftp ? (
                <>
                  <Label className="sm:col-span-2">
                    {t('bk.sftpKeyPath')}
                    <Input
                      className="font-mono"
                      value={keyFile}
                      disabled={!!secret.trim()}
                      placeholder="/root/.ssh/id_ed25519"
                      onChange={(e) => change({ keyFile: e.target.value })}
                    />
                  </Label>
                  <Label className="sm:col-span-2">
                    {t('bk.sftpKeyPem')}
                    <Textarea
                      rows={4}
                      spellCheck={false}
                      autoComplete="off"
                      className="font-mono text-xs"
                      value={secret}
                      disabled={!!keyFile.trim()}
                      placeholder={
                        retainSecret ? t('bk.keepSecret') : '-----BEGIN OPENSSH PRIVATE KEY-----'
                      }
                      onChange={(e) => change({ secret: e.target.value })}
                    />
                  </Label>
                </>
              ) : (
                <Label>
                  {object ? 'Secret Key' : t('login.password')}
                  <Input
                    type="password"
                    required={object && !retainSecret}
                    autoComplete="new-password"
                    value={secret}
                    placeholder={retainSecret ? t('bk.keepSecret') : ''}
                    onChange={(e) => change({ secret: e.target.value })}
                  />
                </Label>
              )}
              {object && (
                <div className="flex items-center justify-between gap-3 rounded-md border px-3 py-2.5 sm:col-span-2">
                  <Label htmlFor="storage-address-mode" className="text-sm leading-snug">
                    {t('bk.virtualHost')}
                  </Label>
                  <Switch
                    id="storage-address-mode"
                    checked={virtualHost}
                    disabled={locked || requiresHost}
                    onCheckedChange={(v) => change({ virtualHost: v })}
                  />
                </div>
              )}
            </fieldset>
          </div>
          {error && (
            <Alert variant="destructive" className="max-h-28 overflow-auto rounded-none border-x-0">
              <AlertDescription className="break-words">{error}</AlertDescription>
            </Alert>
          )}
          <DialogFooter className="mt-0 border-t px-5 py-3">
            <Button type="button" variant="outline" disabled={saving} onClick={close}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={saving}>
              {saving && <Spinner />}
              {t('common.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
