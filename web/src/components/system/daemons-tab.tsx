import { useCallback, useEffect, useState } from 'react';
import { ArrowsClockwise, Play, Plus, Stop, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';

interface DaemonItem {
  name: string;
  unit: string;
  description: string;
  exec_start: string;
  working_dir: string;
  user: string;
  status: string;
}

export function DaemonsTab() {
  const { t } = useI18n();
  const [items, setItems] = useState<DaemonItem[]>([]);
  const [open, setOpen] = useState(false);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [execStart, setExecStart] = useState('');
  const [workingDir, setWorkingDir] = useState('/opt/armilore/sites');
  const [user, setUser] = useState('root');

  const load = useCallback(async () => {
    try {
      const list = await api.get<DaemonItem[]>('/toolbox/daemons');
      setItems(list || []);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  async function create() {
    try {
      await api.post('/toolbox/daemons', {
        name: name.trim(),
        description: description.trim(),
        exec_start: execStart.trim(),
        working_dir: workingDir.trim(),
        user: user.trim() || 'root',
      });
      toast.success(t('common.create'));
      setOpen(false);
      setName('');
      setDescription('');
      setExecStart('');
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  async function control(svcName: string, action: string) {
    try {
      await api.post(`/toolbox/daemons/${encodeURIComponent(svcName)}/${action}`, {});
      toast.success(t('common.success'));
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm">{t('sysx.daemonsTitle')}</CardTitle>
        <Button size="sm" onClick={() => setOpen(true)}>
          <Plus weight="bold" className="size-3.5" />
          {t('sysx.addDaemon')}
        </Button>
      </CardHeader>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('common.name')}</TableHead>
              <TableHead>{t('sysx.daemonCommand')}</TableHead>
              <TableHead>{t('sysx.daemonUser')}</TableHead>
              <TableHead>{t('common.status')}</TableHead>
              <TableHead className="text-right">{t('common.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="py-10 text-center text-muted-foreground">
                  {t('common.empty')}
                </TableCell>
              </TableRow>
            ) : (
              items.map((d) => (
                <TableRow key={d.unit}>
                  <TableCell>
                    <div className="font-mono font-medium">{d.name}</div>
                    <div className="text-2xs text-muted-foreground">{d.description || d.unit}</div>
                  </TableCell>
                  <TableCell className="max-w-72 truncate font-mono text-xs" title={d.exec_start}>
                    {d.exec_start}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{d.user || 'root'}</TableCell>
                  <TableCell>
                    <Badge variant={d.status === 'running' ? 'success' : 'secondary'} dot>
                      {d.status}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="inline-flex items-center gap-1">
                      <AsyncButton size="icon-sm" variant="outline" title={t('sysx.start')} onClick={() => control(d.name, 'start')}>
                        <Play className="size-3.5" />
                      </AsyncButton>
                      <AsyncButton size="icon-sm" variant="outline" title={t('sysx.stop')} onClick={() => control(d.name, 'stop')}>
                        <Stop className="size-3.5" />
                      </AsyncButton>
                      <AsyncButton size="icon-sm" variant="outline" title={t('sysx.restart')} onClick={() => control(d.name, 'restart')}>
                        <ArrowsClockwise className="size-3.5" />
                      </AsyncButton>
                      <AsyncButton size="icon-sm" variant="ghost" title={t('common.delete')} onClick={() => control(d.name, 'delete')}>
                        <Trash className="text-destructive" />
                      </AsyncButton>
                    </div>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </CardContent>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('sysx.addDaemon')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <Input className="font-mono" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('sysx.daemonName')} />
            <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t('sysx.daemonDesc')} />
            <Input className="font-mono" value={execStart} onChange={(e) => setExecStart(e.target.value)} placeholder="/usr/bin/node server.js" />
            <div className="grid grid-cols-2 gap-3">
              <Input className="font-mono" value={workingDir} onChange={(e) => setWorkingDir(e.target.value)} placeholder={t('sysx.daemonWorkDir')} />
              <Input className="font-mono" value={user} onChange={(e) => setUser(e.target.value)} placeholder={t('sysx.daemonUser')} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {t('common.cancel')}
            </Button>
            <AsyncButton onClick={create}>{t('common.create')}</AsyncButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
