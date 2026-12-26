import { useCallback, useEffect, useState } from 'react';
import { Database, PlugsConnected, Plus, Trash as Trash2 } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { CapabilityAppsCard } from '@/components/capability-apps-card';
import { RemoteDbOpsDialog } from '@/components/databases/remote-ops-dialog';
import { LocalDatabases } from '@/components/local-databases';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';

interface DbProfile {
  name: string;
  engine: string;
  host: string;
  port: number;
  username: string;
  created_at: number;
}

interface DbTestResult {
  reachable: boolean;
  latency_ms: number;
  error?: string;
}

const DATABASE_GROUPS = ['database', 'cache'];

export function DatabasesPage() {
  const { t } = useI18n();
  const [profiles, setProfiles] = useState<DbProfile[]>([]);
  const [testResults, setTestResults] = useState<Record<string, DbTestResult>>({});
  const [modal, setModal] = useState(false);
  const [opsProfile, setOpsProfile] = useState<DbProfile | null>(null);

  const [editing, setEditing] = useState<DbProfile>();
  const [clear, setClear] = useState(false);
  const [name, setName] = useState('');
  const [engine, setEngine] = useState('postgres');
  const [host, setHost] = useState('127.0.0.1');
  const [port, setPort] = useState('5432');
  const [username, setUsername] = useState('postgres');
  const [password, setPassword] = useState('');
  const [modalTest, setModalTest] = useState<DbTestResult | null>(null);

  const loadProfiles = useCallback(
    () =>
      api
        .get<DbProfile[]>('/database-profiles')
        .then((profs) => setProfiles(profs || []))
        .catch((err: unknown) => {
          toast.error(errorMessage(err));
        }),
    [],
  );

  useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  function switchEngine(value: string) {
    setEngine(value);
    setPort(value === 'postgres' ? '5432' : value === 'mysql' ? '3306' : '6379');
    setUsername(value === 'postgres' ? 'postgres' : value === 'mysql' ? 'root' : '');
    setPassword('');
    setModalTest(null);
  }

  function openProfile(p?: DbProfile) {
    setEditing(p);
    setClear(false);
    setPassword('');
    setModalTest(null);
    setName(p?.name || '');
    setHost(p?.host || '127.0.0.1');
    if (p) {
      setEngine(p.engine);
      setPort(String(p.port));
      setUsername(p.username);
    } else switchEngine('postgres');
    setModal(true);
  }

  async function testConnection(
    target: { engine: string; host: string; port: number },
    profileName?: string,
  ) {
    try {
      const res = await api.post<DbTestResult>('/database-profiles/test', target);
      if (profileName) {
        setTestResults((prev) => ({ ...prev, [profileName]: res }));
      } else {
        setModalTest(res);
      }
      if (res.reachable) {
        toast.success(t('sql.testSuccess', { ms: res.latency_ms }));
      } else {
        toast.error(t('sql.testFailed', { error: res.error || 'unreachable' }));
      }
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function saveProfile() {
    if (
      !name.trim() ||
      !host.trim() ||
      (!username.trim() && engine !== 'redis') ||
      !Number.isInteger(Number(port)) ||
      Number(port) < 1 ||
      Number(port) > 65535
    ) {
      toast.error(t('sql.invalid'));
      return;
    }
    try {
      await api.post('/database-profiles', {
        name: name.trim(),
        engine,
        host: host.trim(),
        port: Number(port),
        edit: !!editing,
        username: username.trim(),
        password: clear ? '' : editing && !password ? undefined : password,
      });
      toast.success(t('common.save'));
      setModal(false);
      setName('');
      setPassword('');
      await loadProfiles();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function deleteProfile(profile: DbProfile) {
    try {
      await api.delete(`/database-profiles/${encodeURIComponent(profile.name)}`);
      await loadProfiles();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <div className="space-y-grid">
      <LocalDatabases />

      <Card>
        <CardHeader>
          <CardTitle>{t('runtime.dbProfiles')}</CardTitle>
          <Button onClick={() => openProfile()}>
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
              {profiles.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                    {t('common.empty')}
                  </TableCell>
                </TableRow>
              ) : (
                profiles.map((p) => {
                  const probe = testResults[p.name];
                  return (
                    <TableRow key={p.name}>
                      <TableCell className="font-medium">{p.name}</TableCell>
                      <TableCell>
                        <Badge variant="outline" className="font-mono uppercase">
                          {p.engine}
                        </Badge>
                      </TableCell>
                      <TableCell className="font-mono tabular-nums">
                        {p.host}:{p.port}
                      </TableCell>
                      <TableCell className="font-mono tabular-nums">{p.username || '—'}</TableCell>
                      <TableCell>
                        {probe ? (
                          <Badge variant={probe.reachable ? 'success' : 'destructive'} dot>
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
                          <Button variant="outline" size="sm" onClick={() => setOpsProfile(p)}>
                            <Database className="size-3.5" />
                            {t('dbops.manage')}
                          </Button>
                          <AsyncButton
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              testConnection(
                                { engine: p.engine, host: p.host, port: p.port },
                                p.name,
                              )
                            }
                          >
                            <PlugsConnected className="size-3.5" />
                            {t('sql.testConnection')}
                          </AsyncButton>
                          <Button variant="outline" size="sm" onClick={() => openProfile(p)}>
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

      <CapabilityAppsCard title={t('nav.databases')} groups={DATABASE_GROUPS} />

      {opsProfile && <RemoteDbOpsDialog profile={opsProfile} onClose={() => setOpsProfile(null)} />}

      <Dialog
        open={modal}
        onOpenChange={(v) => {
          if (!v) setPassword('');
          setModal(v);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing ? t('sql.editProfile') : t('runtime.addRemoteDb')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <Input
              disabled={!!editing}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('runtime.connectionName')}
            />
            <div className="grid grid-cols-2 gap-3">
              <NativeSelect value={engine} onChange={(e) => switchEngine(e.target.value)}>
                <NativeSelectOption value="postgres">PostgreSQL</NativeSelectOption>
                <NativeSelectOption value="mysql">MySQL / MariaDB</NativeSelectOption>
                <NativeSelectOption value="redis">Redis</NativeSelectOption>
              </NativeSelect>
              <Input
                type="number"
                min="1"
                max="65535"
                value={port}
                onChange={(e) => setPort(e.target.value)}
                placeholder="5432"
              />
            </div>
            <Input value={host} onChange={(e) => setHost(e.target.value)} placeholder="127.0.0.1" />
            <div className="grid grid-cols-2 gap-3">
              <Input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder={t('runtime.username')}
              />
              <Input
                type="password"
                autoComplete="new-password"
                disabled={clear}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t('runtime.password')}
              />
            </div>
            {modalTest && (
              <div className="flex items-center justify-between rounded-md border border-border bg-muted/35 px-3 py-2 text-xs">
                <Badge variant={modalTest.reachable ? 'success' : 'destructive'} dot>
                  {modalTest.reachable
                    ? `${t('sql.reachable')} · ${modalTest.latency_ms} ms`
                    : t('sql.unreachable')}
                </Badge>
                {!modalTest.reachable && modalTest.error && (
                  <span className="truncate pl-2 font-mono text-muted-foreground">
                    {modalTest.error}
                  </span>
                )}
              </div>
            )}
            {editing && (
              <>
                <p className="text-xs text-muted-foreground">{t('sql.keepPassword')}</p>
                <label className="flex items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={clear}
                    onChange={(e) => {
                      setClear(e.target.checked);
                      setPassword('');
                    }}
                  />
                  {t('sql.clear')}
                </label>
              </>
            )}
            <p className="text-xs text-muted-foreground">{t('sql.profileOnly')}</p>
          </div>
          <DialogFooter className="flex-wrap justify-between gap-2">
            <AsyncButton
              variant="outline"
              onClick={() =>
                testConnection({
                  engine,
                  host: host.trim(),
                  port: Number(port) || 0,
                })
              }
            >
              <PlugsConnected className="size-3.5" />
              {t('sql.testConnection')}
            </AsyncButton>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  setModal(false);
                  setPassword('');
                }}
              >
                {t('common.cancel')}
              </Button>
              <AsyncButton onClick={saveProfile}>{t('common.save')}</AsyncButton>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
