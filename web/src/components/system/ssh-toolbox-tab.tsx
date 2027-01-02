import { useCallback, useEffect, useState } from 'react';
import { Key, LockKey, Plus, Trash } from '@phosphor-icons/react';
import { SshAccess } from './ssh-access';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/hooks/use-i18n';
import { api, apiRequest, errorMessage } from '@/lib/api';
import { getCachedResponse, setCachedResponse } from '@/lib/query-cache';

interface SshView {
  listen_address: string;
  use_dns: boolean;
  port: number;
  permit_root_login: string;
  password_auth: boolean;
  pubkey_auth: boolean;
  max_auth_tries: number;
  authorized_keys: string[];
}

export function SshToolboxTab() {
  const { t } = useI18n();
  const warm = getCachedResponse<SshView>('/toolbox/ssh');
  const [listen, setListen] = useState(warm?.listen_address ?? '');
  const [dns, setDns] = useState(warm?.use_dns ?? false);
  const [port, setPort] = useState(() => (warm ? String(warm.port) : ''));
  const [rootLogin, setRootLogin] = useState(() => warm?.permit_root_login ?? '');
  const [passAuth, setPassAuth] = useState(() => warm?.password_auth ?? true);
  const [pubAuth, setPubAuth] = useState(() => warm?.pubkey_auth ?? true);
  const [maxTries, setMaxTries] = useState(() => (warm ? String(warm.max_auth_tries) : ''));
  const [keys, setKeys] = useState<string[]>(() => warm?.authorized_keys ?? []);
  const [newKey, setNewKey] = useState('');
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(() => warm === undefined);

  const editable = !loading && !loadError;
  const validPort = Number.isInteger(+port) && +port > 0 && +port <= 65535;
  const validTries = Number.isInteger(+maxTries) && +maxTries > 0 && +maxTries <= 20;
  const canSave = editable && validPort && validTries && !!rootLogin && (passAuth || pubAuth);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await api.get<SshView>('/toolbox/ssh', silent);
      setCachedResponse('/toolbox/ssh', res);
      setPort(String(res.port));
      setListen(res.listen_address ?? '');
      setDns(res.use_dns);
      setRootLogin(res.permit_root_login);
      setPassAuth(res.password_auth);
      setPubAuth(res.pubkey_auth);
      setMaxTries(String(res.max_auth_tries));
      setKeys(res.authorized_keys);
      setLoadError('');
    } catch (e) {
      const message = errorMessage(e);
      setLoadError(message);
      if (!silent) toast.error(message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const hasWarm = getCachedResponse<SshView>('/toolbox/ssh') !== undefined;
    queueMicrotask(() => {
      void load(hasWarm);
    });
  }, [load]);

  async function saveSsh() {
    try {
      await api.put('/toolbox/ssh', {
        port: Number(port),
        use_dns: dns,
        listen_address: listen.trim(),
        permit_root_login: rootLogin,
        password_auth: passAuth,
        pubkey_auth: pubAuth,
        max_auth_tries: Number(maxTries),
      });
      toast.success(t('sysx.sshSaved'));
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  async function addKey() {
    if (!newKey.trim()) return;
    try {
      await api.post('/toolbox/ssh/keys', { key: newKey.trim() });
      toast.success(t('common.changesSaved'));
      setNewKey('');
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <div className="space-y-grid">
      <SshAccess onPublic={setNewKey} onSaved={() => void load()} />
      {loadError && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 break-words">{loadError}</span>
            <Button size="sm" variant="outline" onClick={() => void load()}>
              {t('common.refresh')}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm">
            <LockKey className="size-4 text-primary" />
            {t('sysx.sshConfig')}
          </CardTitle>
          <AsyncButton
            size="sm"
            disabled={!canSave}
            confirm={{ title: t('common.save'), description: t('sysx.sshRisk') }}
            onClick={saveSsh}
          >
            {t('common.save')}
          </AsyncButton>
        </CardHeader>
        <CardContent className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div className="space-y-1.5">
            <Label>ListenAddress</Label>
            <Input
              disabled={!editable}
              placeholder="0.0.0.0,::"
              value={listen}
              onChange={(e) => setListen(e.target.value)}
            />
          </div>
          <label className="flex items-center gap-3">
            UseDNS
            <Switch disabled={!editable} checked={dns} onCheckedChange={setDns} />
          </label>
          <div className="space-y-1.5">
            <Label>{t('sysx.sshPort')}</Label>
            <Input
              className="font-mono tabular-nums"
              type="number"
              min={1}
              max={65535}
              aria-invalid={editable && !validPort}
              value={port}
              disabled={!editable}
              onChange={(e) => setPort(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label>{t('sysx.permitRoot')}</Label>
            <NativeSelect
              value={rootLogin}
              disabled={!editable}
              onChange={(e) => setRootLogin(e.target.value)}
            >
              {!rootLogin && <NativeSelectOption value="">—</NativeSelectOption>}
              <NativeSelectOption value="yes">yes</NativeSelectOption>
              <NativeSelectOption value="forced-commands-only">
                forced-commands-only
              </NativeSelectOption>
              <NativeSelectOption value="prohibit-password">prohibit-password</NativeSelectOption>
              <NativeSelectOption value="no">no</NativeSelectOption>
            </NativeSelect>
          </div>
          <div className="space-y-1.5">
            <Label>{t('sysx.maxAuthTries')}</Label>
            <Input
              className="font-mono tabular-nums"
              type="number"
              min={1}
              max={20}
              aria-invalid={editable && !validTries}
              value={maxTries}
              disabled={!editable}
              onChange={(e) => setMaxTries(e.target.value)}
            />
          </div>
          <label className="flex h-control cursor-pointer items-center justify-between rounded-md border border-border/80 bg-muted/25 px-3.5 text-sm font-medium select-none">
            {t('sysx.passwordAuth')}
            <Switch checked={passAuth} disabled={!editable} onCheckedChange={setPassAuth} />
          </label>
          <label className="flex h-control cursor-pointer items-center justify-between rounded-md border border-border/80 bg-muted/25 px-3.5 text-sm font-medium select-none">
            {t('sysx.pubkeyAuth')}
            <Switch checked={pubAuth} disabled={!editable} onCheckedChange={setPubAuth} />
          </label>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm">
            <Key className="size-4 text-primary" />
            {t('sysx.sshKeys')} ({keys.length})
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <Textarea
              rows={2}
              className="flex-1 font-mono text-xs"
              placeholder={t('sysx.sshKeyPlaceholder')}
              value={newKey}
              disabled={!editable}
              onChange={(e) => setNewKey(e.target.value)}
            />
            <AsyncButton disabled={!editable || !newKey.trim()} onClick={addKey}>
              <Plus weight="bold" className="size-4" />
              {t('sysx.addSshKey')}
            </AsyncButton>
          </div>
          {loading ? (
            <p className="py-4 text-center text-xs text-muted-foreground">{t('common.loading')}</p>
          ) : keys.length === 0 ? (
            <p className="py-4 text-center text-xs text-muted-foreground">{t('common.empty')}</p>
          ) : (
            <div className="space-y-1.5">
              {keys.map((k, idx) => (
                <div
                  key={idx}
                  className="flex items-center justify-between gap-2 rounded-md border bg-muted/30 px-3 py-2 font-mono text-xs"
                >
                  <span className="min-w-0 flex-1 truncate" title={k}>
                    {k}
                  </span>
                  <AsyncButton
                    size="icon-sm"
                    variant="ghost"
                    disabled={!editable}
                    aria-label={t('common.delete')}
                    confirm={{ title: t('common.delete'), description: k, destructive: true }}
                    onClick={async () => {
                      try {
                        await apiRequest(`/toolbox/ssh/keys/${idx}`, {
                          method: 'DELETE',
                          body: JSON.stringify({ key: k }),
                        });
                        toast.success(t('common.selectionDeleted'));
                        await load();
                      } catch (e) {
                        toast.error(errorMessage(e));
                      }
                    }}
                  >
                    <Trash className="text-destructive" />
                  </AsyncButton>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
