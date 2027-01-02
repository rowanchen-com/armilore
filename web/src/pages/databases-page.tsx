import { usePanelCacheState, usePanelTab } from '@/hooks/use-panel-cache-state';
import { DialogPresence } from '@/components/ui/dialog';
import { getCachedResponse } from '@/lib/query-cache';
import { DatabaseTools } from '@/components/databases/database-tools';
import { MongoDialog } from '@/components/databases/mongo-databases';
import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import {
  Database,
  DotsThree,
  PencilSimple,
  PlugsConnected,
  Plus,
  Trash as Trash2,
} from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { RemoteDbOpsDialog } from '@/components/databases/remote-ops-dialog';
import { LocalDatabases } from '@/components/databases/local-databases';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ProfileDialog } from '@/components/databases/profile-dialog';
import { useConfirm } from '@/hooks/use-confirm';
import {
  connectionOf,
  dbAddress,
  engines,
  probeConnection,
  type DbProfile,
  type DbTestResult,
} from '@/lib/databases/profiles';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { apiRequest } from '@/lib/api';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';

import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useTablePage } from '@/hooks/use-table-page';
import { TablePagination } from '@/components/common/table-pagination';
import { SearchField } from '@/components/common/search-field';
import { RefreshButton } from '@/components/common/refresh-button';

