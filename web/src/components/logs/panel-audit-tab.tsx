import { usePanelCacheState } from '@/hooks/use-panel-cache-state';
import { getCachedResponse } from '@/lib/query-cache';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowCounterClockwise, DownloadSimple, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { TablePagination } from '@/components/common/table-pagination';
import { StatusBadge } from '@/components/common/status-badge';
import { CopyButton } from '@/components/common/copy-button';
import { RefreshButton } from '@/components/common/refresh-button';
import { SearchField } from '@/components/common/search-field';
import { AsyncButton } from '@/components/common/async-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  DialogPresence,
  Dialog,
  DialogContent,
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
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { usePageSize } from '@/hooks/use-table-page';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { api, ApiRequestError } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';
import { ACTION_KEYS } from '@/lib/tasks/actions';
import { AutoRefreshSelect } from '@/components/common/auto-refresh-select';
import { RESOURCE_KEYS, formatLocation, summarizeUserAgent } from '@/lib/log-utils';
import {
  auditFilters,
  emptyFilters,
  exportAudit,
  type AuditKind,
  type AuditPage,
  type AuditRow,
} from './audit-query';

export function PanelAuditTab({
  kind,
  autoRefreshSec,
  onAutoRefreshChange,
}: {
  kind: AuditKind;
  autoRefreshSec: number;
  onAutoRefreshChange: (sec: number) => void;
}) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const operations = kind === 'operations';
  const [search, setSearch] = usePanelCacheState('search', 'logs.' + kind, '');
  const [fields, setFilters] = useState(emptyFilters);
  const filters = { ...fields, search };
  const [cursor, setCursor] = useState<{ anchors: number[]; through: number; total: number }>();
  const page = (cursor?.anchors.length ?? 0) + 1;
  const before = cursor?.anchors.at(-1);
  const [size, setSize] = usePageSize(`logs.${kind}`);
  const [result, setResult] = useState<{ key: string; data: AuditPage }>();
  const [detail, setDetail] = useState<AuditRow>();
  const [operation, setOperation] = useState<'clear' | 'export'>();
  const [exported, setExported] = useState(0);
  const working = !!operation;
  const download = useRef<AbortController | null>(null);
  useEffect(() => () => download.current?.abort(), []);

  const badRange = !!filters.from && !!filters.until && filters.from > filters.until;
  const filter = auditFilters(filters);
  const path =
    `/logs/${kind}?page=${page}&page_size=${size}&${filter}` +
    (cursor ? `&through=${cursor.through}&expected_count=${cursor.total}` : '') +
    (before ? '&before=' + before : '');
  const fetcher = useCallback(
    async (read: PollFetcher) => {
      if (badRange) return;
      try {
        const data = await read<AuditPage>(path);
        setResult({ key: path, data });
      } catch (err) {
        if (err instanceof ApiRequestError && err.status === 409) {
          setCursor(undefined);
          toast.error(t('logs.selectionChanged'));
        } else throw err;
      }
    },
    [badRange, path, t, setCursor],
  );
  const { loading, loadError, refresh } = usePolling(fetcher, {
    pollMs: cursor ? 0 : autoRefreshSec * 1000,
    paused: working || !!detail,
    delayMs: filters.search ? 220 : 0,
  });
  const data = badRange
    ? undefined
    : result?.key === path
      ? result.data
      : getCachedResponse<AuditPage>(path);
  const resources = new Set(data?.resources);
  if (filters.resource) resources.add(filters.resource);
  const blocked = working || !data?.total || loading || !!loadError;
  function change(patch: Partial<typeof emptyFilters>) {
    if (patch.search !== undefined) setSearch(patch.search);
    setFilters((prev) => ({ ...prev, ...patch }));
    setCursor(undefined);
  }
  function latest() {
    setCursor(undefined);
    refresh();
  }
  async function act(op: 'clear' | 'export') {
    if (!data || blocked) return;
    const selection = `through=${data.through}&${filter}`;
    setOperation(op);
    try {
      if (op === 'export') {
        const controller = new AbortController();
        download.current = controller;
        setExported(0);
        await exportAudit(
          kind,
          selection,
          data.total,
          controller.signal,
          t('logs.selectionChanged'),
          setExported,
        );
      } else {
        if (
          !(await confirm({
            title: t('logs.removeMatching', { count: data.total }),
            description: t('logs.removeScope'),
            destructive: true,
            confirmText: t('common.delete'),
          }))
        )
          return;
        await api.delete(`/logs/${kind}?${selection}&expected_count=${data.total}`);
        toast.success(t('logs.removed', { count: data.total }));
        setResult(undefined);
        latest();
      }
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 409) {
        latest();
        toast.error(t('logs.selectionChanged'));
      } else if (!download.current?.signal.aborted) throw err;
    } finally {
      download.current = null;
      setOperation(undefined);
    }
  }
  function resourceLabel(resource: string) {
    const key = RESOURCE_KEYS[resource];
    return resource === 'docker' ? 'Docker' : key ? t(key) : resource;
  }
  function properties(row: AuditRow): [string, string][] {
    const info: [string, string][] = [
      [t('logs.time'), formatTimestamp(row.created_at)],
      [t('logs.actor'), 'actor' in row ? row.actor : row.username],
      [t('logs.clientIp'), row.client_ip],
    ];
    if ('action' in row)
      info.push(
        [t('logs.authType'), row.auth_type],
        [t('logs.resource'), resourceLabel(row.resource) + ' · ' + row.resource],
        [t('logs.operation'), row.action],
        [t('logs.target'), row.target],
      );
    else
      info.push(
        [t('logs.location'), formatLocation(row.location, t)],
        [t('logs.userAgent'), row.user_agent],
        [t('logs.reason'), row.reason],
      );
    return info;
  }
  return (
    <Card>
      <fieldset
        disabled={working}
        className="flex min-w-0 flex-wrap items-center gap-2 border-b border-border px-4 py-3"
      >
        <Input
          className="h-8 w-36"
          value={filters.actor}
          onChange={(e) => change({ actor: e.target.value })}
          aria-label={t('logs.actor')}
          placeholder={t('logs.actor')}
        />
        {operations && (
          <>
            <Input
              className="h-8 w-36"
              value={filters.action}
              onChange={(e) => change({ action: e.target.value })}
              aria-label={t('tasks.action')}
              placeholder={t('tasks.action')}
            />
            <NativeSelect
              size="sm"
              aria-label={t('logs.resource')}
              wrapperClassName="w-fit max-w-48"
              value={filters.resource}
              onChange={(e) => change({ resource: e.target.value })}
            >
              <NativeSelectOption value="">{t('logs.allResources')}</NativeSelectOption>
              {Array.from(resources).map((r) => (
                <NativeSelectOption key={r} value={r}>
                  {resourceLabel(r)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <NativeSelect
              size="sm"
              aria-label={t('logs.authType')}
              wrapperClassName="w-fit max-w-48"
              value={filters.auth_type}
              onChange={(e) => change({ auth_type: e.target.value })}
            >
              <NativeSelectOption value="">{t('logs.authType')}</NativeSelectOption>
              <NativeSelectOption value="session">{t('logs.session')}</NativeSelectOption>
              <NativeSelectOption value="token">{t('logs.res.token')}</NativeSelectOption>
              <NativeSelectOption value="mcp">MCP</NativeSelectOption>
              <NativeSelectOption value="cli">CLI</NativeSelectOption>
            </NativeSelect>
          </>
        )}
        <NativeSelect
          size="sm"
          aria-label={t('common.status')}
          wrapperClassName="w-fit"
          value={filters.status}
          onChange={(e) => change({ status: e.target.value })}
        >
          <NativeSelectOption value="">{t('logs.allStatus')}</NativeSelectOption>
          <NativeSelectOption value="success">{t('status.success')}</NativeSelectOption>
          {operations && (
            <>
              <NativeSelectOption value="range_sent">{t('fs.rangeSent')}</NativeSelectOption>
              <NativeSelectOption value="interrupted">{t('tasks.interrupted')}</NativeSelectOption>
              <NativeSelectOption value="started">{t('status.started')}</NativeSelectOption>
            </>
          )}
          <NativeSelectOption value="failed">{t('status.failed')}</NativeSelectOption>
        </NativeSelect>
        <div className="flex max-w-full items-center gap-1.5">
          <Input
            type="date"
            className="h-8 w-36 min-w-0 px-2 text-xs"
            aria-label={t('logs.since')}
            max={filters.until || undefined}
            value={filters.from}
            onChange={(e) => change({ from: e.target.value })}
          />
          <span aria-hidden className="text-muted-foreground">
            –
          </span>
          <Input
            type="date"
            className="h-8 w-36 min-w-0 px-2 text-xs"
            aria-label={t('logs.until')}
            min={filters.from || undefined}
            value={filters.until}
            onChange={(e) => change({ until: e.target.value })}
          />
        </div>
        <SearchField
          size="sm"
          label={t('logs.searchPlaceholder')}
          value={filters.search}
          onChange={(value) => change({ search: value })}
          className="min-w-36 flex-1 basis-48 sm:w-auto"
        />
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={!filter}
          onClick={() => change(emptyFilters)}
          title={t('logs.reset')}
          aria-label={t('logs.reset')}
        >
          <ArrowCounterClockwise className="size-4" />
        </Button>
        <RefreshButton loading={loading} onClick={latest} />
        <AutoRefreshSelect value={autoRefreshSec} onChange={onAutoRefreshChange} />
      </fieldset>
      <CardContent className="min-w-0 p-0">
        <div className="flex flex-wrap items-center gap-2 px-4 py-2">
          <AsyncButton variant="outline" size="sm" disabled={blocked} onClick={() => act('export')}>
            <DownloadSimple />
            {t('logs.exportCsv')}
          </AsyncButton>
          {operation === 'export' && (
            <>
              <span role="status" className="text-xs text-muted-foreground tabular-nums">
                {exported} / {data?.total}
              </span>
              <Button size="sm" variant="ghost" onClick={() => download.current?.abort()}>
                {t('common.cancel')}
              </Button>
            </>
          )}
          <AsyncButton variant="outline" size="sm" disabled={blocked} onClick={() => act('clear')}>
            <Trash />
            {t('logs.remove')}
          </AsyncButton>
          {data && operation !== 'export' && (
            <span className="text-xs text-muted-foreground">
              {t('common.totalCount', { total: data.total })}
            </span>
          )}
          {cursor && <span className="text-xs text-muted-foreground">{t('logs.snapshot')}</span>}
        </div>
        {(loadError || badRange) && (
          <Alert variant="warning">
            <AlertDescription>{badRange ? t('logs.rangeError') : loadError}</AlertDescription>
          </Alert>
        )}
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t(operations ? 'logs.resource' : 'logs.loginIp')}</TableHead>
              <TableHead>{t(operations ? 'logs.actor' : 'logs.location')}</TableHead>
              <TableHead>{t(operations ? 'logs.clientIp' : 'logs.actor')}</TableHead>
              <TableHead>{t(operations ? 'logs.operation' : 'logs.userAgent')}</TableHead>
              <TableHead>{t('common.status')}</TableHead>
              <TableHead>{t('logs.time')}</TableHead>
              <TableHead className="text-right">{t('common.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!data?.items.length && !badRange && !loadError && (
              <TableRow>
                <TableCell colSpan={7} className="py-10 text-center text-muted-foreground">
                  {t(data ? 'common.empty' : 'common.loading')}
                </TableCell>
              </TableRow>
            )}
            {data?.items.map((row) => (
              <TableRow key={row.id}>
                {'action' in row ? (
                  <>
                    <TableCell>
                      <Badge variant="secondary">{resourceLabel(row.resource)}</Badge>
                    </TableCell>
                    <TableCell className="max-w-56 truncate">{row.actor || '—'}</TableCell>
                    <TableCell className="tabular-nums">{row.client_ip || '—'}</TableCell>
                    <TableCell className="max-w-80 truncate" title={row.target}>
                      {ACTION_KEYS[row.action] ? t(ACTION_KEYS[row.action]) : row.action}
                      {row.target && ' · ' + row.target}
                    </TableCell>
                  </>
                ) : (
                  <>
                    <TableCell className="tabular-nums">{row.client_ip || '—'}</TableCell>
                    <TableCell>{formatLocation(row.location, t)}</TableCell>
                    <TableCell className="max-w-52 truncate">{row.username || '—'}</TableCell>
                    <TableCell className="max-w-80 truncate" title={row.user_agent}>
                      {summarizeUserAgent(row.user_agent)}
                      {row.reason && (
                        <p className="truncate text-xs text-muted-foreground">{row.reason}</p>
                      )}
                    </TableCell>
                  </>
                )}
                <TableCell>
                  <StatusBadge status={row.status} />
                </TableCell>
                <TableCell className="text-xs tabular-nums">
                  {formatTimestamp(row.created_at)}
                </TableCell>
                <TableCell className="text-right">
                  <Button size="sm" variant="ghost" onClick={() => setDetail(row)}>
                    {t('logs.viewDetail')}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {data && (
          <TablePagination
            total={data.total}
            page={page}
            pageSize={size}
            onPageChange={(next) => {
              if (working || next === page) return;
              const last = data.items.at(-1);
              if (next > page && last) {
                setCursor({
                  through: data.through,
                  total: data.total,
                  anchors: [...(cursor?.anchors ?? []), last.id],
                });
              } else {
                setCursor((old) => old && { ...old, anchors: old.anchors.slice(0, next - 1) });
              }
            }}
            onPageSizeChange={(v) => {
              if (working) return;
              setSize(v);
              setCursor(undefined);
            }}
          />
        )}
      </CardContent>
      <DialogPresence>
        {detail && (
          <Dialog open onOpenChange={(o) => !o && setDetail(undefined)}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle className="flex flex-wrap items-center gap-2">
                  {t(operations ? 'logs.sub.operation' : 'logs.sub.access')} #{detail.id}
                  <StatusBadge status={detail.status} />
                </DialogTitle>
              </DialogHeader>
              <dl className="divide-y text-sm">
                {properties(detail).map(([key, value]) => (
                  <div
                    key={key}
                    className="grid grid-cols-[minmax(5rem,auto)_1fr_auto] items-start gap-3 py-2"
                  >
                    <dt className="text-muted-foreground">{key}</dt>
                    <dd className="break-all whitespace-pre-wrap">{value || '—'}</dd>
                    {value && <CopyButton variant="ghost" size="icon-xs" text={value} />}
                  </div>
                ))}
              </dl>
            </DialogContent>
          </Dialog>
        )}
      </DialogPresence>
    </Card>
  );
}
