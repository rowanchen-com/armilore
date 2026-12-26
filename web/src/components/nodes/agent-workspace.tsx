import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { Folder, File, ArrowUp, ArrowsClockwise } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { type AgentTarget, agentCall, agentPath } from '@/lib/agent-target';
import { errorMessage } from '@/lib/api';
import { formatBytes, formatPercent, formatTimestamp, formatUptime } from '@/lib/format';
import { useI18n } from '@/hooks/use-i18n';
import { Button } from '@/components/ui/button';
import { AsyncButton } from '@/components/async-button';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { AgentFirewall, type ManagedRules } from './agent-firewall';
import { AgentFileDialog, type FileSelection } from './agent-file-dialog';
import { TerminalWorkspace } from '@/pages/terminal-page';
import { DockerWorkspace } from '@/pages/containers-page';

interface Props {
  node: AgentTarget;
  lock: (busy: boolean) => void;
}
type Snapshot<T> = { key: string; value?: T; error?: string; stamp: number };

function useReport<T>(
  node: AgentTarget,
  method: string,
  params: Record<string, unknown>,
  interval = 0,
) {
  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState<Snapshot<T>>();
  const payload = JSON.stringify(params);
  const key = [node.id, node.binding, method, payload, revision].join('|');
  const { id, binding, name, agent_ready } = node;
  useEffect(() => {
    let live = true;
    let timer: number | undefined;
    async function read() {
      if (!document.hidden || !interval || timer === undefined) {
        try {
          const value = await agentCall<T>(
            { id, binding, name, agent_ready },
            method,
            JSON.parse(payload),
          );
          if (live) setSnapshot({ key, value, stamp: Date.now() });
        } catch (e) {
          if (live) setSnapshot({ key, error: errorMessage(e), stamp: Date.now() });
        }
      }
      if (live && interval) timer = window.setTimeout(read, interval);
    }
    void read();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [key, id, binding, name, agent_ready, method, payload, interval]);
  const current = snapshot?.key === key ? snapshot : undefined;
  return {
    data: current?.value,
    error: current?.error,
    stamp: current?.stamp,
    reload: () => setRevision((r) => r + 1),
  };
}

function Status({ report }: { report: { error?: string; stamp?: number; reload: () => void } }) {
  const { t } = useI18n();
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      {report.error ? (
        <span role="alert" className="max-w-lg break-all text-destructive">
          {report.error}
        </span>
      ) : report.stamp ? (
        formatTimestamp(Math.floor(report.stamp / 1000))
      ) : (
        t('common.loading')
      )}
      <Button
        size="icon-sm"
        variant="ghost"
        onClick={report.reload}
        disabled={!report.stamp}
        aria-label={t('common.refresh')}
      >
        <ArrowsClockwise />
      </Button>
    </div>
  );
}

interface Telemetry {
  hostname: string;
  os: string;
  kernel: string;
  arch: string;
  uptime: number;
  cpu_cores: number;
  cpu_usage: number;
  memory_total: number;
  memory_used: number;
  load1: number;
  load5: number;
  load15: number;
  disks: { mount: string; used: number; total: number; percent: number }[];
}

