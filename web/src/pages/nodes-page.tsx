import { showBatchFailures } from '@/components/batch-failures';
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  ArrowSquareOut,
  ArrowsClockwise,
  PencilSimple,
  PlugsConnected,
  Plus,
  ShieldCheck,
  Trash as Trash2,
} from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { useNavigate } from 'react-router';
import { agentPath } from '@/lib/agent-target';
import { NodeAgentDialog } from '@/components/nodes/node-agent-dialog';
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
import { Label } from '@/components/ui/label';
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
import { formatTimestamp } from '@/lib/format';
import { cn } from '@/lib/utils';

interface NodeItem {
  binding: string;
  agent_ready: boolean;
  enrolled: boolean;
  ssh_status: string;
  ssh_latency_ms: number;
  id: number;
  name: string;
  group: string;
  host: string;
  port: number;
  ssh_user: string;
  endpoint?: string;
  status?: string;
  latency_ms?: number;
  last_seen_at?: number;
}

interface ProbeResult {
  id: number;
  status: string;
  reachable: boolean;
  latency_ms: number;
  error?: string;
}

export function NodesPage() {
  const navigate = useNavigate();
  const { t } = useI18n();
  const fieldId = useId();
  const [nodes, setNodes] = useState<NodeItem[]>([]);
  const [groupFilter, setGroupFilter] = useState('all');
  const [open, setOpen] = useState(false);
  const [agentNode, setAgentNode] = useState<NodeItem | null>(null);
  const [editing, setEditing] = useState<NodeItem | null>(null);
  const [name, setName] = useState('');
  const [group, setGroup] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('22');
  const [sshUser, setSshUser] = useState('root');
  const [endpoint, setEndpoint] = useState('');

  const load = useCallback(
    () =>
      api
        .get<NodeItem[]>('/nodes')
        .then((list) => setNodes(list || []))
        .catch((err: unknown) => {
          toast.error(errorMessage(err));
        }),
    [],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const groups = useMemo(() => {
    const set = new Set<string>();
    for (const n of nodes) {
      if (n.group) set.add(n.group);
    }
    return ['all', ...Array.from(set).sort()];
  }, [nodes]);

  const visibleNodes = useMemo(
    () => (groupFilter === 'all' ? nodes : nodes.filter((n) => n.group === groupFilter)),
    [nodes, groupFilter],
  );

  function openModal(node?: NodeItem) {
    setEditing(node ?? null);
    setName(node?.name ?? '');
    setGroup(node?.group ?? '');
    setHost(node?.host ?? '');
    setPort(String(node?.port ?? 22));
    setSshUser(node?.ssh_user ?? 'root');
    setEndpoint(node?.endpoint ?? '');
    setOpen(true);
  }

  async function handleSave() {
    if (!name.trim() || !host.trim()) return;
    const payload = {
      name: name.trim(),
      group: group.trim(),
      host: host.trim(),
      port: Number(port) || 22,
      ssh_user: sshUser.trim() || 'root',
      endpoint: endpoint.trim(),
    };
    try {
      if (editing) {
        await api.put(`/nodes/${editing.id}`, payload);
        toast.success(t('common.save'));
      } else {
        await api.post('/nodes', payload);
        toast.success(t('common.create'));
      }
      setOpen(false);
      setEditing(null);
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function handleProbe(node: NodeItem) {
    try {
      const res = await api.post<ProbeResult>(`/nodes/${node.id}/probe`, {});
      if (res.reachable) {
        toast.success(t('nodes.probeSuccess', { name: node.name, ms: res.latency_ms }));
      } else {
        toast.error(t('nodes.probeFailed', { name: node.name, error: res.error || 'offline' }));
      }
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function handleProbeAll() {
    try {
      const res = await api.post<{
        total: number;
        online: number;
        results: (ProbeResult & { id: number })[];
      }>('/nodes/probe-all', {});
      const failed = res.results
        .filter((row) => !row.reachable)
        .map((row) => ({
          path: nodes.find((n) => n.id === row.id)?.name || String(row.id),
          error: row.error || t('common.failed'),
        }));
      if (failed.length > 0) showBatchFailures(t, res.online, failed.length, failed);
      else toast.success(t('nodes.probeAllDone', { online: res.online, total: res.total }));
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function handleDelete(node: NodeItem) {
    try {
      await api.delete(`/nodes/${node.id}`);
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <>
      <Card>
        <CardHeader className="flex-wrap gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <CardTitle>{t('nav.nodes')}</CardTitle>
            {groups.length > 1 && (
              <div className="flex flex-wrap items-center gap-1">
                {groups.map((g) => (
                  <button
                    key={g}
                    type="button"
                    onClick={() => setGroupFilter(g)}
                    className={cn(
                      'cursor-pointer rounded-[6px] px-2.5 py-1 text-xs font-medium transition-colors',
                      groupFilter === g
                        ? 'bg-primary text-primary-foreground'
                        : 'text-subtle-foreground hover:bg-muted hover:text-foreground',
                    )}
                  >
                    {g === 'all' ? t('apps.all') : g}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="flex items-center gap-2">
            {nodes.length > 0 && (
              <AsyncButton variant="outline" size="sm" onClick={handleProbeAll}>
                <ArrowsClockwise weight="regular" className="size-3.5" />
                {t('nodes.probeAll')}
              </AsyncButton>
            )}
            <Button size="sm" onClick={() => openModal()}>
              <Plus weight="bold" />
              {t('nodes.add')}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('common.name')}</TableHead>
                <TableHead>{t('nodes.address')}</TableHead>
                <TableHead>{t('nodes.sshUser')}</TableHead>
                <TableHead>{t('nodes.status')}</TableHead>
                <TableHead>{t('nodes.lastChecked')}</TableHead>
                <TableHead className="text-right">{t('common.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleNodes.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                    {t('common.empty')}
                  </TableCell>
                </TableRow>
              ) : (
                visibleNodes.map((n) => (
                  <TableRow key={n.id}>
                    <TableCell className="font-medium">
                      <div className="flex flex-wrap items-center gap-2">
                        <span>{n.name}</span>
                        {n.group && (
                          <Badge variant="secondary" className="text-[11px] font-normal">
                            {n.group}
                          </Badge>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="font-mono tabular-nums">
                      <div className="flex items-center gap-1.5">
                        <span>
                          {n.host}:{n.port}
                        </span>
                        {n.endpoint && (
                          <a
                            href={n.endpoint}
                            target="_blank"
                            rel="noreferrer"
                            title={t('nodes.openEndpoint')}
                            aria-label={t('nodes.openEndpoint')}
                            className="inline-flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-primary"
                          >
                            <ArrowSquareOut className="size-3.5" />
                          </a>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="font-mono tabular-nums">{n.ssh_user}</TableCell>
                    <TableCell>
                      <span className="mr-1.5 text-xs text-muted-foreground">
                        {n.enrolled ? 'Agent' : 'SSH'}
                      </span>
                      {n.status === 'online' ? (
                        <Badge variant="success" dot>
                          {t('nodes.online')}
                          {typeof n.latency_ms === 'number' && n.latency_ms >= 0
                            ? ` · ${n.latency_ms} ms`
                            : ''}
                        </Badge>
                      ) : n.status === 'offline' ? (
                        <Badge variant="destructive" dot>
                          {t('nodes.offline')}
                        </Badge>
                      ) : (
                        <Badge variant="secondary" dot>
                          {t('nodes.unknown')}
                        </Badge>
                      )}
                      {n.enrolled && (
                        <div className="mt-1 text-xs text-muted-foreground">
                          SSH ·{' '}
                          {n.ssh_status === 'online'
                            ? n.ssh_latency_ms + ' ms'
                            : t(n.ssh_status === 'offline' ? 'nodes.offline' : 'nodes.unknown')}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground tabular-nums">
                      {n.last_seen_at ? formatTimestamp(n.last_seen_at) : '—'}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {n.agent_ready && n.binding && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => navigate(agentPath('/', n))}
                          >
                            {t('agx.open')}
                          </Button>
                        )}
                        <Button variant="outline" size="sm" onClick={() => setAgentNode(n)}>
                          <ShieldCheck className="size-3.5" />
                          {t('agx.btn')}
                        </Button>
                        <AsyncButton variant="outline" size="sm" onClick={() => handleProbe(n)}>
                          <PlugsConnected className="size-3.5" />
                          {t('nodes.probe')}
                        </AsyncButton>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={t('common.edit')}
                          title={t('common.edit')}
                          onClick={() => openModal(n)}
                        >
                          <PencilSimple className="size-4" />
                        </Button>
                        <AsyncButton
                          variant="ghost"
                          size="icon-sm"
                          aria-label={t('common.delete')}
                          title={t('common.delete')}
                          confirm={{
                            title: t('nodes.deleteTitle', { name: n.name }),
                            description: t('nodes.deleteDesc'),
                            confirmText: t('common.delete'),
                            destructive: true,
                          }}
                          onClick={() => handleDelete(n)}
                        >
                          <Trash2 className="text-destructive" />
                        </AsyncButton>
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{editing ? t('nodes.edit') : t('nodes.add')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3.5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label
                  htmlFor={`${fieldId}-name`}
                  className="text-xs font-medium text-subtle-foreground"
                >
                  {t('common.name')}
                </Label>
                <Input
                  id={`${fieldId}-name`}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t('nodes.namePlaceholder')}
                />
              </div>
              <div className="space-y-1.5">
                <Label
                  htmlFor={`${fieldId}-group`}
                  className="text-xs font-medium text-subtle-foreground"
                >
                  {t('nodes.group')}
                </Label>
                <Input
                  id={`${fieldId}-group`}
                  value={group}
                  onChange={(e) => setGroup(e.target.value)}
                  placeholder={t('nodes.groupPlaceholder')}
                />
              </div>
            </div>
            <div className="grid grid-cols-12 gap-3">
              <div className="col-span-12 space-y-1.5 sm:col-span-6">
                <Label
                  htmlFor={`${fieldId}-host`}
                  className="text-xs font-medium text-subtle-foreground"
                >
                  {t('nodes.host')}
                </Label>
                <Input
                  id={`${fieldId}-host`}
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  placeholder="10.0.0.10"
                  className="font-mono"
                />
              </div>
              <div className="col-span-6 space-y-1.5 sm:col-span-3">
                <Label
                  htmlFor={`${fieldId}-port`}
                  className="text-xs font-medium text-subtle-foreground"
                >
                  {t('nodes.port')}
                </Label>
                <Input
                  id={`${fieldId}-port`}
                  type="number"
                  min={1}
                  max={65535}
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                  placeholder="22"
                  className="font-mono"
                />
              </div>
              <div className="col-span-6 space-y-1.5 sm:col-span-3">
                <Label
                  htmlFor={`${fieldId}-user`}
                  className="text-xs font-medium text-subtle-foreground"
                >
                  {t('nodes.sshUser')}
                </Label>
                <Input
                  id={`${fieldId}-user`}
                  value={sshUser}
                  onChange={(e) => setSshUser(e.target.value)}
                  placeholder="root"
                  className="font-mono"
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label
                htmlFor={`${fieldId}-endpoint`}
                className="text-xs font-medium text-subtle-foreground"
              >
                {t('nodes.endpoint')}
              </Label>
              <Input
                id={`${fieldId}-endpoint`}
                value={endpoint}
                onChange={(e) => setEndpoint(e.target.value)}
                placeholder={t('nodes.endpointPlaceholder')}
                className="font-mono"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {t('common.cancel')}
            </Button>
            <AsyncButton onClick={handleSave}>
              {editing ? t('common.save') : t('common.create')}
            </AsyncButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {agentNode && (
        <NodeAgentDialog node={agentNode} onClose={() => setAgentNode(null)} onUpdated={load} />
      )}
    </>
  );
}
