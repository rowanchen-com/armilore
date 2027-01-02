import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ArrowsClockwise, LockKey, Plus } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { PasswordInput } from '@/components/common/password-input';
import { SearchField } from '@/components/common/search-field';
import { TablePagination } from '@/components/common/table-pagination';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPresence,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { useTablePage } from '@/hooks/use-table-page';
import { api, errorMessage } from '@/lib/api';
import { registryPath, type Registry, type RegistryList } from '@/lib/docker/registries';
import { formatTimestamp } from '@/lib/format';

interface Props {
  revision: number;
  pending: boolean;
  onLoadingChange: (loading: boolean) => void;
  onSavingChange: (saving: boolean) => void;
}

const statuses = {
  online: ['success', 'common.connected'],
  failed: ['destructive', 'common.failed'],
  unknown: ['secondary', 'containers.notChecked'],
} as const;

export function RegistriesTab({ revision, pending, onLoadingChange, onSavingChange }: Props) {
  const { t } = useI18n();
  const [items, setItems] = useState<Registry[]>();
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Registry | 'new'>();
  const load = useCallback(async (read: PollFetcher) => {
    const data = await read<RegistryList>(registryPath, null);
    setItems(data.registries);
  }, []);
  const { loading, loadError, refresh } = usePolling(load, { pollMs: 0, refreshKey: revision });
  useEffect(() => onLoadingChange(loading), [loading, onLoadingChange]);
  const filter = search.trim().toLowerCase();
  const matches = (items ?? []).filter((entry) =>
    [entry.name, entry.download_url].some((value) => value.toLowerCase().includes(filter)),
  );
  const { rows, pagination } = useTablePage(matches, filter, 'containers.registries');
  const disabled = pending || loading || !!loadError;

  async function change(action: () => Promise<unknown>) {
    onSavingChange(true);
    try {
      await action();
      toast.success(t('common.actionCompleted'));
    } finally {
      // A failed sync is persisted too. Always refresh its status and timestamp.
      onSavingChange(false);
      refresh();
    }
  }

  return (
    <div className="border-t">
      <div className="flex flex-wrap items-center gap-2 px-card py-3">
        <Button onClick={() => setEditing('new')} disabled={disabled}>
          <Plus weight="bold" />
          {t('dk.registryAdd')}
        </Button>
        <SearchField
          value={search}
          onChange={setSearch}
          label={t('dk.registrySearch')}
          className="sm:ml-auto"
        />
      </div>
      {loadError && (
        <p role="alert" className="px-card pb-3 text-sm text-destructive wrap-anywhere">
          {loadError}
        </p>
      )}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t('common.name')}</TableHead>
            <TableHead>{t('dk.server')}</TableHead>
            <TableHead>{t('common.protocol')}</TableHead>
            <TableHead>{t('common.status')}</TableHead>
            <TableHead>{t('common.created')}</TableHead>
            <TableHead className="text-right">{t('common.actions')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {!rows.length && !loadError && (
            <TableRow>
              <TableCell colSpan={6} className="h-32 text-center text-muted-foreground">
                {t(loading ? 'common.loading' : filter ? 'common.noResults' : 'common.empty')}
              </TableCell>
            </TableRow>
          )}
          {rows.map((entry) => {
            const [variant, label] = statuses[entry.status] ?? statuses.unknown;
            return (
              <TableRow key={entry.id}>
                <TableCell className="min-w-36 font-medium wrap-anywhere">{entry.name}</TableCell>
                <TableCell>
                  <div className="flex items-center gap-1.5">
                    <code>{entry.download_url}</code>
                    {entry.auth_enabled && (
                      <LockKey
                        className="size-4 text-muted-foreground"
                        aria-label={t('dk.registryAuth')}
                      />
                    )}
                  </div>
                </TableCell>
                <TableCell>{entry.protocol.toUpperCase()}</TableCell>
                <TableCell>
                  <Badge variant={variant} title={formatTimestamp(entry.last_checked_at)}>
                    {t(label)}
                  </Badge>
                </TableCell>
                <TableCell className="whitespace-nowrap tabular-nums">
                  {formatTimestamp(entry.created_at)}
                </TableCell>
                <TableCell>
                  <div className="flex justify-end gap-1">
                    <AsyncButton
                      size="sm"
                      variant="ghost"
                      disabled={disabled}
                      onClick={() =>
                        change(() => api.post(registryPath + '/' + entry.id + '/sync', {}, true))
                      }
                    >
                      <ArrowsClockwise />
                      {t('dk.registrySync')}
                    </AsyncButton>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={disabled}
                      onClick={() => setEditing(entry)}
                    >
                      {t('common.edit')}
                    </Button>
                    <AsyncButton
                      size="sm"
                      variant="ghost"
                      className="text-destructive"
                      disabled={disabled}
                      confirm={{
                        title: t('common.delete') + ' · ' + entry.name,
                        description: t('dk.registryRemove', { server: entry.download_url }),
                        destructive: true,
                      }}
                      onClick={() =>
                        change(() => api.delete(registryPath + '?id=' + entry.id, true))
                      }
                    >
                      {t('common.delete')}
                    </AsyncButton>
                  </div>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {pagination && <TablePagination {...pagination} />}
      <DialogPresence>
        {editing && (
          <RegistryEditor
            entry={editing === 'new' ? undefined : editing}
            onSavingChange={onSavingChange}
            close={() => setEditing(undefined)}
            onSaved={refresh}
          />
        )}
      </DialogPresence>
    </div>
  );
}

function isDockerHub(host: string) {
  return ['docker.io', 'index.docker.io', 'registry-1.docker.io'].includes(host);
}

function RegistryEditor({
  entry,
  onSavingChange,
  close,
  onSaved,
}: Pick<Props, 'onSavingChange'> & {
  entry?: Registry;
  close: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(entry?.name ?? '');
  const [host, setHost] = useState(entry?.download_url ?? '');
  const [protocol, setProtocol] = useState(entry?.protocol ?? 'https');
  const [auth, setAuth] = useState(entry?.auth_enabled ?? false);
  const [username, setUsername] = useState(entry?.username ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const server = host.trim().toLowerCase();
  const reusable =
    !!entry?.auth_enabled &&
    !!entry.username &&
    entry.download_url === server &&
    entry.protocol === protocol &&
    username.trim() === entry.username;
  const hub = isDockerHub(server);
  const ambiguous = server !== 'localhost' && !/[.:]/.test(server);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const password = auth ? String(new FormData(event.currentTarget).get('password') ?? '') : '';
    const data = {
      name: name.trim(),
      download_url: server,
      protocol,
      auth_enabled: auth,
      username: auth ? username.trim() : '',
      ...(password ? { password } : {}),
    };
    setSaving(true);
    onSavingChange(true);
    setError('');
    try {
      if (entry) await api.put(registryPath, { ...data, id: entry.id }, true);
      else await api.post(registryPath, data, true);
      toast.success(t('common.changesSaved'));
      onSaved();
      close();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSaving(false);
      onSavingChange(false);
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
        drawer
        className="max-w-xl"
        allowOutsideInteraction={!saving}
        showCloseButton={!saving}
      >
        <DialogHeader>
          <DialogTitle>
            {entry ? t('common.edit') + ' · ' + entry.name : t('dk.registryAdd')}
          </DialogTitle>
          <DialogDescription>{t('dk.registryHelp')}</DialogDescription>
        </DialogHeader>
        <form className="flex min-h-0 flex-1 flex-col" onSubmit={save}>
          <DialogBody>
            <fieldset disabled={saving} className="grid gap-4 text-sm">
              <Label className="grid gap-2">
                {t('common.name')}
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  maxLength={128}
                />
              </Label>
              <div className="grid gap-3 sm:grid-cols-[8rem_minmax(0,1fr)]">
                <Label className="grid gap-2">
                  {t('common.protocol')}
                  <NativeSelect
                    value={protocol}
                    onChange={(e) => setProtocol(e.target.value === 'http' ? 'http' : 'https')}
                  >
                    <NativeSelectOption value="https">HTTPS</NativeSelectOption>
                    <NativeSelectOption value="http" disabled={hub}>
                      HTTP
                    </NativeSelectOption>
                  </NativeSelect>
                </Label>
                <Label className="grid gap-2">
                  {t('dk.server')}
                  <Input
                    value={host}
                    onChange={(e) => {
                      setHost(e.target.value);
                      if (isDockerHub(e.target.value.trim().toLowerCase())) setProtocol('https');
                    }}
                    required
                    maxLength={261}
                    aria-describedby="registry-address-hint"
                    placeholder="registry.example.com:5000"
                    autoComplete="off"
                    spellCheck={false}
                  />
                </Label>
              </div>
              <p id="registry-address-hint" className="text-sm text-muted-foreground">
                {t('dk.registryAddressHint')}
              </p>
              <div className="flex items-center justify-between gap-3">
                <Label htmlFor="registry-auth">{t('dk.registryAuth')}</Label>
                <Switch id="registry-auth" checked={auth} onCheckedChange={setAuth} />
              </div>
              {auth && (
                <>
                  <Label className="grid gap-2">
                    {t('login.username')}
                    <Input
                      value={username}
                      required
                      autoComplete="username"
                      maxLength={256}
                      onChange={(e) => setUsername(e.target.value)}
                    />
                  </Label>
                  <div className="space-y-2">
                    <Label htmlFor="registry-password">{t('login.password')}</Label>
                    <PasswordInput
                      key={protocol + '/' + server}
                      id="registry-password"
                      name="password"
                      autoComplete="new-password"
                      maxLength={16384}
                      required={!reusable}
                      placeholder={reusable ? t('dk.registryKeep') : undefined}
                    />
                    <p className="text-sm text-muted-foreground">{t('dk.accountHelp')}</p>
                  </div>
                </>
              )}
              {protocol === 'http' && (
                <p role="alert" className="text-sm text-amber-700 dark:text-amber-400">
                  {t('dk.registryHttp')}
                </p>
              )}
              {error && (
                <p role="alert" className="text-destructive wrap-anywhere">
                  {error}
                </p>
              )}
            </fieldset>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={close}>
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              disabled={saving || !name.trim() || ambiguous || (auth && !username.trim())}
            >
              {saving && <Spinner />}
              {t('common.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
