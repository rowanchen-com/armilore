import { usePanelCacheState } from '@/hooks/use-panel-cache-state';
import { useCallback, useState } from 'react';
import { Lock, LockOpen, Plus, Trash, UserCircle, UsersThree } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { RefreshButton } from '@/components/common/refresh-button';
import { SearchField } from '@/components/common/search-field';
import { TablePagination } from '@/components/common/table-pagination';
import { NativeInput } from '@/components/ui/native-input';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import {
  DialogPresence,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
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
import { usePageSize } from '@/hooks/use-table-page';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { api } from '@/lib/api';

const passwordLabels = {
  locked: 'sysx.locked',
  unlocked: 'sysx.unlocked',
  unset: 'sysx.noPassword',
  unknown: 'sysx.accountUnknown',
} as const;

interface LocalUser {
  name: string;
  uid: number;
  gid: number;
  home: string;
  shell: string;
  system: boolean;
  password: keyof typeof passwordLabels;
}

interface LocalGroup {
  name: string;
  gid: number;
  system: boolean;
  members: string[];
}

interface AccountsInventory {
  users: LocalUser[];
  groups: LocalGroup[];
}

const endpoint = '/toolbox/accounts';

export function AccountsTab() {
  const { t } = useI18n();
  const [data, setData] = useState<AccountsInventory>({ users: [], groups: [] });
  const [view, setView] = useState<keyof AccountsInventory>('users');
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = usePanelCacheState('search', 'system.accounts', '');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = usePageSize(`system.${view}`);
  const { loading, loadError, refresh } = usePolling(
    useCallback(async (read: PollFetcher) => {
      setData(await read<AccountsInventory>(endpoint));
    }, []),
    { pollMs: 0, delayMs: 0 },
  );
  const users = view === 'users';
  const filter = query.trim().toLowerCase();
  const rows = data[view].filter(
    (row) =>
      !filter ||
      [row.name, row.gid, ...('uid' in row ? [row.uid, row.home, row.shell] : row.members)].some(
        (value) => String(value).toLowerCase().includes(filter),
      ),
  );
  const current = Math.min(page, Math.max(1, Math.ceil(rows.length / pageSize)));
  const visible = rows.slice((current - 1) * pageSize, current * pageSize);
  const title = t(users ? 'sysx.addUser' : 'sysx.addGroup');

  async function control(user: LocalUser, action: 'lock' | 'unlock' | 'delete') {
    await api.post(`${endpoint}/users/${encodeURIComponent(user.name)}/${action}`, {
      uid: user.uid,
    });
    refresh();
  }

  async function deleteGroup(group: LocalGroup) {
    await api.delete(`${endpoint}/groups/${encodeURIComponent(group.name)}?gid=${group.gid}`);
    refresh();
  }

  return (
    <Card>
      <CardHeader className="flex-wrap gap-3">
        <Tabs
          value={view}
          onValueChange={(next) => {
            setView(next as keyof AccountsInventory);
            setPage(1);
            setQuery('');
          }}
        >
          <TabsList>
            <TabsTrigger value="users">
              <UserCircle />
              {t('sysx.usersTitle')}
            </TabsTrigger>
            <TabsTrigger value="groups">
              <UsersThree />
              {t('sysx.groupsTitle')}
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 sm:justify-end">
          <SearchField
            label={t('sysx.accountSearch')}
            className="min-w-36 flex-1 sm:max-w-xs"
            value={query}
            onChange={(value) => {
              setQuery(value);
              setPage(1);
            }}
          />
          <RefreshButton size="default" loading={loading} onClick={refresh} />
          <Button onClick={() => setCreating(true)} disabled={loading || !!loadError}>
            <Plus />
            {title}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="p-0">
        {loadError && (
          <Alert variant="destructive">
            <AlertDescription>{loadError}</AlertDescription>
          </Alert>
        )}
        <Table aria-busy={loading}>
          <TableHeader>
            <TableRow>
              <TableHead>{t('sysx.accountName')}</TableHead>
              <TableHead>{users ? 'UID / GID' : 'GID'}</TableHead>
              {users ? (
                <>
                  <TableHead>{t('sysx.accountHome')}</TableHead>
                  <TableHead>{t('sysx.accountShell')}</TableHead>
                  <TableHead>{t('sysx.passwordState')}</TableHead>
                </>
              ) : (
                <TableHead>{t('sysx.groupMembers')}</TableHead>
              )}
              <TableHead className="text-right">{t('common.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.map((row) => {
              const user = 'uid' in row;
              const locked = user && row.password === 'locked';
              const switchText = t(locked ? 'sysx.unlockUser' : 'sysx.lockUser');
              const deleteText = t(user ? 'sysx.deleteUser' : 'sysx.deleteGroup');
              return (
                <TableRow key={row.name}>
                  <TableCell className="font-mono text-xs font-medium">{row.name}</TableCell>
                  <TableCell className="font-mono text-xs tabular-nums">
                    {user && `${row.uid} / `}
                    {row.gid}
                  </TableCell>
                  {user ? (
                    <>
                      <TableCell className="max-w-xs truncate font-mono text-xs" title={row.home}>
                        {row.home || '—'}
                      </TableCell>
                      <TableCell className="max-w-xs truncate font-mono text-xs" title={row.shell}>
                        {row.shell || '—'}
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={
                            row.password === 'unlocked' ? 'success' : locked ? 'warning' : 'outline'
                          }
                        >
                          {t(passwordLabels[row.password])}
                        </Badge>
                      </TableCell>
                    </>
                  ) : (
                    <TableCell className="max-w-lg text-xs break-words whitespace-normal">
                      {row.members.join(', ') || '—'}
                    </TableCell>
                  )}
                  <TableCell className="text-right">
                    {!row.system && user && (locked || row.password === 'unlocked') && (
                      <AsyncButton
                        size="icon-sm"
                        variant="ghost"
                        disabled={loading || !!loadError}
                        title={switchText}
                        aria-label={`${switchText} · ${row.name}`}
                        confirm={{
                          title: `${switchText} · ${row.name}`,
                          description: t('sysx.passwordHelp'),
                        }}
                        onClick={() => control(row, locked ? 'unlock' : 'lock')}
                      >
                        {locked ? <LockOpen /> : <Lock />}
                      </AsyncButton>
                    )}
                    {!row.system && (user || !row.members.length) && (
                      <AsyncButton
                        size="icon-sm"
                        variant="ghost"
                        disabled={loading || !!loadError}
                        title={deleteText}
                        aria-label={`${deleteText} · ${row.name}`}
                        confirm={{
                          title: `${deleteText} · ${row.name}`,
                          description: t(user ? 'sysx.deleteUserDesc' : 'sysx.deleteGroupDesc'),
                          destructive: true,
                        }}
                        onClick={() => (user ? control(row, 'delete') : deleteGroup(row))}
                      >
                        <Trash className="text-destructive" />
                      </AsyncButton>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
            {!rows.length && !loadError && (
              <TableRow>
                <TableCell
                  colSpan={users ? 6 : 4}
                  className="py-10 text-center text-muted-foreground"
                >
                  {t(loading ? 'common.loading' : 'common.empty')}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
        <TablePagination
          total={rows.length}
          page={current}
          pageSize={pageSize}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
        />
      </CardContent>
      <DialogPresence>
        {creating && (
          <CreateAccount
            users={users}
            onClose={() => setCreating(false)}
            onCreated={() => {
              setQuery('');
              setPage(1);
              refresh();
            }}
          />
        )}
      </DialogPresence>
    </Card>
  );
}

function CreateAccount({
  users,
  onClose,
  onCreated,
}: {
  users: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [shell, setShell] = useState('/bin/bash');
  const [home, setHome] = useState('');
  const [groups, setGroups] = useState('');
  const [system, setSystem] = useState(false);
  const valid = /^[a-z_][a-z0-9_-]{0,31}$/.test(name.trim());

  async function create() {
    if (users) {
      await api.post(endpoint, {
        name: name.trim(),
        shell: shell.trim(),
        home: home.trim() || undefined,
        groups: groups.split(/[\s,]+/).filter(Boolean),
        system,
      });
    } else {
      await api.post(`${endpoint}/groups`, { name: name.trim() });
    }
    toast.success(t(users ? 'sysx.accountCreated' : 'sysx.groupCreated'));
    onCreated();
    onClose();
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t(users ? 'sysx.addUser' : 'sysx.addGroup')}</DialogTitle>
          <DialogDescription>
            {t(users ? 'sysx.accountCreateHelp' : 'sysx.accountNameHelp')}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="local-account-name">{t('sysx.accountName')}</Label>
            <Input
              id="local-account-name"
              autoComplete="off"
              maxLength={32}
              value={name}
              aria-invalid={!!name && !valid}
              onChange={(event) => setName(event.target.value)}
              placeholder={users ? 'deploy' : 'developers'}
            />
            {users && !!name && !valid && (
              <p className="text-xs text-destructive">{t('sysx.accountNameHelp')}</p>
            )}
          </div>
          {users && (
            <>
              <div className="space-y-1">
                <Label htmlFor="local-account-shell">{t('sysx.accountShell')}</Label>
                <Input
                  id="local-account-shell"
                  value={shell}
                  onChange={(event) => setShell(event.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="local-account-home">{t('sysx.accountHome')}</Label>
                <Input
                  id="local-account-home"
                  value={home}
                  onChange={(event) => setHome(event.target.value)}
                  placeholder={system ? '' : `/home/${name.trim() || 'deploy'}`}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="local-account-groups">{t('sysx.suppGroups')}</Label>
                <Input
                  id="local-account-groups"
                  value={groups}
                  onChange={(event) => setGroups(event.target.value)}
                  placeholder="developers, www-data"
                />
              </div>
              <label className="flex items-center gap-2 text-sm">
                <NativeInput
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={system}
                  onChange={(event) => {
                    const next = event.target.checked;
                    setSystem(next);
                    if (shell === (next ? '/bin/bash' : '/usr/sbin/nologin'))
                      setShell(next ? '/usr/sbin/nologin' : '/bin/bash');
                  }}
                />
                {t('sysx.systemUser')}
              </label>
            </>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <AsyncButton disabled={!valid || (users && !shell.trim())} onClick={create}>
            {t('common.create')}
          </AsyncButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
