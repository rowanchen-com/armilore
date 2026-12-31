import { useEffect, useState } from 'react';
import { DownloadSimple, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { RefreshButton } from '@/components/common/refresh-button';
import { SearchField } from '@/components/common/search-field';
import { TablePagination } from '@/components/common/table-pagination';
import { Button } from '@/components/ui/button';
import { CardContent } from '@/components/ui/card';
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
import { api, apiRequest, apiUrl, errorMessage } from '@/lib/api';
import { getCachedResponse, setCachedResponse } from '@/lib/query-cache';
import { snapshotUrl, type Entry, type History } from '@/lib/apps/config-history';
import { formatBytes, formatTimestamp } from '@/lib/format';

async function download(row: Entry) {
  const response = await fetch(apiUrl(snapshotUrl(row)), {
    cache: 'no-store',
    credentials: 'same-origin',
  });
  if (!response.ok || !response.headers.get('content-type')?.includes('application/gzip')) {
    const result = await response.json().catch(() => null);
    throw new Error(result?.error || 'HTTP ' + response.status);
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(await response.blob());
  link.download = 'armilore-config-' + row.install_id + '-' + row.name + '.json.gz';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function ConfigSnapshotsTab() {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [data, setData] = useState<History | undefined>(() =>
    getCachedResponse<History>('/config-snapshots'),
  );
  const [filter, setFilter] = useState('');
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [busy, setBusy] = useState(
    () => getCachedResponse<History>('/config-snapshots') === undefined,
  );
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const warm = reload === 0 && getCachedResponse<History>('/config-snapshots') !== undefined;
    apiRequest<History>('/config-snapshots', { signal, silent: warm })
      .then((result) => {
        if (!signal.aborted) {
          setCachedResponse('/config-snapshots', result);
          setData(result);
          setError('');
        }
      })
      .catch((err: unknown) => {
        if (!signal.aborted) setError(errorMessage(err));
      })
      .finally(() => {
        if (!signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [reload]);
  async function act(row: Entry, remove: boolean) {
    const label =
      row.instance_name +
      ' #' +
      row.install_id +
      ' · ' +
      row.version +
      ' · ' +
      formatTimestamp(row.created_at);
    if (
      !(await confirm({
        title: t(remove ? 'apps.snap.delete' : 'backups.download'),
        description: remove ? label : label + '\n' + t('apps.snap.secrets'),
        destructive: remove,
        confirmText: t(remove ? 'common.delete' : 'backups.download'),
      }))
    )
      return;
    setBusy(true);
    try {
      if (remove) {
        await api.delete(snapshotUrl(row));
        toast.success(t('backups.deleted'));
        setData(
          (current) =>
            current && { ...current, entries: current.entries.filter((entry) => entry !== row) },
        );
      } else {
        await download(row);
      }
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  const query = filter.trim().toLowerCase();
  const rows = (data?.entries ?? []).filter(
    (row) =>
      !query ||
      [row.package, row.instance_name, '#' + row.install_id, row.version].some((v) =>
        v.toLowerCase().includes(query),
      ),
  );
  const current = Math.min(page, Math.max(1, Math.ceil(rows.length / size)));
  const start = (current - 1) * size;
  return (
    <CardContent className="space-y-3 p-0">
      <div className="flex flex-wrap items-center gap-2 px-4 pt-3">
        <SearchField
          label={t('apps.snap.filter')}
          className="w-full sm:max-w-xs"
          value={filter}
          onChange={(value) => {
            setFilter(value);
            setPage(1);
          }}
        />
        <RefreshButton
          size="default"
          loading={busy}
          onClick={() => {
            setBusy(true);
            setReload((n) => n + 1);
          }}
        />
        <p className="w-full text-sm text-muted-foreground">{t('apps.snap.library')}</p>
        {!!data?.unavailable && (
          <p role="status">{t('apps.snap.unavailable', { count: data.unavailable })}</p>
        )}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t('apps.instanceName')}</TableHead>
            <TableHead>{t('apps.version')}</TableHead>
            <TableHead>{t('backups.time')}</TableHead>
            <TableHead>{t('apps.snap.title')}</TableHead>
            <TableHead>{t('backups.size')}</TableHead>
            <TableHead className="text-right">{t('common.actions')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {data && !rows.length && (
            <TableRow>
              <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                {t('common.empty')}
              </TableCell>
            </TableRow>
          )}
          {rows.slice(start, start + size).map((row) => (
            <TableRow key={row.install_id + '-' + row.name}>
              <TableCell>
                <span className="font-medium">{row.instance_name}</span>
                <span className="ml-2 text-xs text-muted-foreground">
                  {row.package} #{row.install_id}
                </span>
              </TableCell>
              <TableCell>{row.version}</TableCell>
              <TableCell>{formatTimestamp(row.created_at)}</TableCell>
              <TableCell>
                {t(`apps.snap.${row.origin}`)}
                {row.task_id ? ' #' + row.task_id : ''}
              </TableCell>
              <TableCell>{formatBytes(row.size)}</TableCell>
              <TableCell>
                <div className="flex justify-end gap-1">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void act(row, false)}
                  >
                    <DownloadSimple className="size-4" />
                    {t('backups.download')}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-destructive"
                    disabled={busy}
                    onClick={() => void act(row, true)}
                  >
                    <Trash className="size-4" />
                    {t('common.delete')}
                  </Button>
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <TablePagination
        total={rows.length}
        page={current}
        pageSize={size}
        onPageChange={setPage}
        onPageSizeChange={setSize}
      />
    </CardContent>
  );
}
