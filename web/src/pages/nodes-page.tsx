import { useCallback, useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';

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
import { api } from '@/lib/api';

interface NodeItem {
  id: number;
  name: string;
  group: string;
  host: string;
  port: number;
  ssh_user: string;
}

export function NodesPage() {
  const { t } = useI18n();
  const [nodes, setNodes] = useState<NodeItem[]>([]);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('22');
  const [sshUser, setSshUser] = useState('root');

  const load = useCallback(
    () => api.get<NodeItem[]>('/nodes').then((list) => setNodes(list || [])),
    [],
  );

  useEffect(() => {
    void load();
  }, [load]);

  async function handleCreate() {
    if (!name.trim() || !host.trim()) return;
    await api.post('/nodes', { name, host, port: Number(port) || 22, ssh_user: sshUser });
    toast.success(t('common.create'));
    setOpen(false);
    setName('');
    setHost('');
    void load();
  }

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>{t('nav.nodes')}</CardTitle>
          <Button onClick={() => setOpen(true)}>
            <Plus />
            {t('nodes.add')}
          </Button>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('common.name')}</TableHead>
                <TableHead>{t('nodes.address')}</TableHead>
                <TableHead>{t('nodes.sshUser')}</TableHead>
                <TableHead className="text-right">{t('common.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {nodes.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4} className="py-10 text-center text-muted-foreground">
                    {t('common.empty')}
                  </TableCell>
                </TableRow>
              ) : (
                nodes.map((n) => (
                  <TableRow key={n.id}>
                    <TableCell className="font-medium">{n.name}</TableCell>
                    <TableCell className="font-mono tabular-nums">
                      {n.host}:{n.port}
                    </TableCell>
                    <TableCell className="font-mono tabular-nums">{n.ssh_user}</TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        onClick={async () => {
                          await api.delete(`/nodes/${n.id}`);
                          void load();
                        }}
                      >
                        <Trash2 className="text-destructive" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('nodes.add')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('nodes.namePlaceholder')}
            />
            <div className="grid grid-cols-3 gap-3">
              <Input
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="10.0.0.10"
                className="col-span-2"
              />
              <Input value={port} onChange={(e) => setPort(e.target.value)} placeholder="22" />
            </div>
            <Input
              value={sshUser}
              onChange={(e) => setSshUser(e.target.value)}
              placeholder="root"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button onClick={handleCreate}>{t('common.create')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