function Overview({ node }: { node: AgentTarget }) {
  const { t } = useI18n();
  const report = useReport<Telemetry>(node, 'telemetry', {}, 5000);
  const data = report.data;
  return (
    <Card>
      <CardHeader className="flex-wrap gap-2">
        <CardTitle>
          {t('dash.hostStatus')} · {node.name}
        </CardTitle>
        <Status report={report} />
      </CardHeader>
      {data && (
        <CardContent className="space-y-5">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {[
              [
                t('dash.cpu'),
                formatPercent(data.cpu_usage),
                data.cpu_cores + ' ' + t('dash.cores'),
              ],
              [
                t('dash.memory'),
                formatPercent((100 * data.memory_used) / Math.max(1, data.memory_total)),
                formatBytes(data.memory_used) + ' / ' + formatBytes(data.memory_total),
              ],
              [
                t('dash.load'),
                [data.load1, data.load5, data.load15].join(' · '),
                [t('dash.detail.load1'), t('dash.detail.load5'), t('dash.detail.load15')].join(
                  ' / ',
                ),
              ],
            ].map(([title, value, caption]) => (
              <div key={title} className="space-y-1 rounded-lg border px-4 py-3">
                <div className="text-xs text-muted-foreground">{title}</div>
                <div className="text-xl font-semibold tabular-nums">{value}</div>
                <p className="text-xs text-muted-foreground">{caption}</p>
              </div>
            ))}
          </div>
          <dl className="grid grid-cols-2 gap-4 md:grid-cols-5">
            {[
              [t('dash.hostname'), data.hostname],
              [t('dash.os'), data.os],
              [t('dash.kernel'), data.kernel],
              [t('dash.arch'), data.arch],
              [t('dash.uptime'), formatUptime(data.uptime, t)],
            ].map(([k, v]) => (
              <div key={k}>
                <dt className="text-xs text-muted-foreground">{k}</dt>
                <dd className="mt-1 text-sm break-all">{v}</dd>
              </div>
            ))}
          </dl>
          {data.disks.map((disk, i) => (
            <div key={disk.mount + i} className="space-y-1.5">
              <div className="flex justify-between gap-2 text-xs">
                <span className="font-mono break-all">{disk.mount}</span>
                <span className="shrink-0 tabular-nums">
                  {formatBytes(disk.used)} / {formatBytes(disk.total)} ·{' '}
                  {formatPercent(disk.percent)}
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary"
                  style={{ width: Math.min(disk.percent, 100) + '%' }}
                />
              </div>
            </div>
          ))}
        </CardContent>
      )}
    </Card>
  );
}

