import { useCallback, useState } from 'react';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { useTablePage } from '@/hooks/use-table-page';
import { useI18n } from '@/hooks/use-i18n';
import { api } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import { TablePagination } from '@/components/common/table-pagination';
import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Dialog,
  DialogPresence,
  DialogContent,
  DialogBody,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Table,
  TableHeader,
  TableBody,
  TableHead,
  TableRow,
  TableCell,
} from '@/components/ui/table';

type Process = {
  pid: number;
  started: number;
  name: string;
  cpu: number;
  rss: number;
  can_terminate: boolean;
};
type Socket = {
  protocol: string;
  state: string;
  local: string;
  peer: string;
  owners: string;
  pids: number[];
};
type Details = { env: string[]; files: string[]; command: string[]; cwd?: string };
export function ProcessTab() {
  const { t } = useI18n();
  const [rows, setRows] = useState<Process[]>([]);
  const [connections, setConnections] = useState<{ records: Socket[]; truncated: boolean }>();
  const [filter, setFilter] = useState('');
  const [tab, setTab] = useState('process');
  const [sort, setSort] = useState<'cpu' | 'rss'>('cpu');
  const [desc, setDesc] = useState(true);
  const [detail, setDetail] = useState<{ item: Process; info: Details }>();
  const read = useCallback(async (read: PollFetcher) => {
    setRows(await read<Process[]>('/system/processes'));
    setConnections(await read<{ records: Socket[]; truncated: boolean }>('/system/connections'));
  }, []);
  const { refresh, loading, loadError } = usePolling(read, { pollMs: 5000 });
  const term = filter.trim().toLowerCase();
  const byPid = new Map(rows.map((p) => [p.pid, p]));
  const matches = rows
    .filter((p) => (p.pid + ' ' + p.name).toLowerCase().includes(term))
    .sort((a, b) => (desc ? 1 : -1) * (b[sort] - a[sort]) || a.pid - b.pid);
  const processPage = useTablePage(matches, term, 'processes');
  const networkPage = useTablePage(
    (connections?.records ?? []).filter((s) =>
      [s.protocol, s.state, s.local, s.peer, s.owners].join(' ').toLowerCase().includes(term),
    ),
    term,
    'sockets',
  );
  const procs = tab === 'process';
  const page = procs ? processPage : networkPage;
  function inspect(item: Process) {
    return (
      <AsyncButton
        size="sm"
        variant="link"
        className="px-0"
        onClick={async () => {
          const info = await api.post<Details>('/system/processes', {
            pid: item.pid,
            started: item.started,
          });
          setDetail({ item, info });
        }}
      >
        #{item.pid} · {item.name}
      </AsyncButton>
    );
  }
  return (
    <section className="rounded-xl border">
      <div className="flex flex-wrap items-center gap-2 p-card">
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList>
            <TabsTrigger value="process">{t('sysx.processes')}</TabsTrigger>
            <TabsTrigger value="network">{t('sysx.sockets')}</TabsTrigger>
          </TabsList>
        </Tabs>
        <Input
          className="max-w-80"
          aria-label={t('sysx.procSearch')}
          placeholder={t('sysx.procSearch')}
          type="search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <Button className="ml-auto" variant="outline" disabled={loading} onClick={refresh}>
          {t('common.refresh')}
        </Button>
      </div>
      {loadError && (
        <p role="alert" className="px-card text-destructive">
          {loadError}
        </p>
      )}
      {!procs && connections?.truncated && (
        <p className="px-card text-warning">{t('sysx.partial')}</p>
      )}
      {procs ? (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>PID · {t('common.name')}</TableHead>
              {(['cpu', 'rss'] as const).map((col) => (
                <TableHead
                  key={col}
                  aria-sort={sort !== col ? 'none' : desc ? 'descending' : 'ascending'}
                >
                  <button
                    onClick={() => {
                      setSort(col);
                      setDesc(col !== sort || !desc);
                    }}
                  >
                    {col === 'cpu' ? 'CPU' : t('dash.memory')}{' '}
                    {sort === col ? (desc ? '↓' : '↑') : '↕'}
                  </button>
                </TableHead>
              ))}
              <TableHead className="text-right">{t('common.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {processPage.rows.map((p) => (
              <TableRow key={p.pid}>
                <TableCell>{inspect(p)}</TableCell>
                <TableCell>{p.cpu.toFixed(1)}%</TableCell>
                <TableCell>{formatBytes(p.rss)}</TableCell>
                <TableCell className="text-right">
                  <AsyncButton
                    size="sm"
                    variant="ghost"
                    className="text-destructive"
                    disabled={!p.can_terminate}
                    confirm={{
                      title: t('mon.killTitle', { pid: p.pid, name: p.name }),
                      description: t('mon.killDesc'),
                      destructive: true,
                    }}
                    onClick={async () => {
                      await api.post('/system/processes/kill', { pid: p.pid, started: p.started });
                      refresh();
                    }}
                  >
                    {t('mon.killProcess')}
                  </AsyncButton>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('common.protocol')}</TableHead>
              <TableHead>{t('common.status')}</TableHead>
              <TableHead>{t('sysx.local')}</TableHead>
              <TableHead>{t('sysx.remote')}</TableHead>
              <TableHead>PID</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {networkPage.rows.map((s, i) => (
              <TableRow key={i}>
                <TableCell>{s.protocol}</TableCell>
                <TableCell>{s.state}</TableCell>
                <TableCell>{s.local}</TableCell>
                <TableCell>{s.peer}</TableCell>
                <TableCell>
                  {s.pids.length
                    ? s.pids.map((pid) => {
                        const p = byPid.get(pid);
                        return <div key={pid}>{p ? inspect(p) : pid}</div>;
                      })
                    : '—'}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {!page.rows.length && (
        <p className="p-card text-center text-muted-foreground">
          {t(loading ? 'common.loading' : 'common.empty')}
        </p>
      )}
      {page.pagination && <TablePagination {...page.pagination} />}
      <DialogPresence>
        {detail && (
          <Dialog
            open
            onOpenChange={(v) => {
              if (!v) setDetail(undefined);
            }}
          >
            <DialogContent drawer className="sm:max-w-3xl">
              <DialogHeader>
                <DialogTitle>
                  #{detail.item.pid} · {detail.item.name}
                </DialogTitle>
              </DialogHeader>
              <DialogBody>
                {(
                  [
                    ['argv', detail.info.command],
                    ['cwd', [detail.info.cwd]],
                    ['env', detail.info.env],
                    [t('sysx.openFiles'), detail.info.files],
                    [
                      t('sysx.sockets'),
                      connections?.records
                        .filter((s) => s.pids.includes(detail.item.pid))
                        .map((s) => [s.protocol, s.local, s.peer, s.state].join(' · ')),
                    ],
                  ] as const
                ).map(([label, values]) => (
                  <div key={label} className="mb-4 space-y-2">
                    <strong className="text-sm">{label}</strong>
                    <pre className="max-h-60 overflow-auto rounded-lg bg-muted/50 p-3 text-xs break-all whitespace-pre-wrap">
                      {values?.join('\n') || '—'}
                    </pre>
                  </div>
                ))}
              </DialogBody>
            </DialogContent>
          </Dialog>
        )}
      </DialogPresence>
    </section>
  );
}
