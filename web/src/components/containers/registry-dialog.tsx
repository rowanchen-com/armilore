import { useEffect, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { PasswordInput } from '@/components/common/password-input';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogHeader,
  DialogDescription,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/hooks/use-i18n';
import { useConfirm } from '@/hooks/use-confirm';
import { api, errorMessage } from '@/lib/api';

const endpoint = '/containers/registries';
export function RegistryDialog({
  close,
  pull,
}: {
  close: () => void;
  pull: (prefix: string) => void;
}) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [servers, setServers] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  const [failure, setFailure] = useState('');
  useEffect(() => {
    let active = true;
    api
      .get<{ servers: string[] }>(endpoint)
      .then((res) => {
        if (active) setServers(res.servers);
      })
      .catch((e) => {
        if (active) setFailure(errorMessage(e));
      });
    return () => {
      active = false;
    };
  }, [revision]);
  async function change(server: string, form?: HTMLFormElement) {
    if (
      !form &&
      !(await confirm({ title: t('nav.logout'), description: server, destructive: true }))
    )
      return;
    setBusy(true);
    setFailure('');
    try {
      const fields = form ? new FormData(form) : undefined;
      await api.post(endpoint, {
        server,
        logout: !form,
        username: fields?.get('username'),
        password: fields?.get('password'),
      });
      form?.reset();
      refresh((n) => n + 1);
      toast.success(t('common.success'));
    } catch (e) {
      setFailure(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    void change(String(new FormData(form).get('server')).trim(), form);
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('dk.registry')}</DialogTitle>
          <DialogDescription>{t('dk.accountHelp')}</DialogDescription>
        </DialogHeader>
        <div className="mb-4 divide-y text-sm">
          {servers?.map((server) => (
            <div key={server} className="flex flex-wrap items-center gap-2 py-2">
              <span className="mr-auto break-all font-medium">{server}</span>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => pull(server + '/')}
              >
                {t('containers.pull')}
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void change(server)}>
                {t('nav.logout')}
              </Button>
            </div>
          ))}
        </div>
        <form className="grid gap-4 text-sm sm:grid-cols-2" onSubmit={submit}>
          <label className="grid gap-1.5 font-medium sm:col-span-2">
            {t('dk.server')}
            <Input autoFocus name="server" required placeholder="docker.io" maxLength={261} />
          </label>
          <label className="grid gap-1.5 font-medium">
            {t('login.username')}
            <Input required name="username" autoComplete="off" maxLength={256} />
          </label>
          <label className="grid gap-1.5 font-medium">
            {t('login.password')}
            <PasswordInput
              required
              name="password"
              autoComplete="new-password"
              maxLength={16384}
            />
          </label>
          {failure && (
            <p role="alert" className="break-words text-destructive sm:col-span-2">
              {failure}
            </p>
          )}
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button type="button" variant="outline" disabled={busy} onClick={close}>
              {t('common.close')}
            </Button>
            <Button type="submit" disabled={busy}>
              {t('login.submit')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
