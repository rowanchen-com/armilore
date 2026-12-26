import { useEffect, useState, useRef } from 'react';
import { useNavigate } from 'react-router';
import {
  Package as Boxes,
  Database,
  GearSix,
  Stack as Layers3,
  ShareNetwork as Network,
  Plus,
  ArrowsClockwise as RefreshCw,
  DotsThree as Ellipsis,
} from '@phosphor-icons/react';
import { toast } from 'sonner';
import { DockerIcon as Container } from '@/components/docker-icon';
import { RegistryDialog } from '@/components/containers/registry-dialog';
import { DockerOverview } from '@/components/containers/docker-overview';
import { ComposeTemplatesDialog } from '@/components/containers/compose-templates-dialog';
import { ContainerExecDialog } from '@/components/containers/container-exec-dialog';
import { DaemonConfigDialog } from '@/components/containers/daemon-config-dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuItem,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import {
  Table,
  TableHeader,
  TableHead,
  TableRow,
  TableBody,
  TableCell,
} from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import type { MessageKey } from '@/lib/i18n';
import { agentCall, type AgentTarget } from '@/lib/agent-target';
import { DockerDetail, DockerEditor } from './docker-dialogs';
import { formTitles, type Editor, type Operation, type Detail } from '@/lib/docker';

const resources = ['containers', 'compose', 'images', 'networks', 'volumes'] as const;
type Resource = (typeof resources)[number];
const icons = {
  containers: Container,
  images: Layers3,
  networks: Network,
  volumes: Database,
  compose: Boxes,
};
const createActions = {
  containers: 'container.create',
  images: 'image.pull',
  networks: 'network.create',
  volumes: 'volume.create',
  compose: 'compose.save',
} as const;
type Row = Partial<
  Record<
    | 'ID'
    | 'Names'
    | 'Name'
    | 'Image'
    | 'Ports'
    | 'State'
    | 'Status'
    | 'Networks'
    | 'Repository'
    | 'Tag'
    | 'Size'
    | 'CreatedAt'
    | 'Driver'
    | 'Scope'
    | 'Mountpoint'
    | 'ConfigFiles',
    string
  >
> & { Managed?: boolean; Deployed?: boolean };
type Result = {
  can_setup?: boolean;
  terminal?: boolean;
  available: boolean;
  writable: boolean;
  error?: string;
} & Partial<Record<Resource, Row[]>>;
type Task = { id: number; status: string; output?: string };
type Command = { label: string; run: () => void; danger?: boolean };

function imageName(row: Row) {
  return row.Repository && row.Repository !== '<none>' && row.Tag && row.Tag !== '<none>'
    ? row.Repository + ':' + row.Tag
    : row.ID || '';
}
function proxyPorts(ports: string) {
  return [
    ...new Set(
      [...ports.matchAll(/(?:^|,\s*)(?:127\.0\.0\.1|0\.0\.0\.0):(\d+)->\d+\/tcp/g)].map(
        (m) => m[1],
      ),
    ),
  ];
}

function useDockerTask(reload: () => void, node?: AgentTarget) {
  const { t } = useI18n();
  const [task, setTask] = useState<Task>();
  const [pending, setPending] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function submit(req: Operation) {
    if (pending) return false;
    setPending(true);
    let queued: Task | undefined;
    try {
      if (node && !req.action.startsWith('compose.')) throw new Error(t('agx.localOnly'));
      queued = node
        ? await agentCall<Task>(node, 'docker.compose', req, false)
        : await api.post<Task>('/containers/action', req);
      setTask(queued);
      let state = queued;
      while (state.status === 'running') {
        await new Promise((resolve) => window.setTimeout(resolve, 1300));
        if (!mounted.current) return false;
        state = await api.get<Task>('/tasks/' + state.id, true);
        setTask(state);
      }
      if (state.status !== 'success') {
        toast.error(state.output || t('common.failed'));
        return false;
      }
      toast.success(t('common.success'));
      return true;
    } catch (err) {
      const msg = errorMessage(err);
      if (queued) setTask({ ...queued, status: 'unknown', output: msg });
      toast.error(msg);
      return false;
    } finally {
      setPending(false);
      reload();
    }
  }

  return { task, setTask, pending, submit };
}

export function ContainersPage() {
  return <DockerWorkspace />;
}

