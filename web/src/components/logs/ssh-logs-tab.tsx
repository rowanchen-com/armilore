import { usePanelCacheState } from '@/hooks/use-panel-cache-state';
import { getCachedResponse } from '@/lib/query-cache';
import { useCallback, useState } from 'react';
import { DownloadSimple } from '@phosphor-icons/react';

import { SearchField } from '@/components/common/search-field';
import { TablePagination } from '@/components/common/table-pagination';
import { StatusBadge } from '@/components/common/status-badge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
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
import { usePageSize } from '@/hooks/use-table-page';
import { api, apiUrl } from '@/lib/api';
import { AsyncButton } from '@/components/common/async-button';
import { toast } from 'sonner';
import { AutoRefreshSelect } from '@/components/common/auto-refresh-select';
import { RefreshButton } from '@/components/common/refresh-button';
import { formatLocation } from '@/lib/log-utils';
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
  const [search, setSearch] = usePanelCacheState('search', 'logs.ssh', '');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = usePageSize('logs.ssh');
  const qs = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
  if (status) qs.set('status', status);
  if (search.trim()) qs.set('search', search.trim());
  const path = '/logs/ssh?' + qs;
  const [result, setResult] = useState<{ path: string; data: SshLogResp }>();
  const response = result?.path === path ? result.data : getCachedResponse<SshLogResp>(path);
  const data = response ?? {
    available: true,
    platform: '',
    items: [],
    total: 0,
    page,
    page_size: pageSize,
  };

  const fetcher = useCallback(
    async (read: PollFetcher, signal: AbortSignal) => {
      const res = await read<SshLogResp>(path);
      if (signal.aborted) return;
      setResult({ path, data: res });
      const last = Math.max(1, Math.ceil(res.total / res.page_size));
      if (res.page > last) setPage(last);
    },
    [path],
  );

  const { loading, loadError, refresh } = usePolling(fetcher, {
    delayMs: search.trim() ? 180 : 0,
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

            <SearchField
              size="sm"
              label={t('logs.searchPlaceholder')}
              value={search}
              onChange={(value) => {
                setSearch(value);
                setPage(1);
              }}
              className="w-[200px] sm:w-[200px]"
            />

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
              {!data.items.length && (loadError || !data.available) ? null : !response ? (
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
                      {row.status === 'failed' && row.ip && (
                        <AsyncButton
                          size="xs"
                          variant="ghost"
                          className="ml-1 text-destructive"
                          confirm={{ title: t('fwx.f2bBanIp') + ' · ' + row.ip, destructive: true }}
                          onClick={async () => {
                            await api.post('/security/fail2ban', {
                              action: 'ban',
                              jail: 'sshd',
                              ip: row.ip,
                            });
                            toast.success(t('common.actionCompleted'));
                          }}
                        >
                          {t('fwx.f2bBanIp')}
                        </AsyncButton>
                      )}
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
