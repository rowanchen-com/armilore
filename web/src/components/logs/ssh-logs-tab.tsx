import { useCallback, useState } from 'react';
import { DownloadSimple, MagnifyingGlass } from '@phosphor-icons/react';

import { TablePagination } from '@/components/common/table-pagination';
import { StatusBadge } from '@/components/common/status-badge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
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
import { useI18n } from '@/hooks/use-i18n';
import { apiUrl } from '@/lib/api';
import { AutoRefreshSelect } from './log-controls';
import { RefreshButton } from '@/components/common/refresh-button';
import { formatLocation } from './log-utils';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';

interface SshLogRow {
  ip: string;
  location: string;
  port: string;
  method: string;
  user: string;
  status: string;
  time: string;
}

interface SshLogResp {
  available: boolean;
  platform: string;
  items: SshLogRow[];
  total: number;
  page: number;
  page_size: number;
}

export function SshLogsTab({
  autoRefreshSec,
  onAutoRefreshChange,
}: {
  autoRefreshSec: number;
  onAutoRefreshChange: (sec: number) => void;
}) {
  const { t } = useI18n();

  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [data, setData] = useState<SshLogResp>({
    available: true,
    platform: '',
    items: [],
    total: 0,
    page: 1,
    page_size: 20,
  });

  const fetcher = useCallback(
    async (read: PollFetcher, signal: AbortSignal) => {
      const qs = new URLSearchParams({
        page: String(page),
        page_size: String(pageSize),
      });
      if (status) qs.set('status', status);
      if (search.trim()) qs.set('search', search.trim());
      const res = await read<SshLogResp>(`/logs/ssh?${qs.toString()}`);
      if (signal.aborted) return;
      setData(res);
      const last = Math.max(1, Math.ceil(res.total / res.page_size));
      if (res.page > last) setPage(last);
    },
    [page, pageSize, status, search],
  );

  const { loading, loadError, refresh } = usePolling(fetcher, {
    pollMs: autoRefreshSec > 0 ? autoRefreshSec * 1000 : 0,
  });

  function exportCsv() {
    const qs = new URLSearchParams();
    if (status) qs.set('status', status);
    if (search.trim()) qs.set('search', search.trim());
    const url = apiUrl(`/logs/ssh/export${qs.toString() ? `?${qs.toString()}` : ''}`);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'armilore-ssh-logs.csv';
    link.click();
  }

  return (
    <div className="space-y-3">
      {loadError && (
        <Alert variant="warning">
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      )}
      {!data.available && (
        <Alert variant="info">
          <AlertDescription>
            {t(data.platform === 'linux' ? 'logs.sshUnavailable' : 'logs.sshLinuxOnly')}
          </AlertDescription>
        </Alert>
      )}

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border px-4 py-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!data.available || data.total === 0}
            onClick={exportCsv}
          >
            <DownloadSimple weight="regular" className="size-3.5" />
            {t('logs.exportCsv')}
          </Button>

          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect
              size="sm"
              aria-label={t('common.status')}
              value={status}
              wrapperClassName="w-[116px]"
              onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}
            >
              <NativeSelectOption value="">{t('logs.allStatus')}</NativeSelectOption>
              <NativeSelectOption value="success">{t('status.success')}</NativeSelectOption>
              <NativeSelectOption value="failed">{t('status.failed')}</NativeSelectOption>
            </NativeSelect>

            <div className="relative w-[200px]">
              <MagnifyingGlass className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder={t('logs.searchPlaceholder')}
                className="h-8 pl-8 text-sm"
              />
            </div>

            <RefreshButton loading={loading} onClick={refresh} />
            <AutoRefreshSelect value={autoRefreshSec} onChange={onAutoRefreshChange} />
          </div>
        </div>

        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('logs.loginIp')}</TableHead>
                <TableHead>{t('logs.location')}</TableHead>
                <TableHead>{t('logs.port')}</TableHead>
                <TableHead>{t('logs.sshMethod')}</TableHead>
                <TableHead>{t('logs.actor')}</TableHead>
                <TableHead>{t('logs.loginStatus')}</TableHead>
                <TableHead className="text-right">{t('logs.time')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loadError ? (
                <TableRow>
                  <TableCell colSpan={7} className="py-12 text-center text-destructive">
                    {loadError}
                  </TableCell>
                </TableRow>
              ) : loading ? (
                <TableRow>
                  <TableCell colSpan={7} className="py-12 text-center text-muted-foreground">
                    {t('common.loading')}
                  </TableCell>
                </TableRow>
              ) : data.items.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="py-12 text-center text-muted-foreground">
                    {t('common.empty')}
                  </TableCell>
                </TableRow>
              ) : (
                data.items.map((row, idx) => (
                  <TableRow key={`${row.ip}-${row.time}-${idx}`}>
                    <TableCell className="text-xs font-medium text-foreground tabular-nums">
                      {row.ip}
                    </TableCell>
                    <TableCell className="text-subtle-foreground">
                      {formatLocation(row.location, t)}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground tabular-nums">
                      {row.port || '—'}
                    </TableCell>
                    <TableCell>
                      {row.method ? (
                        <Badge variant="secondary">
                          {row.method === 'password'
                            ? t('logs.method.password')
                            : row.method === 'publickey'
                              ? t('logs.method.publickey')
                              : row.method}
                        </Badge>
                      ) : (
                        '—'
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-xs text-foreground">
                      {row.user || '—'}
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={row.status} />
                    </TableCell>
                    <TableCell className="text-right text-xs text-muted-foreground tabular-nums">
                      {row.time}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
          <TablePagination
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
