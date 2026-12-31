import { showBatchFailures } from '@/components/common/batch-failures';
import { useId, useMemo, useRef, useState } from 'react';
import {
  ArrowSquareOut,
  ArrowsClockwise,
  DotsThree,
  PencilSimple,
  PlugsConnected,
  Plus,
  ShieldCheck,
  Trash as Trash2,
} from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { useNavigate, useOutletContext } from 'react-router';
import type { NodeDirectory } from '@/hooks/use-node-directory';
import { agentPath, isAgentTarget, type HostNode } from '@/lib/agent-target';
import { NodeAgentDialog } from '@/components/nodes/node-agent-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { FormField } from '@/components/common/form-section';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { useConfirm } from '@/hooks/use-confirm';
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
import { formatAddress, formatTimestamp } from '@/lib/format';
import { cn } from '@/lib/utils';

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
  const confirm = useConfirm();
  const fieldId = useId();
  const saveButton = useRef<HTMLButtonElement>(null);
  const { nodes, loading, error, reload: load } = useOutletContext<NodeDirectory>();
  const [groupFilter, setGroupFilter] = useState('');
  const [open, setOpen] = useState(false);
  const [agentNode, setAgentNode] = useState<HostNode | null>(null);
  const [editing, setEditing] = useState<HostNode | null>(null);
  const [name, setName] = useState('');
  const [group, setGroup] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('22');
  const [sshUser, setSshUser] = useState('root');
  const [endpoint, setEndpoint] = useState('');
  const validPort = /^\d+$/.test(port) && Number(port) >= 1 && Number(port) <= 65535;
  const changesHost = editing?.enrolled && host.trim() !== editing.host;

  const groups = useMemo(() => {
    const set = new Set<string>();
    for (const n of nodes) {
      if (n.group) set.add(n.group);
    }
    return ['', ...Array.from(set).sort()];
  }, [nodes]);

  const activeGroup = groups.includes(groupFilter) ? groupFilter : '';
  const visibleNodes = activeGroup ? nodes.filter((n) => n.group === activeGroup) : nodes;

  function openModal(node?: HostNode) {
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
    if (!name.trim() || !host.trim() || !validPort) return;
    const payload = {
      name: name.trim(),
      group: group.trim(),
      host: host.trim(),
      port: Number(port),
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

  async function handleProbe(node: HostNode) {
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

  async function handleDelete(node: HostNode) {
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
                    aria-pressed={activeGroup === g}
                    onClick={() => setGroupFilter(g)}
                    className={cn(
                      'cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                      activeGroup === g
                        ? 'bg-primary/10 text-primary ring-1 ring-primary/25'
                        : 'text-subtle-foreground hover:bg-muted hover:text-foreground',
                    )}
                  >
                    {g || t('apps.all')}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="flex items-center gap-2">
            {nodes.length > 0 && (
              <AsyncButton variant="outline" onClick={handleProbeAll}>
                <ArrowsClockwise weight="regular" className="size-4" />
                {t('nodes.probeAll')}
              </AsyncButton>
            )}
            <Button onClick={() => openModal()}>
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
                    {error ? (
                      <div
                        role="alert"
                        className="flex flex-wrap items-center justify-center gap-2"
                      >
                        <span className="text-destructive wrap-anywhere">{error}</span>
                        <Button size="sm" variant="outline" onClick={load}>
                          {t('common.refresh')}
                        </Button>
                      </div>
                    ) : (
                      t(loading ? 'common.loading' : 'common.empty')
                    )}
                  </TableCell>
                </TableRow>
              ) : (
                visibleNodes.map((n) => (
                  <TableRow key={n.id}>
                    <TableCell className="font-medium">
                      <div className="flex flex-wrap items-center gap-2">
                        <span>{n.name}</span>
                        {n.group && (
                          <Badge variant="secondary" className="text-xs font-normal">
                            {n.group}
                          </Badge>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="tabular-nums">
                      <div className="flex items-center gap-1.5">
                        <span>{formatAddress(n.host, n.port)}</span>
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
                    <TableCell className="tabular-nums">{n.ssh_user}</TableCell>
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
                    <TableCell className="text-xs text-muted-foreground tabular-nums">
                      {n.last_seen_at ? formatTimestamp(n.last_seen_at) : '—'}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        {isAgentTarget(n) ? (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => navigate(agentPath('/', n))}
                          >
                            {t('agx.open')}
                          </Button>
                        ) : (
                          <Button variant="outline" size="sm" onClick={() => setAgentNode(n)}>
                            <ShieldCheck className="size-3.5" />
                            {t('agx.btn')}
                          </Button>
                        )}
                        <AsyncButton variant="outline" size="sm" onClick={() => handleProbe(n)}>
                          <PlugsConnected className="size-3.5" />
                          {t('nodes.probe')}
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
                            {isAgentTarget(n) && (
                              <DropdownMenuItem onSelect={() => setAgentNode(n)}>
                                <ShieldCheck className="size-4" />
                                {t('agx.btn')}
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuItem onSelect={() => openModal(n)}>
                              <PencilSimple className="size-4" />
                              {t('common.edit')}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              variant="destructive"
                              onSelect={async () => {
                                const ok = await confirm({
                                  title: t('nodes.deleteTitle', { name: n.name }),
                                  description: t('nodes.deleteDesc'),
                                  confirmText: t('common.delete'),
                                  destructive: true,
                                });
                                if (!ok) return;
                                await handleDelete(n);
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
          <form
            onSubmit={(event) => {
              event.preventDefault();
              saveButton.current?.click();
            }}
          >
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
              <FormField label={t('common.name')} htmlFor={`${fieldId}-name`} required>
                <Input
                  id={`${fieldId}-name`}
                  autoFocus
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t('nodes.namePlaceholder')}
                />
              </FormField>
              <FormField label={t('nodes.group')} htmlFor={`${fieldId}-group`}>
                <Input
                  id={`${fieldId}-group`}
                  value={group}
                  onChange={(e) => setGroup(e.target.value)}
                  placeholder={t('nodes.groupPlaceholder')}
                />
              </FormField>
            </div>
            <div className="grid grid-cols-12 gap-3.5">
              <FormField
                label={t('nodes.host')}
                htmlFor={`${fieldId}-host`}
                required
                className="col-span-12 sm:col-span-6"
              >
                <Input
                  id={`${fieldId}-host`}
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  placeholder="10.0.0.10"
                  className="font-mono"
                />
              </FormField>
              <FormField
                label={t('nodes.port')}
                htmlFor={`${fieldId}-port`}
                className="col-span-6 sm:col-span-3"
              >
                <Input
                  id={`${fieldId}-port`}
                  type="number"
                  min={1}
                  max={65535}
                  aria-invalid={!validPort}
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                  placeholder="22"
                  className="font-mono"
                />
              </FormField>
              <FormField
                label={t('nodes.sshUser')}
                htmlFor={`${fieldId}-user`}
                className="col-span-6 sm:col-span-3"
              >
                <Input
                  id={`${fieldId}-user`}
                  value={sshUser}
                  onChange={(e) => setSshUser(e.target.value)}
                  placeholder="root"
                  className="font-mono"
                />
              </FormField>
            </div>
            <FormField label={t('nodes.endpoint')} htmlFor={`${fieldId}-endpoint`}>
              <Input
                id={`${fieldId}-endpoint`}
                type="url"
                value={endpoint}
                onChange={(e) => setEndpoint(e.target.value)}
                placeholder={t('nodes.endpointPlaceholder')}
                className="font-mono"
              />
            </FormField>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              {t('common.cancel')}
            </Button>
            <AsyncButton
              ref={saveButton}
              onClick={handleSave}
              disabled={!name.trim() || !host.trim() || !validPort}
              confirm={
                changesHost
                  ? {
                      title: t('nodes.edit') + ' · ' + editing.name,
                      description: t('agx.hostChange') + '\n' + editing.host + ' → ' + host.trim(),
                      destructive: true,
                      confirmText: t('common.save'),
                    }
                  : undefined
              }
            >
              {editing ? t('common.save') : t('common.create')}
            </AsyncButton>
          </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {agentNode && (
        <NodeAgentDialog node={agentNode} onClose={() => setAgentNode(null)} onUpdated={load} />
      )}
    </>
  );
}