export function DockerWorkspace({
  node,
  lock,
}: {
  node?: AgentTarget;
  lock?: (busy: boolean) => void;
}) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const [tab, setTab] = useState<Resource>('containers');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [snapshot, setSnapshot] = useState<{ kind: Resource; result: Result; refresh: number }>();
  const loading = snapshot?.kind !== tab || snapshot.refresh !== refresh;
  const [editor, setEditor] = useState<Editor>();
  const [detail, setDetail] = useState<Detail>();
  const [execTarget, setExecTarget] = useState<{ target: string; name: string } | null>(null);
  const [registries, setRegistries] = useState(false);
  const [checked, setChecked] = useState<string[]>([]);
  const [daemonOpen, setDaemonOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [page, setPage] = useState(0);
  const result = snapshot?.kind === tab ? snapshot.result : undefined;
  const rows = result?.[tab] || [];
  const filtered = rows.filter(
    (row) =>
      (!filter ||
        (filter === 'stopped'
          ? ['exited', 'created', 'dead'].includes(row.State ?? '')
          : row.State === filter)) &&
      Object.values(row).join(' ').toLowerCase().includes(query.trim().toLowerCase()),
  );
  const last = Math.max(0, Math.ceil(filtered.length / 25) - 1);
  const current = Math.min(page, last);
  const visible = filtered.slice(current * 25, current * 25 + 25);
  function reload() {
    setChecked([]);
    setRefresh((n) => n + 1);
  }
  function switchResource(kind: Resource, state = '') {
    setTab(kind);
    setQuery('');
    setFilter(state);
    setPage(0);
    setChecked([]);
  }
  const selectable = !node && tab === 'containers' && result?.writable;
  const selected = visible.filter((row) => row.ID && checked.includes(row.ID));
  const pageIds = visible.flatMap((row) => (row.ID ? [row.ID] : []));

  useEffect(() => {
    let alive = true;
    const request = node
      ? agentCall<{
          available: boolean;
          items: Row[];
          error?: string;
          compose_manage?: boolean;
          terminal?: boolean;
        }>(node, 'docker.list', {
          kind: tab,
        }).then((data): Result => ({
          available: data.available,
          terminal: data.terminal,
          writable:
            data.available &&
            (['containers', 'networks', 'volumes'].includes(tab) ||
              (tab === 'compose' && !!data.compose_manage)),
          error: data.error,
          [tab]: data.items,
        }))
      : api.get<Result>('/containers?kind=' + tab, true);
    request
      .then((res) => {
        if (alive) setSnapshot({ kind: tab, result: res, refresh });
      })
      .catch((err: unknown) => {
        if (alive)
          setSnapshot({
            kind: tab,
            refresh,
            result: { available: false, writable: false, error: errorMessage(err) },
          });
      });
    return () => {
      alive = false;
    };
  }, [tab, refresh, node]);

  const { task, setTask, submit, pending: localBusy } = useDockerTask(reload, node);
  const [remoteBusy, setRemoteBusy] = useState(false);
  const pending = localBusy || remoteBusy;
  useEffect(() => {
    lock?.(pending);
    return () => lock?.(false);
  }, [lock, pending]);

  function eligible(action: 'start' | 'stop' | 'restart') {
    return selected.filter((row) =>
      action === 'start'
        ? row.State === 'created' || row.State === 'exited'
        : row.State === 'running',
    );
  }

  async function batch(action: 'start' | 'stop' | 'restart') {
    const title = t(`containers.${action}`);
    const items = eligible(action);
    if (
      !items.length ||
      !(await confirm({
        title,
        description: items.map((item) => item.Names).join(', '),
        destructive: action !== 'start',
      }))
    )
      return;
    await submit({
      action: 'batch.' + action,
      confirm: 'batch.' + action,
      target: 'containers',
      targets: items.map((item) => item.ID),
    });
  }

  function actions(row: Row, name: string): Command[] {
    const list: Command[] = [];
    const id = tab === 'containers' ? row.ID || name : name;
    const show = (kind: Detail['kind']) =>
      list.push({
        label: t(
          kind === 'logs' || kind === 'compose_logs'
            ? 'containers.logs'
            : kind === 'stats'
              ? 'containers.stats'
              : 'containers.inspect',
        ),
        run: () => setDetail({ kind, name, target: id }),
      });
    const edit = (action: Editor['action'], label: MessageKey = formTitles[action]) =>
      list.push({ label: t(label), run: () => setEditor({ action, target: id }) });
    const op = (action: string, key: MessageKey, ask = true) => {
      const danger =
        action.endsWith('.remove') || action === 'compose.down' || action === 'image.push';
      const label = t(key);
      list.push({
        label,
        danger,
        run: async () => {
          if (
            ask &&
            !(await confirm({
              title: (node ? node.name + ' · ' : '') + label + ' · ' + name,
              description:
                action === 'image.push'
                  ? t('dk.pushHint')
                  : action === 'compose.down'
                    ? t('containers.downWarning')
                    : danger
                      ? t('containers.removeWarning')
                      : action === 'compose.up'
                        ? t('containers.trusted')
                        : undefined,
              destructive: danger,
              typeToConfirm: danger ? name : undefined,
              confirmText: label,
            }))
          )
            return;
          if (node && tab !== 'compose') {
            if (!['start', 'stop', 'restart'].includes(action) || tab !== 'containers') return;
            setRemoteBusy(true);
            try {
              await agentCall(node, 'docker.action', { action, target: id }, false);
              toast.success(node.name + ' · ' + t('common.success'));
            } catch (e) {
              toast.error(errorMessage(e));
            } finally {
              setRemoteBusy(false);
              reload();
            }
            return;
          }
          await submit({ action, target: id, confirm: danger ? id : '' });
        },
      });
    };
    if (node && tab !== 'compose') {
      if (tab === 'networks') show('network');
      if (tab === 'volumes') show('volume');
      if (tab === 'containers') {
        show('logs');
        show('inspect');
        if (row.State === 'running') {
          if (result?.terminal)
            list.push({
              label: t('dk.execTerminal'),
              run: () => setExecTarget({ target: id, name: node.name + ' · ' + name }),
            });
          show('stats');
          op('stop', 'containers.stop');
          op('restart', 'containers.restart');
        } else if (['created', 'exited'].includes(row.State || '')) op('start', 'containers.start');
      }
      return list;
    }
    if (tab === 'containers') {
      const running = row.State === 'running';
      const paused = row.State === 'paused';
      if (running) op('stop', 'containers.stop');
      else if (paused) op('unpause', 'containers.unpause', false);
      else if (['created', 'exited'].includes(row.State || ''))
        op('start', 'containers.start', false);
      show('logs');
      show('inspect');
      if (running) {
        list.push({
          label: t('dk.execTerminal'),
          run: () => setExecTarget({ target: id, name }),
        });
        show('stats');
        for (const port of proxyPorts(row.Ports || '')) {
          list.push({
            label: t('containers.proxy') + ' · ' + port,
            run: () => navigate('/websites?proxyPort=' + port),
          });
        }
        op('restart', 'containers.restart');
        op('pause', 'containers.pause');
      }
      edit('update');
      edit('rename');
      if (!paused && !running) op('container.remove', 'common.delete');
    } else if (tab === 'images') {
      list.push({
        label: t('containers.use'),
        run: () => setEditor({ action: 'container.create', value: name }),
      });
      show('image');
      edit('image.tag');
      if (name !== row.ID && name.includes('/') && !name.includes('@')) op('image.push', 'dk.push');
      if (name !== row.ID) op('image.pull', 'containers.pull', false);
      op('image.remove', 'common.delete');
    } else if (tab === 'networks') {
      show('network');
      if (!['none', 'host'].includes(name)) {
        edit('network.connect');
        edit('network.disconnect');
      }
      if (!['bridge', 'none', 'host'].includes(name)) op('network.remove', 'common.delete');
    } else if (tab === 'volumes') {
      show('volume');
      op('volume.remove', 'common.delete');
    } else if (row.Managed) {
      if (row.Deployed) show('compose_logs');
      op('compose.up', 'containers.up');
      edit('compose.save', 'common.edit');
      op('compose.pull', 'containers.pull', false);
      if (row.Deployed) {
        op('compose.stop', 'containers.stop');
        op('compose.restart', 'containers.restart');
        op('compose.down', 'containers.down');
      } else op('compose.remove', 'common.delete');
    } else if (tab === 'compose' && row.Deployed) {
      show('compose_logs');
    }
    return list;
  }

  const columns: Record<Resource, MessageKey[]> = {
    containers: [
      'common.name',
      'common.status',
      'containers.image',
      'containers.ports',
      'containers.networks',
    ],
    images: ['containers.image', 'containers.size', 'common.created'],
    networks: ['common.name', 'containers.driver', 'containers.scope', 'common.created'],
    volumes: ['common.name', 'containers.driver', 'containers.mountpoint'],
    compose: ['containers.project', 'common.status', 'containers.config'],
  };
  const action = createActions[tab];
  return (
    <div className="space-y-grid">
      {!node && <DockerOverview revision={refresh} onFilter={switchResource} />}
      <Card>
        <CardHeader className="flex-wrap">
          <Tabs
            className="min-w-0 overflow-x-auto"
            value={tab}
            onValueChange={(v) => switchResource(v as Resource)}
          >
            <TabsList>
              {resources.map((kind) => {
                const Icon = icons[kind];
                return (
                  <TabsTrigger key={kind} value={kind}>
                    <Icon />
                    {t(`containers.${kind}`)}
                  </TabsTrigger>
                );
              })}
            </TabsList>
          </Tabs>
          <div className="flex flex-wrap items-center gap-2">
            {node && <Badge variant="outline">{node.name}</Badge>}
            {result && (
              <Badge variant={result.available ? 'success' : 'secondary'}>
                {result.available ? t('containers.dockerReady') : t('containers.dockerUnavailable')}
              </Badge>
            )}
            {!node && (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!result?.writable || pending}
                  onClick={() => setRegistries(true)}
                >
                  {t('dk.registry')}
                </Button>
                <Button variant="outline" size="sm" onClick={() => setTemplatesOpen(true)}>
                  <Boxes className="size-3.5" />
                  {t('dk.templates')}
                </Button>
                <Button variant="outline" size="sm" onClick={() => setDaemonOpen(true)}>
                  <GearSix className="size-3.5" />
                  {t('dk.daemonConfig')}
                </Button>
              </>
            )}
            <Button
              variant="outline"
              size="icon"
              title={t('common.refresh')}
              aria-label={t('common.refresh')}
              disabled={loading}
              onClick={reload}
            >
              <RefreshCw weight="regular" className={loading ? 'animate-spin' : ''} />
            </Button>
            {(!node || (tab === 'compose' && result?.writable)) && (
              <Button disabled={!result?.writable || pending} onClick={() => setEditor({ action })}>
                <Plus weight="bold" />
                {t(formTitles[action])}
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {task && (
            <div
              className="flex flex-wrap items-center gap-2 border-y bg-muted/40 px-card py-2 text-xs"
              role="status"
            >
              <Button variant="link" size="xs" onClick={() => navigate('/tasks')}>
                {t('containers.task')} #{task.id}
              </Button>
              <Badge
                variant={
                  task.status === 'success'
                    ? 'success'
                    : task.status === 'running'
                      ? 'secondary'
                      : 'warning'
                }
              >
                {task.status === 'success'
                  ? t('common.success')
                  : task.status === 'running'
                    ? t('common.running')
                    : task.status === 'unknown'
                      ? t('common.unknownError')
                      : t('common.failed')}
              </Badge>
              {task.status !== 'running' && (
                <Button
                  className="ml-auto"
                  variant="ghost"
                  size="xs"
                  onClick={() => setTask(undefined)}
                >
                  {t('common.close')}
                </Button>
              )}
              {task.output && task.status !== 'running' && (
                <pre className="max-h-28 w-full overflow-auto break-all whitespace-pre-wrap text-muted-foreground">
                  {task.output}
                </pre>
              )}
            </div>
          )}
          {!result ? (
            <p className="p-10 text-center text-sm text-muted-foreground">{t('common.loading')}</p>
          ) : !result.available ? (
            <div className="grid justify-items-center gap-4 px-card py-12">
              <Container className="size-9 text-muted-foreground" />
              <p role="alert" className="max-w-xl text-center text-sm break-all">
                {result.error || t('containers.dockerUnavailable')}
              </p>
              <div className="flex gap-2">
                <Button variant="outline" onClick={reload}>
                  {t('containers.retry')}
                </Button>
                {!node && result.can_setup && (
                  <Button
                    disabled={pending}
                    onClick={async () => {
                      if (await confirm({ title: t('dk.setup'), description: t('dk.setupHint') })) {
                        await submit({
                          action: 'docker.setup',
                          target: 'docker',
                          confirm: 'docker',
                        });
                      }
                    }}
                  >
                    {t('dk.setup')}
                  </Button>
                )}
              </div>
            </div>
          ) : (
            <>
              {!result.writable && (
                <p className="px-card text-xs text-muted-foreground">{t('containers.readOnly')}</p>
              )}
              <div className="flex flex-wrap items-center gap-2 px-card py-3">
                <Input
                  type="search"
                  className="max-w-xs"
                  placeholder={t('containers.filter')}
                  value={query}
                  onChange={(e) => {
                    setChecked([]);
                    setQuery(e.target.value);
                    setPage(0);
                  }}
                />
                {tab === 'containers' && (
                  <NativeSelect
                    wrapperClassName="w-fit"
                    value={filter}
                    onChange={(e) => {
                      setChecked([]);
                      setFilter(e.target.value);
                      setPage(0);
                    }}
                  >
                    <NativeSelectOption value="">{t('containers.all')}</NativeSelectOption>
                    {[
                      ...new Set(
                        [filter, ...rows.map((r) => r.State)]
                          .filter(Boolean)
                          .map((state) =>
                            ['created', 'exited', 'dead'].includes(state ?? '') ? 'stopped' : state,
                          ),
                      ),
                    ].map((s) => (
                      <NativeSelectOption key={s} value={s}>
                        {s === 'running'
                          ? t('common.running')
                          : s === 'paused'
                            ? t('dk.paused')
                            : s === 'stopped'
                              ? t('common.stopped')
                              : s}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                )}
                {selectable && selected.length > 0 && (
                  <>
                    <span className="text-sm text-muted-foreground">
                      {t('dk.batch', { count: selected.length })}
                    </span>
                    {(['start', 'stop', 'restart'] as const).map((action) => (
                      <Button
                        size="sm"
                        variant="outline"
                        key={action}
                        disabled={pending || !eligible(action).length}
                        onClick={() => void batch(action)}
                      >
                        {t(`containers.${action}`)} ({eligible(action).length})
                      </Button>
                    ))}
                  </>
                )}
                <span className="ml-auto text-sm text-muted-foreground tabular-nums">
                  {filtered.length} / {rows.length}
                </span>
              </div>
              <Table>
                <TableHeader>
                  <TableRow>
                    {selectable && (
                      <TableHead className="w-10">
                        <input
                          type="checkbox"
                          aria-label={t('dk.selectPage')}
                          className="size-4 cursor-pointer accent-primary"
                          disabled={!pageIds.length || pending}
                          checked={pageIds.length > 0 && selected.length === pageIds.length}
                          onChange={(e) => setChecked(e.target.checked ? pageIds : [])}
                        />
                      </TableHead>
                    )}
                    {columns[tab].map((key) => (
                      <TableHead key={key}>{t(key)}</TableHead>
                    ))}
                    <TableHead className="text-right">{t('common.actions')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {!visible.length && (
                    <TableRow>
                      <TableCell
                        colSpan={columns[tab].length + (selectable ? 2 : 1)}
                        className="py-12 text-center text-muted-foreground"
                      >
                        {t('common.empty')}
                      </TableCell>
                    </TableRow>
                  )}
                  {visible.map((row) => {
                    const name = tab === 'images' ? imageName(row) : row.Names || row.Name || '';
                    const cmds = result.writable ? actions(row, name) : [];
                    return (
                      <TableRow key={name + '-' + (row.ID || '')}>
                        {selectable && (
                          <TableCell>
                            <input
                              type="checkbox"
                              className="size-4 cursor-pointer accent-primary"
                              aria-label={name}
                              disabled={!row.ID || pending}
                              checked={checked.includes(row.ID || '')}
                              onChange={(e) => {
                                if (row.ID)
                                  setChecked(
                                    e.target.checked
                                      ? [...checked, row.ID]
                                      : checked.filter((id) => id !== row.ID),
                                  );
                              }}
                            />
                          </TableCell>
                        )}
                        <TableCell>
                          <div className="max-w-64 truncate font-medium" title={name}>
                            {name}
                          </div>
                          {row.ID && (
                            <div
                              className="font-mono text-2xs text-muted-foreground"
                              title={row.ID}
                            >
                              {row.ID.replace('sha256:', '').slice(0, 12)}
                            </div>
                          )}
                          {tab === 'compose' && (
                            <span className="text-2xs text-muted-foreground">
                              {row.Managed ? t('containers.local') : t('containers.external')}
                            </span>
                          )}
                        </TableCell>
                        {tab === 'containers' ? (
                          <>
                            <TableCell>
                              <Badge
                                variant={
                                  row.State === 'running' && !row.Status?.includes('unhealthy')
                                    ? 'success'
                                    : row.State === 'exited'
                                      ? 'secondary'
                                      : 'warning'
                                }
                              >
                                {row.Status}
                              </Badge>
                            </TableCell>
                            <TableCell
                              className="max-w-56 truncate font-mono text-xs"
                              title={row.Image}
                            >
                              {row.Image}
                            </TableCell>
                            <TableCell className="max-w-64 font-mono text-xs break-all whitespace-normal">
                              {row.Ports || '—'}
                            </TableCell>
                            <TableCell className="max-w-40 truncate" title={row.Networks}>
                              {row.Networks || '—'}
                            </TableCell>
                          </>
                        ) : tab === 'images' ? (
                          <>
                            <TableCell>{row.Size}</TableCell>
                            <TableCell>{row.CreatedAt}</TableCell>
                          </>
                        ) : tab === 'networks' ? (
                          <>
                            <TableCell>{row.Driver}</TableCell>
                            <TableCell>{row.Scope}</TableCell>
                            <TableCell>{row.CreatedAt}</TableCell>
                          </>
                        ) : tab === 'volumes' ? (
                          <>
                            <TableCell>{row.Driver}</TableCell>
                            <TableCell
                              className="max-w-96 truncate font-mono text-xs"
                              title={row.Mountpoint}
                            >
                              {row.Mountpoint}
                            </TableCell>
                          </>
                        ) : (
                          <>
                            <TableCell>
                              {row.Deployed ? row.Status : t('containers.offline')}
                            </TableCell>
                            <TableCell
                              className="max-w-96 truncate font-mono text-xs"
                              title={row.ConfigFiles}
                            >
                              {row.ConfigFiles}
                            </TableCell>
                          </>
                        )}
                        <TableCell className="text-right">
                          <div className="inline-flex items-center gap-1.5">
                            {!cmds.length
                              ? '—'
                              : cmds.slice(0, 2).map((cmd) => (
                                  <Button
                                    variant={cmd.danger ? 'ghost' : 'outline'}
                                    className={cmd.danger ? 'text-destructive' : ''}
                                    size="sm"
                                    disabled={pending}
                                    key={cmd.label}
                                    onClick={cmd.run}
                                  >
                                    {cmd.label}
                                  </Button>
                                ))}
                            {cmds.length > 2 && (
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <Button
                                    variant="ghost"
                                    disabled={pending}
                                    size="icon-sm"
                                    aria-label={t('common.menu')}
                                  >
                                    <Ellipsis weight="regular" />
                                  </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end">
                                  {cmds.slice(2).map((cmd) => (
                                    <DropdownMenuItem
                                      key={cmd.label}
                                      variant={cmd.danger ? 'destructive' : 'default'}
                                      onSelect={() => {
                                        cmd.run();
                                      }}
                                    >
                                      {cmd.label}
                                    </DropdownMenuItem>
                                  ))}
                                </DropdownMenuContent>
                              </DropdownMenu>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              {last > 0 && (
                <div className="flex items-center justify-end gap-3 border-t px-card py-3 text-xs">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!current}
                    onClick={() => {
                      setChecked([]);
                      setPage(current - 1);
                    }}
                  >
                    ‹
                  </Button>
                  {current + 1} / {last + 1}
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={current === last}
                    onClick={() => {
                      setChecked([]);
                      setPage(current + 1);
                    }}
                  >
                    ›
                  </Button>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>
      {editor && (!node || editor.action === 'compose.save') && (
        <DockerEditor
          node={node}
          editor={editor}
          submit={submit}
          close={() => setEditor(undefined)}
          busy={pending}
        />
      )}
      {detail && <DockerDetail node={node} detail={detail} close={() => setDetail(undefined)} />}
      {execTarget && (!node || result?.terminal) && (
        <ContainerExecDialog
          node={node}
          target={execTarget.target}
          name={execTarget.name}
          onClose={() => setExecTarget(null)}
        />
      )}
      {!node && (
        <>
          {registries && (
            <RegistryDialog
              close={() => setRegistries(false)}
              pull={(prefix) => {
                setRegistries(false);
                setEditor({ action: 'image.pull', value: prefix });
              }}
            />
          )}
          <DaemonConfigDialog
            open={daemonOpen}
            onClose={() => setDaemonOpen(false)}
            submitDockerOp={submit}
          />
          <ComposeTemplatesDialog
            open={templatesOpen}
            writable={Boolean(result?.writable) && !pending}
            onClose={() => setTemplatesOpen(false)}
            onSelect={(name, yaml) => {
              setTemplatesOpen(false);
              switchResource('compose');
              setEditor({ action: 'compose.save', value: name, yaml });
            }}
          />
        </>
      )}
    </div>
  );
}
