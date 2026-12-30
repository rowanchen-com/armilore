import { useCallback, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Database, PlugsConnected, Plus, Trash as Trash2 } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { CapabilityAppsCard } from '@/components/apps/capability-apps-card';
import { InstanceKeys } from '@/components/databases/keys/connections';
import { RemoteDbOpsDialog } from '@/components/databases/remote-ops-dialog';
import { LocalDatabases } from '@/components/databases/local-databases';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ProfileDialog } from '@/components/databases/profile-dialog';
import {
  connectionOf,
  dbAddress,
  engines,
  probeConnection,
  type DbProfile,
  type DbTestResult,
  type SqlProfile,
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

const DATABASE_GROUPS = ['database', 'cache'];

export function DatabasesPage() {
  const { t } = useI18n();
  const [profiles, setProfiles] = useState<DbProfile[]>([]);
  const [modal, setModal] = useState<{ editing?: DbProfile; initial?: SqlProfile }>();
  const [params, setParams] = useSearchParams();
  const requestedProfile = params.get('profile');
  const opsProfile = profiles.find(
    (item) =>
      item.name === requestedProfile &&
      (!params.has('profile_at') || params.get('profile_at') === String(item.created_at)),
  );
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
  } = usePolling(readProfiles, { pollMs: 0, delayMs: 0 });

  function selectProfile(profile: DbProfile | null) {
    const next = new URLSearchParams(params);
    for (const key of ['profile', 'profile_at', 'tab', 'db']) next.delete(key);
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
      <LocalDatabases />

      <Card>
        <CardHeader>
          <CardTitle>{t('runtime.dbProfiles')}</CardTitle>
          <Button onClick={() => setModal({})}>
            <Plus weight="bold" />
            {t('runtime.addConnection')}
          </Button>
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
              {loading || failure || profiles.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                    {loading ? (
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
                    ) : (
                      t('common.empty')
                    )}
                  </TableCell>
                </TableRow>
              ) : (
                profiles.map((p) => {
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
                            dot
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
                        <div className="inline-flex items-center gap-1.5">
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
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setModal({ editing: p })}
                          >
                            {t('common.edit')}
                          </Button>
                          <AsyncButton
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t('common.delete')}
                            title={t('common.delete')}
                            confirm={{
                              title: t('runtime.deleteProfileTitle', { name: p.name }),
                              description: t('runtime.deleteProfileDesc'),
                              confirmText: t('common.delete'),
                              destructive: true,
                            }}
                            onClick={() => deleteProfile(p)}
                          >
                            <Trash2 className="text-destructive" />
                          </AsyncButton>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <CapabilityAppsCard
        title={t('nav.databases')}
        groups={DATABASE_GROUPS}
        instanceActions={(instance) => (
          <InstanceKeys
            key={instance.install_id}
            instance={instance}
            profiles={profiles}
            disabled={loading || !!failure}
            open={selectProfile}
            create={(initial) => setModal({ initial })}
          />
        )}
      />

      {opsProfile && (
        <RemoteDbOpsDialog
          key={JSON.stringify([opsProfile.name, opsProfile.created_at])}
          profile={opsProfile}
          profiles={profiles}
          onSwitch={selectProfile}
          onClose={() => selectProfile(null)}
        />
      )}

      {modal && (
        <ProfileDialog
          editing={modal.editing}
          initial={modal.initial}
          onClose={() => setModal(undefined)}
          onSaved={(profile, created_at) => {
            if (modal.initial && profile.engine === 'redis') {
              const saved = { ...profile, created_at };
              setProfiles((items) => [saved, ...items.filter((item) => item.name !== saved.name)]);
              selectProfile(saved);
            }
            refresh();
          }}
        />
      )}
    </div>
  );
}
