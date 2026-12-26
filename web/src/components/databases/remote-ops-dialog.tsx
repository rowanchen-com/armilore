import { useCallback, useEffect, useState } from 'react';
import { ArrowsClockwise, Plus } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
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
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';

interface DbProfile {
  name: string;
  engine: string;
  host: string;
  port: number;
  username: string;
}

interface Inventory {
  engine: string;
  databases: string[];
  users: { username: string; host: string }[];
}

interface Props {
  profile: DbProfile;
  onClose: () => void;
}

export function RemoteDbOpsDialog({ profile, onClose }: Props) {
  const { t } = useI18n();
  const [tab, setTab] = useState<'dbs' | 'users' | 'slow'>('dbs');
  const [inv, setInv] = useState<Inventory | null>(null);
  const [err, setErr] = useState('');
  const [slowOutput, setSlowOutput] = useState('');

  const [dbName, setDbName] = useState('');
  const [charset, setCharset] = useState('utf8mb4');
  const [newUser, setNewUser] = useState('');
  const [newPass, setNewPass] = useState('');
  const [newHost, setNewHost] = useState('%');
  const [grantDb, setGrantDb] = useState('');
  const [privilege, setPrivilege] = useState('all');

  const loadInv = useCallback(async () => {
    setErr('');
    try {
      const res = await api.post<Inventory>('/databases/ops/inventory', { profile: profile.name });
      setInv(res);
    } catch (e) {
      setErr(errorMessage(e));
    }
  }, [profile.name]);

  const loadSlow = useCallback(async () => {
    try {
      const res = await api.post<{ output: string }>('/databases/ops/slow-queries', {
        profile: profile.name,
      });
      setSlowOutput(res.output || '—');
    } catch (e) {
      setSlowOutput(errorMessage(e));
    }
  }, [profile.name]);

  useEffect(() => {
    queueMicrotask(() => {
      void loadInv();
    });
  }, [loadInv]);

  async function createDb() {
    if (!dbName.trim()) return;
    try {
      await api.post('/databases/ops/create-db', {
        profile: profile.name,
        database: dbName.trim(),
        charset,
      });
      toast.success(t('common.create'));
      setDbName('');
      await loadInv();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  async function createUser() {
    if (!newUser.trim() || !newPass) return;
    try {
      await api.post('/databases/ops/create-user', {
        profile: profile.name,
        username: newUser.trim(),
        password: newPass,
        host: newHost.trim() || '%',
        database: grantDb.trim(),
        privilege,
      });
      toast.success(t('common.create'));
      setNewUser('');
      setNewPass('');
      await loadInv();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[86vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <div className="flex items-center justify-between gap-2 pr-8">
            <DialogTitle className="flex items-center gap-2">
              <span>{profile.name}</span>
              <Badge variant="outline" className="font-mono uppercase">
                {profile.engine}
              </Badge>
            </DialogTitle>
            <Button size="sm" variant="outline" onClick={() => void loadInv()}>
              <ArrowsClockwise className="size-3.5" />
              {t('common.refresh')}
            </Button>
          </div>
        </DialogHeader>

        <Tabs
          value={tab}
          onValueChange={(v) => {
            const next = v as 'dbs' | 'users' | 'slow';
            setTab(next);
            if (next === 'slow') void loadSlow();
          }}
        >
          <TabsList>
            <TabsTrigger value="dbs">{t('dbops.databases')}</TabsTrigger>
            {profile.engine !== 'redis' && (
              <TabsTrigger value="users">{t('dbops.users')}</TabsTrigger>
            )}
            <TabsTrigger value="slow">{t('dbops.slowQueries')}</TabsTrigger>
          </TabsList>
        </Tabs>

        {err && (
          <div className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
            {err || t('dbops.unavailable')}
          </div>
        )}

        {tab === 'dbs' && (
          <div className="space-y-3">
            {profile.engine !== 'redis' && (
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  className="max-w-xs font-mono"
                  placeholder={t('dbops.dbName')}
                  value={dbName}
                  onChange={(e) => setDbName(e.target.value)}
                />
                {profile.engine === 'mysql' && (
                  <NativeSelect
                    wrapperClassName="w-32"
                    value={charset}
                    onChange={(e) => setCharset(e.target.value)}
                  >
                    <NativeSelectOption value="utf8mb4">utf8mb4</NativeSelectOption>
                    <NativeSelectOption value="utf8">utf8</NativeSelectOption>
                    <NativeSelectOption value="latin1">latin1</NativeSelectOption>
                  </NativeSelect>
                )}
                <AsyncButton size="sm" onClick={createDb}>
                  <Plus weight="bold" className="size-3.5" />
                  {t('dbops.createDb')}
                </AsyncButton>
              </div>
            )}
            <div className="overflow-hidden rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>
                      {profile.engine === 'redis' ? t('dbops.redisInfo') : t('dbops.dbName')}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(inv?.databases || []).length === 0 ? (
                    <TableRow>
                      <TableCell className="py-6 text-center text-xs text-muted-foreground">
                        {t('common.empty')}
                      </TableCell>
                    </TableRow>
                  ) : (
                    (inv?.databases || []).map((name) => (
                      <TableRow key={name}>
                        <TableCell className="font-mono text-xs">{name}</TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
          </div>
        )}

        {tab === 'users' && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-2 rounded-md border bg-muted/20 p-3 sm:grid-cols-2">
              <Input
                className="font-mono"
                placeholder={t('dbops.username')}
                value={newUser}
                onChange={(e) => setNewUser(e.target.value)}
              />
              <Input
                type="password"
                autoComplete="new-password"
                placeholder={t('dbops.password')}
                value={newPass}
                onChange={(e) => setNewPass(e.target.value)}
              />
              <Input
                className="font-mono"
                placeholder={t('dbops.grantDb')}
                value={grantDb}
                onChange={(e) => setGrantDb(e.target.value)}
              />
              <div className="flex gap-2">
                {profile.engine === 'mysql' && (
                  <Input
                    className="w-24 font-mono"
                    placeholder="%"
                    value={newHost}
                    onChange={(e) => setNewHost(e.target.value)}
                  />
                )}
                <NativeSelect value={privilege} onChange={(e) => setPrivilege(e.target.value)}>
                  <NativeSelectOption value="all">ALL</NativeSelectOption>
                  <NativeSelectOption value="readwrite">READ/WRITE</NativeSelectOption>
                  <NativeSelectOption value="readonly">READ ONLY</NativeSelectOption>
                </NativeSelect>
                <AsyncButton size="sm" onClick={createUser}>
                  {t('common.create')}
                </AsyncButton>
              </div>
            </div>
            <div className="overflow-hidden rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('dbops.username')}</TableHead>
                    <TableHead>{t('dbops.host')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(inv?.users || []).length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={2}
                        className="py-6 text-center text-xs text-muted-foreground"
                      >
                        {t('common.empty')}
                      </TableCell>
                    </TableRow>
                  ) : (
                    (inv?.users || []).map((u, idx) => (
                      <TableRow key={`${u.username}-${idx}`}>
                        <TableCell className="font-mono text-xs">{u.username}</TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground">
                          {u.host}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
          </div>
        )}

        {tab === 'slow' && (
          <pre className="max-h-80 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap">
            {slowOutput || t('common.empty')}
          </pre>
        )}
      </DialogContent>
    </Dialog>
  );
}
