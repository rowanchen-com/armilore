import { useCallback, useEffect, useState } from 'react';
import { Key, LockKey, Plus, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/hooks/use-i18n';
import { api, apiRequest, errorMessage } from '@/lib/api';

interface SshView {
  editable: boolean;
  port: number;
  permit_root_login: string;
  password_auth: boolean;
  pubkey_auth: boolean;
  max_auth_tries: number;
  authorized_keys: string[];
}

export function SshToolboxTab() {
  const { t } = useI18n();
  const [editable, setEditable] = useState(false);
  const [port, setPort] = useState('22');
  const [rootLogin, setRootLogin] = useState('yes');
  const [passAuth, setPassAuth] = useState(true);
  const [pubAuth, setPubAuth] = useState(true);
  const [maxTries, setMaxTries] = useState('6');
  const [keys, setKeys] = useState<string[]>([]);
  const [newKey, setNewKey] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await api.get<SshView>('/toolbox/ssh');
      setEditable(res.editable);
      setPort(String(res.port || 22));
      setRootLogin(res.permit_root_login || 'yes');
      setPassAuth(res.password_auth);
      setPubAuth(res.pubkey_auth);
      setMaxTries(String(res.max_auth_tries || 6));
      setKeys(res.authorized_keys || []);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  async function saveSsh() {
    try {
      await api.put('/toolbox/ssh', {
        port: Number(port) || 22,
        permit_root_login: rootLogin,
        password_auth: passAuth,
        pubkey_auth: pubAuth,
        max_auth_tries: Number(maxTries) || 6,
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
      toast.success(t('common.create'));
      setNewKey('');
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <div className="space-y-grid">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm">
            <LockKey className="size-4 text-primary" />
            {t('sysx.sshConfig')}
          </CardTitle>
          <AsyncButton size="sm" disabled={!editable} onClick={saveSsh}>
            {t('common.save')}
          </AsyncButton>
        </CardHeader>
        <CardContent className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div className="space-y-1.5">
            <Label className="text-xs">{t('sysx.sshPort')}</Label>
            <Input
              className="font-mono"
              type="number"
              value={port}
              onChange={(e) => setPort(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">{t('sysx.permitRoot')}</Label>
            <NativeSelect value={rootLogin} onChange={(e) => setRootLogin(e.target.value)}>
              <NativeSelectOption value="yes">yes</NativeSelectOption>
              <NativeSelectOption value="prohibit-password">prohibit-password</NativeSelectOption>
              <NativeSelectOption value="no">no</NativeSelectOption>
            </NativeSelect>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">{t('sysx.maxAuthTries')}</Label>
            <Input
              className="font-mono"
              type="number"
              value={maxTries}
              onChange={(e) => setMaxTries(e.target.value)}
            />
          </div>
          <label className="flex items-center justify-between rounded-md border px-3 py-2 text-xs">
            {t('sysx.passwordAuth')}
            <Switch checked={passAuth} onCheckedChange={setPassAuth} />
          </label>
          <label className="flex items-center justify-between rounded-md border px-3 py-2 text-xs">
            {t('sysx.pubkeyAuth')}
            <Switch checked={pubAuth} onCheckedChange={setPubAuth} />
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
          <div className="flex flex-col gap-2 sm:flex-row">
            <Textarea
              rows={2}
              className="flex-1 font-mono text-xs"
              placeholder={t('sysx.sshKeyPlaceholder')}
              value={newKey}
              onChange={(e) => setNewKey(e.target.value)}
            />
            <AsyncButton size="sm" disabled={!editable || !newKey.trim()} onClick={addKey}>
              <Plus weight="bold" className="size-3.5" />
              {t('sysx.addSshKey')}
            </AsyncButton>
          </div>
          {keys.length === 0 ? (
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
                        toast.success(t('common.delete'));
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
