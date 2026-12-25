import { useCallback, useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { CapabilityAppsCard } from '@/components/capability-apps-card';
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

const DATABASE_GROUPS = ['database', 'cache'];

export function DatabasesPage() {
  const { t } = useI18n();
  const [profiles, setProfiles] = useState<DbProfile[]>([]);
  const [modal, setModal] = useState(false);

  const [name, setName] = useState('');
  const [engine, setEngine] = useState('postgres');
  const [host, setHost] = useState('127.0.0.1');
  const [port, setPort] = useState('5432');
  const [username, setUsername] = useState('postgres');
  const [password, setPassword] = useState('');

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

  async function saveProfile() {
    if (!name.trim() || !host.trim()) return;
    try {
      await api.post('/database-profiles', {
        name: name.trim(),
        engine,
        host: host.trim(),
        port: Number(port) || 5432,
        username: username.trim(),
        password,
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
      <CapabilityAppsCard title={t('nav.databases')} groups={DATABASE_GROUPS} />

      <Card>
        <CardHeader>
          <CardTitle>{t('runtime.dbProfiles')}</CardTitle>
          <Button onClick={() => setModal(true)}>
            <Plus />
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
                <TableHead className="text-right">{t('common.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {profiles.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">
                    {t('common.empty')}
                  </TableCell>
                </TableRow>
              ) : (
                profiles.map((p) => (
                  <TableRow key={p.name}>
                    <TableCell className="font-medium">{p.name}</TableCell>
                    <TableCell>
                      <Badge variant="secondary">{p.engine}</Badge>
                    </TableCell>
                    <TableCell className="font-mono tabular-nums">
                      {p.host}:{p.port}
                    </TableCell>
                    <TableCell className="font-mono tabular-nums">{p.username}</TableCell>
                    <TableCell className="text-right">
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
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={modal} onOpenChange={setModal}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('runtime.addRemoteDb')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('runtime.connectionName')}
            />
            <div className="grid grid-cols-2 gap-3">
              <NativeSelect value={engine} onChange={(e) => setEngine(e.target.value)}>
                <NativeSelectOption value="postgres">PostgreSQL</NativeSelectOption>
                <NativeSelectOption value="mysql">MySQL / MariaDB</NativeSelectOption>
                <NativeSelectOption value="redis">Redis</NativeSelectOption>
              </NativeSelect>
              <Input value={port} onChange={(e) => setPort(e.target.value)} placeholder="5432" />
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
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t('runtime.password')}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setModal(false)}>
              {t('common.cancel')}
            </Button>
            <AsyncButton onClick={saveProfile}>{t('common.save')}</AsyncButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
