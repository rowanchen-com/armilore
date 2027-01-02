import { getCachedResponse } from '@/lib/query-cache';
import { useCallback, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';

import { SearchField } from '@/components/common/search-field';
import { TablePagination } from '@/components/common/table-pagination';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { usePanelCacheState } from '@/hooks/use-panel-cache-state';
import { usePageSize } from '@/hooks/use-table-page';
import { formatTimestamp } from '@/lib/format';
import { HostPriorityBadge } from './log-controls';
import { priorities, type LogPriority } from '@/lib/log-utils';
import { RefreshButton } from '@/components/common/refresh-button';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';

interface HostLogRow {
  time: string;
  timestamp?: number;
  priority: LogPriority;
  service: string;
  message: string;
}

interface HostLogResp {
  available: boolean;
  backend: string;
  version: string;
  services: string[];
  items: HostLogRow[];
  total?: number;
  anchor?: number;
  cursor?: string | null;
  next_cursor?: string | null;
  scanned?: number;
  page: number;
  page_size: number;
}

import { api as logsApi } from '@/lib/api';
import { downloadLog } from '@/lib/download-log';
import { AsyncButton } from '@/components/common/async-button';
export function HostLogsTab() {
  const { t } = useI18n();
  const [params] = useSearchParams();
  const from = Number(params.get('from'));
  const until = Number(params.get('until'));
  const fixedRange =
    Number.isSafeInteger(from) && Number.isSafeInteger(until) && from > 0 && from <= until;

  const [priority, setPriority] = useState('');
  const [service, setService] = useState(() => params.get('service')?.trim() ?? '');
  const [since, setSince] = useState(fixedRange ? 'fixed' : '24h');
  const [search, setSearch] = usePanelCacheState(
    'search',
    fixedRange || params.has('service') ? undefined : 'logs.host',
    '',
  );
  const [live, setFollow] = usePanelCacheState('refresh', 'logs.host', false);
  const [page, setPage] = useState(1);
  const [history, setHistory] = useState<{ anchor: number; cursors: string[] }>();
  const follow = live && since !== 'fixed' && page === 1 && !history;
  const [pageSize, setPageSize] = usePageSize('logs.host', 50);
  const [snapshot, setData] = useState<HostLogResp & { query?: string }>({
    available: true,
    backend: '',
    version: '',
    services: service ? [service] : [],
    items: [],
    total: 0,
    page: 1,
    page_size: pageSize,
  });

  function latest() {
    setHistory(undefined);
    setPage(1);
  }

  function changePage(next: number) {
    if (next === page) return;
    if (data.backend === 'journalctl' && next > page) {
      if (!data.cursor || !data.next_cursor || data.anchor == null) return;
      setHistory({
        anchor: data.anchor,
        cursors: [...(history?.cursors.slice(0, page - 1) ?? []), data.cursor, data.next_cursor],
      });
    }
    setPage(next);
  }

  const query = useMemo(() => {
    const qs = new URLSearchParams({
      page: String(page),
      page_size: String(pageSize),
    });
    if (priority) qs.set('priority', priority);
    if (service) qs.set('service', service);
    if (since === 'fixed') {
      qs.set('from', String(from));
      qs.set('until', String(until));
    } else if (since) qs.set('since', since);
    if (search.trim()) qs.set('search', search.trim());
    if (history?.cursors[page - 1]) {
      qs.set('anchor', String(history.anchor));
      qs.set('cursor', history.cursors[page - 1]);
    }
    return qs.toString();
  }, [history, page, pageSize, priority, service, since, search, from, until]);

  const cached =
    snapshot.query === query ? undefined : getCachedResponse<HostLogResp>('/logs/host?' + query);
  const data = cached ? { ...cached, query } : snapshot;
  const fetcher = useCallback(
    async (read: PollFetcher, signal: AbortSignal) => {
      const res = await read<HostLogResp>('/logs/host?' + query);
      if (signal.aborted) return;
      setData((old) => ({
        ...res,
        query,
        services: [...new Set([...old.services, ...res.services, service].filter(Boolean))].sort(),
      }));
      if (res.total != null) {
        const last = Math.max(1, Math.ceil(res.total / res.page_size));
        if (res.page > last) setPage(last);
      }
    },
    [query, service],
  );

  const { loading, loadError, refresh } = usePolling(fetcher, {
    delayMs: search.trim() ? 180 : 0,
    pollMs: follow ? 3000 : 0,
  });
  const pending = data.query !== query && !loadError;
  const rows = data.query === query ? data.items : [];
  const older = !!data.next_cursor && data.query === query;
  const pagination =
    data.total == null
      ? {
          total: null,
          hasNext: older,
          summary:
            data.query === query &&
            t('logs.scanned', { scanned: data.scanned ?? 0, count: rows.length }),
        }
      : { total: data.total };

  return (
    <div className="space-y-3">
      {(loadError || !data.available) && (
        <Alert variant="warning">
          <AlertDescription>{loadError || t('logs.hostUnavailable')}</AlertDescription>
        </Alert>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={data.available ? 'success' : 'secondary'}>
            {data.backend || 'journalctl'}
          </Badge>
          {data.version && (
            <Badge variant="outline" className="font-mono text-xs">
              {data.version}
            </Badge>
          )}
          {since === 'fixed' && (
            <span className="text-xs font-medium tabular-nums">
              {formatTimestamp(from)} – {formatTimestamp(until)}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <SearchField
            size="sm"
            label={t('logs.hostFilterMsg')}
            value={search}
            onChange={(value) => {
              setSearch(value);
              latest();
            }}
            className="w-[200px] sm:w-[200px]"
          />

          <NativeSelect
            size="sm"
            aria-label={t('logs.timeRange')}
            value={since}
            wrapperClassName="w-[106px]"
            onChange={(e) => {
              setSince(e.target.value);
              latest();
            }}
          >
            {fixedRange && (
              <NativeSelectOption value="fixed">{t('logs.taskRange')}</NativeSelectOption>
            )}
            <NativeSelectOption value="">{t('logs.rangeAll')}</NativeSelectOption>
            <NativeSelectOption value="1h">1h</NativeSelectOption>
            <NativeSelectOption value="6h">6h</NativeSelectOption>
            <NativeSelectOption value="24h">24h</NativeSelectOption>
            <NativeSelectOption value="7d">7d</NativeSelectOption>
          </NativeSelect>

          <NativeSelect
            size="sm"
            aria-label={t('logs.priority')}
            value={priority}
            wrapperClassName="w-[112px]"
            onChange={(e) => {
              setPriority(e.target.value);
              latest();
            }}
          >
            <NativeSelectOption value="">{t('logs.allPriorities')}</NativeSelectOption>
            {priorities.map((level) => (
              <NativeSelectOption key={level} value={level}>
                {t(`logs.prio.${level}`)}
              </NativeSelectOption>
            ))}
          </NativeSelect>

          <NativeSelect
            size="sm"
            aria-label={t('logs.service')}
            value={service}
            wrapperClassName="w-[168px]"
            onChange={(e) => {
              setService(e.target.value);
              latest();
            }}
          >
            <NativeSelectOption value="">{t('logs.allServices')}</NativeSelectOption>
            {data.services.map((svc) => (
              <NativeSelectOption key={svc} value={svc}>
                {svc}
              </NativeSelectOption>
            ))}
          </NativeSelect>

          <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground select-none">
            <span>{t('logs.follow')}</span>
            <Switch
              checked={follow}
              onCheckedChange={(enabled) => {
                setFollow(enabled);
                if (enabled && since === 'fixed') setSince('24h');
                if (enabled) latest();
              }}
            />
          </label>

          {(history || page > 1) && (
            <Button size="sm" variant="outline" onClick={latest}>
              {t('logs.latest')}
            </Button>
          )}
          <AsyncButton
            variant="outline"
            size="sm"
            disabled={pending || !rows.length}
            onClick={async () => {
              const pageData = await logsApi.get<HostLogResp>(
                '/logs/host?' + query + '&export=true',
              );
              downloadLog(
                pageData.items
                  .map((row) => [row.time, row.priority, row.service, row.message].join('\t'))
                  .join('\n'),
                'journal.log',
              );
            }}
          >
            {t('logs.download')}
          </AsyncButton>
          <RefreshButton loading={loading} onClick={refresh} />
        </div>
      </div>

      <Card>
        <CardContent className="p-0">
          <Table className="min-w-[740px] table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead className="w-[162px]">{t('logs.time')}</TableHead>
                <TableHead className="w-[136px]">{t('logs.priority')}</TableHead>
                <TableHead className="w-[210px]">{t('logs.service')}</TableHead>
                <TableHead>{t('logs.message')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {!rows.length && (loadError || !data.available) ? null : rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4} className="py-12 text-center text-muted-foreground">
                    {pending
                      ? t('common.loading')
                      : t(older && !loadError ? 'logs.olderMatches' : 'common.empty')}
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((row, idx) => (
                  <TableRow key={`${row.time}-${idx}`}>
                    <TableCell className="whitespace-nowrap font-mono text-xs text-muted-foreground tabular-nums">
                      {row.timestamp ? formatTimestamp(row.timestamp) : row.time}
                    </TableCell>
                    <TableCell>
                      <HostPriorityBadge priority={row.priority} />
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant="secondary"
                        title={row.service}
                        className="max-w-full justify-start font-mono text-xs"
                      >
                        <span className="truncate">{row.service}</span>
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono text-xs leading-relaxed whitespace-normal [overflow-wrap:anywhere] text-foreground">
                      {row.message}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
          <TablePagination
            {...pagination}
            disabled={pending}
            page={page}
            pageSize={pageSize}
            onPageChange={changePage}
            onPageSizeChange={(size) => {
              setPageSize(size);
              latest();
            }}
          />
        </CardContent>
      </Card>
    </div>
  );
}