type Entry = { name: string; is_dir: boolean; symlink?: boolean; size: number; modified?: number };
function Directory({ node, lock }: Props) {
  const [selection, setSelection] = useState<FileSelection>();
  useEffect(() => {
    lock(!!selection);
    return () => lock(false);
  }, [selection, lock]);
  const { t } = useI18n();
  const [path, setPath] = useState('/');
  const [input, setInput] = useState('/');
  const [offset, setOffset] = useState(0);
  const report = useReport<{
    entries: Entry[];
    path: string;
    more?: boolean;
    editable?: boolean;
    sites_dir?: string;
  }>(node, 'files.list', {
    path,
    offset,
  });
  const data = report.data;
  const here = data?.path ?? path;
  function open(next: string) {
    setPath(next);
    setInput(next);
    setOffset(0);
  }
  return (
    <Card>
      <CardHeader className="flex-wrap gap-2">
        <CardTitle>
          {node.name} · {t('agx.directory')}
        </CardTitle>
        <Status report={report} />
      </CardHeader>
      <CardContent className="space-y-3">
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            open(input);
          }}
        >
          <Button
            type="button"
            variant="outline"
            size="icon"
            disabled={here === '/'}
            aria-label={t('agx.parent')}
            onClick={() => open(here.slice(0, here.lastIndexOf('/')) || '/')}
          >
            <ArrowUp />
          </Button>
          <Input
            className="font-mono"
            required
            value={input}
            onChange={(e) => setInput(e.target.value)}
            aria-label={t('agx.directory')}
          />
          <Button type="submit">{t('agx.open')}</Button>
        </form>
        {data?.sites_dir && (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => open(data.sites_dir!)}>
              {t('agx.sites')}
            </Button>
            {data.editable && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setSelection({ kind: 'create', path: here })}
                >
                  {t('fs.create')}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setSelection({ kind: 'mkdir', path: here })}
                >
                  {t('fs.mkdir')}
                </Button>
              </>
            )}
            <span className="text-xs text-muted-foreground">
              {t('agx.editLimit', { path: data.sites_dir })}
            </span>
          </div>
        )}
        {selection && (
          <AgentFileDialog
            node={node}
            selection={selection}
            close={() => setSelection(undefined)}
            done={() => {
              setSelection(undefined);
              report.reload();
            }}
          />
        )}
        {data && (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('common.name')}</TableHead>
                  <TableHead>{t('fs.size')}</TableHead>
                  <TableHead>{t('agx.modified')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.entries.map((file) => (
                  <TableRow key={file.name}>
                    <TableCell>
                      {file.is_dir ? (
                        <button
                          type="button"
                          className="flex items-center gap-2 text-primary hover:underline"
                          onClick={() => open((here === '/' ? '' : here) + '/' + file.name)}
                        >
                          <Folder />
                          {file.name}
                        </button>
                      ) : data.editable && !file.symlink && file.size <= 524288 ? (
                        <button
                          type="button"
                          className="flex items-center gap-2 text-primary hover:underline"
                          onClick={() =>
                            setSelection({ kind: 'edit', path: here + '/' + file.name })
                          }
                        >
                          <File />
                          {file.name}
                        </button>
                      ) : (
                        <span className="flex items-center gap-2">
                          <File />
                          {file.name}
                          {file.symlink ? ' ↗' : ''}
                        </span>
                      )}
                    </TableCell>
                    <TableCell>{file.is_dir ? '—' : formatBytes(file.size)}</TableCell>
                    <TableCell>{formatTimestamp(file.modified)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {!data.entries.length && (
              <p className="py-6 text-center text-sm text-muted-foreground">{t('common.empty')}</p>
            )}
            {(offset > 0 || data.more) && (
              <div className="flex justify-end gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!offset}
                  onClick={() => setOffset(offset - 200)}
                >
                  ←
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!data.more}
                  onClick={() => setOffset(offset + 200)}
                >
                  →
                </Button>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function Services({ node, lock }: Props) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    lock(busy);
    return () => lock(false);
  }, [busy, lock]);
  const report = useReport<{ services: { unit: string; status: string; description?: string }[] }>(
    node,
    'services.scan',
    {},
  );
  const services = report.data?.services.filter((s) =>
    [s.unit, s.description].join(' ').toLowerCase().includes(filter.trim().toLowerCase()),
  );
  return (
    <Card>
      <CardHeader className="flex-wrap gap-2">
        <CardTitle>{node.name} · systemd</CardTitle>
        <Status report={report} />
      </CardHeader>
      <CardContent className="space-y-3">
        <Input
          type="search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder={t('agx.filterService')}
        />
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('common.name')}</TableHead>
              <TableHead>{t('common.status')}</TableHead>
              <TableHead className="text-right">{t('common.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {services?.map((service) => (
              <TableRow key={service.unit}>
                <TableCell>
                  <div className="font-mono text-xs">{service.unit}</div>
                  <div className="text-xs text-muted-foreground">{service.description}</div>
                </TableCell>
                <TableCell>
                  <Badge variant={service.status === 'active' ? 'success' : 'secondary'} dot>
                    {service.status}
                  </Badge>
                </TableCell>
                <TableCell>
                  <div className="flex justify-end gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        navigate(
                          agentPath('/logs', node) + '&unit=' + encodeURIComponent(service.unit),
                        )
                      }
                    >
                      {t('web.logs')}
                    </Button>
                    {(['start', 'restart', 'stop'] as const)
                      .filter((action) =>
                        service.status === 'active' ? action !== 'start' : action === 'start',
                      )
                      .map((action) => (
                        <AsyncButton
                          key={action}
                          variant="outline"
                          size="sm"
                          disabled={busy}
                          confirm={{
                            title: node.name + ' · ' + t(`sysx.${action}`),
                            description: service.unit,
                            destructive: action !== 'start',
                          }}
                          onClick={async () => {
                            setBusy(true);
                            try {
                              const r = await agentCall<{ ok: boolean; stderr: string }>(
                                node,
                                'service.control',
                                { unit: service.unit, action },
                                false,
                              );
                              if (!r.ok) throw new Error(r.stderr || t('common.failed'));
                              toast.success(node.name + ' · ' + t('common.success'));
                            } catch (e) {
                              toast.error(errorMessage(e));
                            } finally {
                              setBusy(false);
                              report.reload();
                            }
                          }}
                        >
                          {t(`sysx.${action}`)}
                        </AsyncButton>
                      ))}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {services?.length === 0 && (
          <p className="text-center text-sm text-muted-foreground">{t('common.empty')}</p>
        )}
      </CardContent>
    </Card>
  );
}

function Journal({ node }: { node: AgentTarget }) {
  const { t } = useI18n();
  const initial = new URLSearchParams(useLocation().search).get('unit') || 'armilore';
  const [unit, setUnit] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [live, setLive] = useState(false);
  const report = useReport<{ lines: string[] }>(
    node,
    'logs.tail',
    { unit, lines: 200 },
    live ? 5000 : 0,
  );
  return (
    <Card>
      <CardHeader className="flex-wrap gap-2">
        <CardTitle>
          {node.name} · {unit}
        </CardTitle>
        <Status report={report} />
      </CardHeader>
      <CardContent className="space-y-3">
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setUnit(draft.trim());
          }}
        >
          <Input
            aria-label="systemd unit"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            className="font-mono"
            required
          />
          <Button type="submit" disabled={!draft.trim()}>
            {t('agx.open')}
          </Button>
          <Button
            type="button"
            variant={live ? 'default' : 'outline'}
            aria-pressed={live}
            onClick={() => setLive(!live)}
          >
            {t('dash.realtime')}
          </Button>
        </form>
        {report.data && (
          <pre className="max-h-[65vh] overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs break-all whitespace-pre-wrap">
            {report.data.lines.join('\n') || t('common.empty')}
          </pre>
        )}
      </CardContent>
    </Card>
  );
}

