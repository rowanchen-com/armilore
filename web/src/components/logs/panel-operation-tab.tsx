import { useCallback, useState } from 'react';
import { MagnifyingGlass, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { LogPagination } from '@/components/logs/log-pagination';
import { StatusBadge } from '@/components/status-badge';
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
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';
import { AutoRefreshSelect, RefreshIconButton } from './log-controls';
import { ACTION_KEYS, RESOURCE_KEYS, useLogLoader, type LogFetcher } from './log-utils';

interface OperationRow {
  id: number;
  resource: string;
  action: string;
  target: string;
  actor: string;
  client_ip: string;
  status: string;
  created_at: number;
}

interface OperationResp {
  items: OperationRow[];
  total: number;
  page: number;
  page_size: number;
  resources: string[];
}

export function PanelOperationLogsTab({
  autoRefreshSec,
  onAutoRefreshChange,
}: {
  autoRefreshSec: number;
  onAutoRefreshChange: (sec: number) => void;
}) {
  const { t } = useI18n();
  const confirm = useConfirm();

  const [resource, setResource] = useState('');
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [clearing, setClearing] = useState(false);
  const [data, setData] = useState<OperationResp>({
    items: [],
    total: 0,
    page: 1,
    page_size: 20,
    resources: [],
  });

  const fetcher = useCallback(
    async (read: LogFetcher, signal: AbortSignal) => {
      const qs = new URLSearchParams({
        page: String(page),
        page_size: String(pageSize),
      });
      if (resource) qs.set('resource', resource);
      if (status) qs.set('status', status);
      if (search.trim()) qs.set('search', search.trim());
      const res = await read<OperationResp>(`/logs/operations?${qs.toString()}`);
      if (signal.aborted) return;
      setData(res);
      const last = Math.max(1, Math.ceil(res.total / res.page_size));
      if (res.page > last) setPage(last);
    },
    [page, pageSize, resource, status, search],
  );

  const { loading, loadError, refresh } = useLogLoader(fetcher, {
    pollMs: autoRefreshSec > 0 ? autoRefreshSec * 1000 : 0,
    paused: clearing,
  });

  async function handleClear() {
    const ok = await confirm({
      title: t('logs.clearConfirmTitle', { name: t('logs.sub.operation') }),
      description: t('logs.clearConfirmDesc'),
      confirmText: t('logs.clear'),
      destructive: true,
    });
    if (!ok) return;
    setClearing(true);
    try {
      await api.delete('/logs/operations');
      toast.success(t('logs.cleared'));
      setPage(1);
      refresh();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setClearing(false);
    }
  }

  function formatResourceLabel(res: string): string {
    const key = RESOURCE_KEYS[res];
    return key ? t(key) : res;
  }

  function formatOperationDetail(row: OperationRow): string {
    const actKey = ACTION_KEYS[row.action];
    const actLabel = actKey ? t(actKey) : row.action;
    return row.target ? `${actLabel} · ${row.target}` : actLabel;
  }

  return (
    <div className="space-y-3">
      {loadError && (
        <Alert variant="warning">
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      )}
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border px-4 py-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={clearing || loading || !!loadError || data.total === 0}
            onClick={() => void handleClear()}
          >
            <Trash className="size-3.5" />
            {t('logs.clear')}
          </Button>

          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect
              size="sm"
              aria-label={t('logs.resource')}
              value={resource}
              wrapperClassName="w-[132px]"
              onChange={(e) => {
                setResource(e.target.value);
                setPage(1);
              }}
            >
              <NativeSelectOption value="">{t('logs.allResources')}</NativeSelectOption>
              {data.resources.map((r) => (
                <NativeSelectOption key={r} value={r}>
                  {formatResourceLabel(r)}
                </NativeSelectOption>
              ))}
            </NativeSelect>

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
              <NativeSelectOption value="started">{t('status.started')}</NativeSelectOption>
              <NativeSelectOption value="failed">{t('status.failed')}</NativeSelectOption>
            </NativeSelect>

            <div className="relative w-[190px]">
              <MagnifyingGlass className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder={t('logs.searchPlaceholder')}
                className="h-8 pl-8 text-[13px]"
              />
            </div>

            <RefreshIconButton loading={loading} onClick={refresh} />
            <AutoRefreshSelect value={autoRefreshSec} onChange={onAutoRefreshChange} />
          </div>
        </div>

        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('logs.resource')}</TableHead>
                <TableHead>{t('logs.actor')}</TableHead>
                <TableHead>{t('logs.clientIp')}</TableHead>
                <TableHead>{t('logs.operation')}</TableHead>
                <TableHead>{t('common.status')}</TableHead>
                <TableHead className="text-right">{t('logs.time')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.items.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="py-12 text-center text-muted-foreground">
                    {t('common.empty')}
                  </TableCell>
                </TableRow>
              ) : (
                data.items.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="whitespace-nowrap">
                      <Badge variant="secondary">{formatResourceLabel(row.resource)}</Badge>
                    </TableCell>
                    <TableCell className="font-medium whitespace-nowrap text-foreground">
                      {row.actor}
                    </TableCell>
                    <TableCell className="font-mono text-xs whitespace-nowrap text-subtle-foreground tabular-nums">
                      {row.client_ip}
                    </TableCell>
                    <TableCell className="max-w-[320px] truncate text-foreground">
                      {formatOperationDetail(row)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <StatusBadge status={row.status} />
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                      {formatTimestamp(row.created_at)}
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