export function DatabasesPage() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab');
  const section = usePanelTab(
    'databases',
    requested === 'local' || requested === 'remote'
      ? requested
      : params.has('profile')
        ? 'remote'
        : params.has('instance')
          ? 'local'
          : params.get('section'),
    ['local', 'remote'],
    'local',
  );
  const remote = section === 'remote';
  const engine = usePanelTab(
    'databases.engine',
    params.get('engine'),
    ['mysql', 'postgres', 'mongodb', 'redis'] as const,
    'mysql',
  );

  return (
    <div className="space-y-grid">
      <Tabs value={engine} onValueChange={(e) => setParams({ engine: e, section })}>
        <TabsList aria-label={t('runtime.engine')}>
          {(['mysql', 'postgres', 'mongodb', 'redis'] as const).map((key) => (
            <TabsTrigger key={key} value={key}>
              {engines[key].name}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <Tabs
        className="gap-grid"
        value={remote ? 'remote' : 'local'}
        onValueChange={(section) => {
          const next = new URLSearchParams(params);
          for (const key of ['section', 'profile', 'profile_at', 'tab', 'db']) next.delete(key);
          next.set('section', section);
          next.set('engine', engine);
          next.delete('instance');
          next.delete('database');
          next.delete('installed_at');
          next.delete('package');
          setParams(next);
        }}
      >
        <TabsList aria-label={t('nav.databases')}>
          <TabsTrigger value="local">{t('sql.local')}</TabsTrigger>
          <TabsTrigger value="remote">{t('runtime.dbProfiles')}</TabsTrigger>
        </TabsList>
        <TabsContent value="local" className="min-w-0">
          <LocalDatabases engine={engine} />
        </TabsContent>
        <TabsContent value="remote" className="min-w-0">
          <RemoteConnections engine={engine} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function RemoteConnections({ engine }: { engine: DbProfile['engine'] }) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [profiles, setProfiles] = useState<DbProfile[]>(
    () => getCachedResponse<DbProfile[]>('/database-profiles') ?? [],
  );
  const [modal, setModal] = useState<{ editing?: DbProfile }>();
  const [params, setParams] = useSearchParams();
  const requestedProfile = params.get('profile');
  const opsProfile = profiles.find(
    (item) =>
      item.name === requestedProfile &&
      (!params.has('profile_at') || params.get('profile_at') === String(item.created_at)),
  );
  useEffect(() => {
    if (opsProfile && opsProfile.engine !== engine) {
      const next = new URLSearchParams(params);
      next.set('engine', opsProfile.engine);
      setParams(next, { replace: true });
    }
  }, [opsProfile, engine, params, setParams]);
  const [probes, setProbes] = useState<Map<DbProfile, DbTestResult>>(new Map());
  const readProfiles = useCallback(async (read: PollFetcher) => {
    const data = await read<DbProfile[]>('/database-profiles');
    setProfiles(data);
    setProbes(new Map());
  }, []);
  const {
    refresh,
    loading,
    loadError: failure,
  } = usePolling(readProfiles, {
    trackProgress: true,
    pollMs: 0,
    delayMs: 0,
  });

  const [query, setQuery] = usePanelCacheState('search', 'databases.remote', '');
  const term = query.trim().toLowerCase();
  const available = profiles.filter((item) => item.engine === engine);
  const filtered = term
    ? available.filter((profile) =>
        [profile.name, profile.username, dbAddress(profile), engines[profile.engine].name].some(
          (value) => value.toLowerCase().includes(term),
        ),
      )
    : available;
  const page = useTablePage(filtered, engine, 'databases.profiles');
  function search(value: string) {
    page.first();
    setQuery(value);
  }

  function selectProfile(profile: DbProfile | null) {
    const next = new URLSearchParams(params);
    for (const key of ['profile', 'profile_at', 'tab', 'db']) next.delete(key);
    next.set('section', 'remote');
    if (profile) {
      next.set('profile', profile.name);
      next.set('profile_at', String(profile.created_at));
    }
    setParams(next, { replace: true });
  }

  async function testConnection(p: DbProfile) {
    setProbes((prev) => {
      const next = new Map(prev);
      next.delete(p);
      return next;
    });
    const result = await probeConnection(p, { profile: p.name });
    setProbes((prev) => new Map(prev).set(p, result));
    if (result.reachable) toast.success(t('sql.testSuccess', { ms: result.latency_ms }));
    else toast.error(t('sql.testFailed', { error: result.error || t('dbops.unavailable') }));
  }

  async function deleteProfile(profile: DbProfile) {
    await apiRequest('/database-profiles/' + encodeURIComponent(profile.name), {
      method: 'DELETE',
      body: JSON.stringify(connectionOf(profile)),
    });
    refresh();
  }

  return (
    <div className="space-y-grid">
      {requestedProfile !== null && !loading && !failure && !opsProfile && (
        <Alert variant="warning">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span className="wrap-anywhere">
              {requestedProfile} · {t('bk.bindingChanged')}
            </span>
            <Button size="sm" variant="outline" onClick={() => selectProfile(null)}>
              {t('common.close')}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <Card>
        <CardHeader>
          <SearchField label={t('sql.searchConnections')} value={query} onChange={search} />
          <div className="ml-auto flex items-center gap-2">
            <RefreshButton compact loading={loading} onClick={refresh} />
            <Button onClick={() => setModal({})}>
              <Plus weight="bold" />
              {t('runtime.addConnection')}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('common.name')}</TableHead>
                <TableHead>{t('runtime.engine')}</TableHead>
                <TableHead>{t('runtime.address')}</TableHead>
                <TableHead>{t('runtime.username')}</TableHead>
                <TableHead>{t('common.status')}</TableHead>
                <TableHead className="text-right">{t('common.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(loading && !profiles.length) || failure || !filtered.length ? (
                <TableRow>
                  <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                    {loading && !profiles.length ? (
                      t('common.loading')
                    ) : failure ? (
                      <div
                        className="flex flex-wrap items-center justify-center gap-2 text-destructive"
                        role="alert"
                      >
                        {failure}
                        <Button size="sm" variant="outline" onClick={refresh}>
                          {t('common.refresh')}
                        </Button>
                      </div>
                    ) : term ? (
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        {t('common.noResults')}
                        <Button variant="link" size="sm" onClick={() => search('')}>
                          {t('common.clearFilters')}
                        </Button>
                      </div>
                    ) : (
                      t('common.empty')
                    )}
                  </TableCell>
                </TableRow>
              ) : (
                page.rows.map((p) => {
                  const probe = probes.get(p);
                  return (
                    <TableRow key={p.name}>
                      <TableCell className="font-medium">{p.name}</TableCell>
                      <TableCell>
                        <Badge variant="outline" className="font-mono">
                          {engines[p.engine].name}
                        </Badge>
                      </TableCell>
                      <TableCell className="tabular-nums">{dbAddress(p)}</TableCell>
                      <TableCell className="tabular-nums">{p.username || '—'}</TableCell>
                      <TableCell>
                        {probe ? (
                          <Badge
                            title={probe.error ?? undefined}
                            variant={probe.reachable ? 'success' : 'destructive'}
                          >
                            {probe.reachable
                              ? `${t('sql.reachable')} · ${probe.latency_ms} ms`
                              : t('sql.unreachable')}
                          </Badge>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <DatabaseTools target={p} />
                          <Button variant="outline" size="sm" onClick={() => selectProfile(p)}>
                            <Database className="size-3.5" />
                            {t(p.engine === 'redis' ? 'kv.keys' : 'dbops.manage')}
                          </Button>
                          <AsyncButton
                            variant="outline"
                            size="sm"
                            onClick={() => testConnection(p)}
                          >
                            <PlugsConnected className="size-3.5" />
                            {t('sql.testConnection')}
                          </AsyncButton>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                aria-label={t('common.actions')}
                                title={t('common.actions')}
                              >
                                <DotsThree weight="bold" className="size-4" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="min-w-36">
                              <DropdownMenuItem onSelect={() => setModal({ editing: p })}>
                                <PencilSimple className="size-4" />
                                {t('common.edit')}
                              </DropdownMenuItem>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                variant="destructive"
                                onSelect={async () => {
                                  const ok = await confirm({
                                    title: t('runtime.deleteProfileTitle', { name: p.name }),
                                    description: t('runtime.deleteProfileDesc'),
                                    confirmText: t('common.delete'),
                                    destructive: true,
                                  });
                                  if (!ok) return;
                                  await deleteProfile(p);
                                }}
                              >
                                <Trash2 className="size-4" />
                                {t('common.delete')}
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
          {!failure && page.pagination && <TablePagination {...page.pagination} />}
        </CardContent>
      </Card>

      <DialogPresence>
        {opsProfile?.engine === 'mongodb' ? (
          <MongoDialog
            key={opsProfile.name}
            target={opsProfile}
            onClose={() => selectProfile(null)}
          />
        ) : (
          opsProfile && (
            <RemoteDbOpsDialog
              key={JSON.stringify([opsProfile.name, opsProfile.created_at])}
              profile={opsProfile}
              profiles={profiles}
              onSwitch={selectProfile}
              onClose={() => selectProfile(null)}
            />
          )
        )}
      </DialogPresence>

      <DialogPresence>
        {modal && (
          <ProfileDialog
            engine={engine}
            editing={modal.editing}
            onClose={() => setModal(undefined)}
            onSaved={(saved) => {
              if (saved.engine !== engine) setParams({ engine: saved.engine, section: 'remote' });
              search('');
              refresh();
            }}
          />
        )}
      </DialogPresence>
    </div>
  );
}
