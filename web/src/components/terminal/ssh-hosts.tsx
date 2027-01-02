import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CredentialUsername } from '@/components/common/password-input';
import { Textarea } from '@/components/ui/textarea';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import {
  Dialog,
  DialogContent,
  DialogBody,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { api, errorMessage } from '@/lib/api';
import { useI18n } from '@/hooks/use-i18n';
import { useConfirm } from '@/hooks/use-confirm';
import type { TerminalTarget } from './terminal-target-dialog';

const path = '/terminal/hosts';
const empty = {
  id: 0,
  revision: 0,
  host: '',
  port: 22,
  name: '',
  group: '',
  user: 'root',
  method: 'key',
  host_key: '',
};
type Host = typeof empty;

export function SshHosts({
  close,
  connect,
  full,
}: {
  close: () => void;
  connect: (v: TerminalTarget) => void;
  full: boolean;
}) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [rows, setRows] = useState<Host[]>([]);
  const [draft, setDraft] = useState<Host>();
  const [filter, setFilter] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      setRows(await api.get<Host[]>(path, true));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);
  function edit(value?: Host) {
    setDraft(value);
    setSecret('');
  }
  async function act(action: 'delete' | 'test' | 'save', item: Host) {
    if (
      busy ||
      (action === 'delete' &&
        !(await confirm({ title: t('common.delete'), description: item.name, destructive: true })))
    )
      return;
    setBusy(true);
    try {
      const { id, revision, ...rest } = item;
      await api.post(path, {
        id,
        revision,
        action,
        profile: action === 'save' ? { ...rest, secret } : undefined,
      });
      toast.success(t(action === 'test' ? 'common.connected' : 'common.actionCompleted'));
      if (action !== 'test') {
        edit();
        setFilter('');
        await load();
      }
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const fields = {
    name: t('common.name'),
    group: t('nodes.group'),
    host: t('nodes.host'),
    port: t('nodes.port'),
    user: t('set.username'),
    host_key: t('term.hostKey'),
  };
  return (
    <Dialog open onOpenChange={(v) => !v && !busy && close()}>
      <DialogContent drawer className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>SSH</DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-3">
          {draft ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void act('save', draft);
              }}
            >
              <fieldset disabled={busy} className="grid gap-4 text-sm sm:grid-cols-2">
                {(Object.keys(fields) as (keyof typeof fields)[]).map((key) => (
                  <label key={key} className={key === 'host_key' ? 'sm:col-span-2' : ''}>
                    {fields[key]}
                    <Input
                      required={key !== 'group'}
                      type={key === 'port' ? 'number' : 'text'}
                      min={1}
                      max={65535}
                      maxLength={key === 'host_key' ? 8192 : 253}
                      autoComplete="off"
                      value={draft[key]}
                      placeholder={key === 'host_key' ? 'ssh-ed25519 AAAA…' : undefined}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          [key]: key === 'port' ? Number(e.target.value) : e.target.value,
                        })
                      }
                    />
                  </label>
                ))}
                <label>
                  SSH
                  <NativeSelect
                    value={draft.method}
                    onChange={(e) => edit({ ...draft, method: e.target.value })}
                  >
                    <NativeSelectOption value="key">{t('web.keyPem')}</NativeSelectOption>
                    <NativeSelectOption value="password">{t('dbops.password')}</NativeSelectOption>
                  </NativeSelect>
                </label>
                {draft.method === 'password' && <CredentialUsername value={draft.user} />}
                <label className="sm:col-span-2">
                  {draft.method === 'password' ? (
                    <>
                      {t('dbops.password')} · sshpass
                      <Input
                        type="password"
                        autoComplete="new-password"
                        value={secret}
                        onChange={(e) => setSecret(e.target.value)}
                        required
                      />
                    </>
                  ) : (
                    <>
                      {t('bk.sftpKeyPem')}
                      <Textarea
                        className="font-mono"
                        autoComplete="off"
                        spellCheck={false}
                        required
                        value={secret}
                        onChange={(e) => setSecret(e.target.value)}
                      />
                    </>
                  )}
                </label>
                <div className="flex justify-end gap-2 sm:col-span-2">
                  <Button type="button" variant="outline" onClick={() => edit()}>
                    {t('common.cancel')}
                  </Button>
                  <Button>{t('common.save')}</Button>
                </div>
              </fieldset>
            </form>
          ) : (
            <>
              <div className="flex gap-2">
                <NativeSelect
                  aria-label={t('nodes.group')}
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                >
                  <NativeSelectOption value="">{t('common.all')}</NativeSelectOption>
                  {[...new Set(rows.map((i) => i.group).filter(Boolean))].sort().map((g) => (
                    <NativeSelectOption key={g} value={g}>
                      {g}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                <Button disabled={busy} onClick={() => edit(empty)}>
                  {t('common.create')}
                </Button>
              </div>
              {rows
                .filter((i) => !filter || filter === i.group)
                .map((item) => (
                  <div key={item.id} className="space-y-2 rounded-lg border p-3 text-sm">
                    <strong className="break-all">
                      {[item.group, item.name].filter(Boolean).join(' · ')}
                    </strong>
                    <p className="break-all font-mono text-muted-foreground">
                      {item.user}@{item.host} · {item.port}
                    </p>
                    <fieldset disabled={busy} className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        disabled={full}
                        onClick={() => {
                          connect({ label: item.name, ssh: item.id, revision: item.revision });
                          close();
                        }}
                      >
                        {t('term.newTab')}
                      </Button>
                      <Button variant="outline" size="sm" onClick={() => void act('test', item)}>
                        {t('bk.testTarget')}
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => edit(item)}>
                        {t('common.edit')}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-destructive"
                        onClick={() => void act('delete', item)}
                      >
                        {t('common.delete')}
                      </Button>
                    </fieldset>
                  </div>
                ))}
            </>
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
