import { useCallback, useEffect, useState } from 'react';
import { ArrowsClockwise, PencilSimple, Play, Plus, Stop, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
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

interface DaemonItem {
  name: string;
  unit: string;
  revision: string;
  memory_limit_mb: number | null;
  restart_max: number | null;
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
  const [editing, setEditing] = useState<DaemonItem | null>(null);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [execStart, setExecStart] = useState('');
  const [workingDir, setWorkingDir] = useState('/opt/armilore/sites');
  const [memory, setMemory] = useState('');
  const [burst, setBurst] = useState('');
  const invalid = (
    [
      [memory, 1048576],
      [burst, 100],
    ] as const
  ).some(([s, max]) => s !== '' && (!Number.isInteger(+s) || +s < 1 || +s > max));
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

  function showDialog(d: DaemonItem | null) {
    setEditing(d);
    setMemory(d?.memory_limit_mb ? String(d.memory_limit_mb) : '');
    setBurst(d?.restart_max ? String(d.restart_max) : '');
    setOpen(true);
  }
  async function save() {
    try {
      if (editing) {
        await api.put('/toolbox/daemons/' + encodeURIComponent(editing.name) + '/limits', {
          revision: editing.revision,
          memory_limit_mb: memory ? Number(memory) : null,
          restart_max: burst ? Number(burst) : null,
        });
        toast.success(t('common.success'));
        setOpen(false);
        await load();
        return;
      }
      await api.post('/toolbox/daemons', {
        name: name.trim(),
        description: description.trim(),
        exec_start: execStart.trim(),
        working_dir: workingDir.trim(),
        memory_limit_mb: memory ? Number(memory) : null,
        restart_max: burst ? Number(burst) : null,
        user: user.trim() || 'root',
      });
      toast.success(t('common.create'));
      setOpen(false);
      setName('');
      setDescription('');
      setExecStart('');
      setMemory('');
      setBurst('');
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
        <Button size="sm" onClick={() => showDialog(null)}>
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
                    {(d.memory_limit_mb != null || d.restart_max != null) && (
                      <div className="text-2xs text-muted-foreground">
                        {[
                          d.memory_limit_mb != null && d.memory_limit_mb + ' MiB',
                          d.restart_max != null && t('sysx.burst') + ' ' + d.restart_max,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="max-w-72 truncate font-mono text-xs" title={d.exec_start}>
                    {d.exec_start}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{d.user || 'root'}</TableCell>
                  <TableCell>
                    <Badge variant={d.status === 'running' ? 'success' : 'secondary'} dot>
                      {d.status === 'running' ? t('apps.status.running') : t('apps.status.stopped')}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="inline-flex items-center gap-1">
                      <Button
                        size="icon-sm"
                        variant="outline"
                        title={t('common.edit')}
                        aria-label={t('common.edit') + ' ' + d.name}
                        onClick={() => showDialog(d)}
                      >
                        <PencilSimple className="size-3.5" />
                      </Button>
                      <AsyncButton
                        size="icon-sm"
                        variant="outline"
                        title={t('sysx.start')}
                        onClick={() => control(d.name, 'start')}
                      >
                        <Play className="size-3.5" />
                      </AsyncButton>
                      <AsyncButton
                        size="icon-sm"
                        variant="outline"
                        title={t('sysx.stop')}
                        onClick={() => control(d.name, 'stop')}
                      >
                        <Stop className="size-3.5" />
                      </AsyncButton>
                      <AsyncButton
                        size="icon-sm"
                        variant="outline"
                        title={t('sysx.restart')}
                        onClick={() => control(d.name, 'restart')}
                      >
                        <ArrowsClockwise className="size-3.5" />
                      </AsyncButton>
                      <AsyncButton
                        size="icon-sm"
                        variant="ghost"
                        title={t('common.delete')}
                        confirm={{
                          title: t('common.delete') + ' · ' + d.name,
                          description: d.unit,
                          destructive: true,
                        }}
                        onClick={() => control(d.name, 'delete')}
                      >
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
            <DialogTitle>
              {editing ? t('common.edit') + ' · ' + editing.name : t('sysx.addDaemon')}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            {!editing && (
              <>
                <Input
                  className="font-mono"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t('sysx.daemonName')}
                />
                <Input
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={t('sysx.daemonDesc')}
                />
                <Input
                  className="font-mono"
                  value={execStart}
                  onChange={(e) => setExecStart(e.target.value)}
                  placeholder="/usr/bin/node server.js"
                />
                <div className="grid grid-cols-2 gap-3">
                  <Input
                    className="font-mono"
                    value={workingDir}
                    onChange={(e) => setWorkingDir(e.target.value)}
                    placeholder={t('sysx.daemonWorkDir')}
                  />
                  <Input
                    className="font-mono"
                    value={user}
                    onChange={(e) => setUser(e.target.value)}
                    placeholder={t('sysx.daemonUser')}
                  />
                </div>
              </>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs">
                {t('sysx.memCap')}
                <Input
                  type="number"
                  min={1}
                  max={1048576}
                  value={memory}
                  aria-invalid={memory !== '' && (+memory < 1 || +memory > 1048576)}
                  onChange={(e) => setMemory(e.target.value)}
                />
              </label>
              <label className="space-y-1 text-xs">
                {t('sysx.burst')}
                <Input
                  type="number"
                  min={1}
                  max={100}
                  value={burst}
                  aria-invalid={burst !== '' && (+burst < 1 || +burst > 100)}
                  onChange={(e) => setBurst(e.target.value)}
                />
              </label>
            </div>
            <p className="text-xs text-muted-foreground">{t('sysx.capHint')}</p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {t('common.cancel')}
            </Button>
            <AsyncButton
              disabled={
                invalid || (!editing && (!name.trim() || !execStart.trim() || !workingDir.trim()))
              }
              confirm={
                editing
                  ? {
                      title: t('common.save') + ' · ' + editing.name,
                      description: t('sysx.limitRestart'),
                    }
                  : undefined
              }
              onClick={save}
            >
              {editing ? t('common.save') : t('common.create')}
            </AsyncButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
