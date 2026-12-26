import { useCallback, useState } from 'react';
import { MagnifyingGlass } from '@phosphor-icons/react';

import { LogPagination } from '@/components/logs/log-pagination';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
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
import { HostPriorityBadge, RefreshIconButton } from './log-controls';
import { useLogLoader, type LogFetcher } from './log-utils';

interface HostLogRow {
  time: string;
  priority: string;
  service: string;
  message: string;
}

interface HostLogResp {
  available: boolean;
  backend: string;
  version: string;
  services: string[];
  items: HostLogRow[];
  total: number;
  page: number;
  page_size: number;
}

export function HostLogsTab() {
  const { t } = useI18n();

  const [priority, setPriority] = useState('');
  const [service, setService] = useState('');
  const [since, setSince] = useState('24h');
  const [search, setSearch] = useState('');
  const [follow, setFollow] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [data, setData] = useState<HostLogResp>({
    available: true,
    backend: '',
    version: '',
    services: [],
    items: [],
    total: 0,
    page: 1,
    page_size: 50,
  });

  const fetcher = useCallback(
    async (read: LogFetcher, signal: AbortSignal) => {
      const qs = new URLSearchParams({
        page: String(page),
        page_size: String(pageSize),
      });
      if (priority) qs.set('priority', priority);
      if (service) qs.set('service', service);
      if (since) qs.set('since', since);
      if (search.trim()) qs.set('search', search.trim());
      const res = await read<HostLogResp>(`/logs/host?${qs.toString()}`);
      if (signal.aborted) return;
      setData((old) =>
        service
          ? {
              ...res,
              services: [...new Set([...old.services, ...res.services, service])].sort(),
            }
          : res,
      );
      const last = Math.max(1, Math.ceil(res.total / res.page_size));
      if (res.page > last) setPage(last);
    },
    [page, pageSize, priority, service, since, search],
  );

  const { loading, loadError, refresh } = useLogLoader(fetcher, {
    pollMs: follow ? 3000 : 0,
  });

  return (
    <div className="space-y-3">
      {loadError && (
        <Alert variant="warning">
          <AlertDescription>{loadError}</AlertDescription>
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
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-[190px]">
            <MagnifyingGlass className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder={t('logs.hostFilterMsg')}
              className="h-8 pl-8 text-[13px]"
            />
          </div>

          <NativeSelect
            size="sm"
            aria-label={t('logs.timeRange')}
            value={since}
            wrapperClassName="w-[106px]"
            onChange={(e) => {
              setSince(e.target.value);
              setPage(1);
            }}
          >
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
              setPage(1);
            }}
          >
            <NativeSelectOption value="">{t('logs.allPriorities')}</NativeSelectOption>
            <NativeSelectOption value="error">{t('logs.prio.error')}</NativeSelectOption>
            <NativeSelectOption value="warning">{t('logs.prio.warning')}</NativeSelectOption>
            <NativeSelectOption value="info">{t('logs.prio.info')}</NativeSelectOption>
            <NativeSelectOption value="debug">{t('logs.prio.debug')}</NativeSelectOption>
          </NativeSelect>

          <NativeSelect
            size="sm"
            aria-label={t('logs.service')}
            value={service}
            wrapperClassName="w-[168px]"
            onChange={(e) => {
              setService(e.target.value);
              setPage(1);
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
            <Switch checked={follow} onCheckedChange={setFollow} />
          </label>

          <RefreshIconButton loading={loading} onClick={refresh} />
        </div>
      </div>

      <Card>
        <CardContent className="p-0">
          <Table className="table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead className="w-[162px]">{t('logs.time')}</TableHead>
                <TableHead className="w-[88px]">{t('logs.priority')}</TableHead>
                <TableHead className="w-[210px]">{t('logs.service')}</TableHead>
                <TableHead>{t('logs.message')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.items.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4} className="py-12 text-center text-muted-foreground">
                    {loading ? t('common.loading') : t('common.empty')}
                  </TableCell>
                </TableRow>
              ) : (
                data.items.map((row, idx) => (
                  <TableRow key={`${row.time}-${idx}`}>
                    <TableCell className="whitespace-nowrap font-mono text-xs text-muted-foreground tabular-nums">
                      {row.time}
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
          <LogPagination
            total={data.total}
            page={page}
            pageSize={pageSize}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
          />
        </CardContent>
      </Card>
    </div>
  );
}