function Firewall({ node, lock }: Props) {
  const { t } = useI18n();
  const report = useReport<{
    managed?: ManagedRules;
    ledger_error?: string;
    reports: { tool: string; ok: boolean; output: string }[];
  }>(node, 'firewall.status', {});
  return (
    <Card>
      <CardHeader className="flex-wrap gap-2">
        <CardTitle>
          {node.name} · {t('agx.rules')}
        </CardTitle>
        <Status report={report} />
      </CardHeader>
      <CardContent className="space-y-2">
        {report.data?.ledger_error && (
          <p role="alert" className="text-sm text-destructive">
            {report.data.ledger_error}
          </p>
        )}
        {report.data?.managed && (
          <AgentFirewall
            node={node}
            data={report.data.managed}
            lock={lock}
            reload={report.reload}
          />
        )}
        {report.data?.reports.map((item) => (
          <details key={item.tool} className="rounded-md border px-3 py-2">
            <summary className="cursor-pointer text-sm">
              {item.tool}{' '}
              <Badge variant={item.ok ? 'success' : 'secondary'}>
                {t(item.ok ? 'common.success' : 'common.failed')}
              </Badge>
            </summary>
            <pre className="mt-2 max-h-96 overflow-auto font-mono text-xs break-all whitespace-pre-wrap">
              {item.output || t('common.empty')}
            </pre>
          </details>
        ))}
      </CardContent>
    </Card>
  );
}

function RemoteTerminal({ node }: Props) {
  const { t } = useI18n();
  const report = useReport<{ terminal?: boolean }>(node, 'ping', {});
  const [open, setOpen] = useState(false);
  if (open) return <TerminalWorkspace node={node} />;
  return (
    <Card>
      <CardHeader className="flex-wrap gap-2">
        <CardTitle>
          {node.name} · {t('nav.terminal')}
        </CardTitle>
        <Status report={report} />
      </CardHeader>
      <CardContent className="space-y-3">
        {report.data && (
          <p className="text-sm text-muted-foreground">
            {t(report.data.terminal ? 'agx.terminalScope' : 'agx.terminalDisabled')}
          </p>
        )}
        {report.data?.terminal && (
          <Button onClick={() => setOpen(true)}>{t('agx.connectTerminal')}</Button>
        )}
      </CardContent>
    </Card>
  );
}

export default function AgentWorkspace({ node, lock }: Props) {
  const { t } = useI18n();
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  switch (pathname.replace(/\/$/, '')) {
    case '':
    case '/monitor':
      return <Overview node={node} />;
    case '/terminal':
      return <RemoteTerminal node={node} lock={lock} />;
    case '/containers':
      return <DockerWorkspace node={node} lock={lock} />;
    case '/files':
      return <Directory node={node} lock={lock} />;
    case '/system':
      return <Services node={node} lock={lock} />;
    case '/firewall':
      return <Firewall node={node} lock={lock} />;
    case '/logs':
      return <Journal node={node} key={search} />;
    default:
      return (
        <Card>
          <CardHeader>
            <CardTitle>{node.name}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm">{t('agx.localOnly')}</p>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => navigate(agentPath('/', node))}>
                {t('nav.dashboard')}
              </Button>
              <Button onClick={() => navigate(pathname)}>{t('agx.returnLocal')}</Button>
            </div>
          </CardContent>
        </Card>
      );
  }
}
