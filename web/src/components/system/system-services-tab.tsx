import { usePanelCacheState } from '@/hooks/use-panel-cache-state';
import { useCallback, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { ArrowsClockwise, Pause, Play, Power, Recycle } from '@phosphor-icons/react';

import { AsyncButton } from '@/components/common/async-button';
import { hostLogLink } from '@/components/logs/log-utils';
import { RefreshButton } from '@/components/common/refresh-button';
import { SearchField } from '@/components/common/search-field';
import { TablePagination } from '@/components/common/table-pagination';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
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
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { api } from '@/lib/api';

const serviceActions = {
  start: [Play, 'sysx.serviceStart'],
  stop: [Pause, 'sysx.serviceStop'],
  restart: [Recycle, 'sysx.serviceRestart'],
  reload: [ArrowsClockwise, 'sysx.serviceReload'],
  enable: [Power, 'sysx.serviceEnable'],
  disable: [Power, 'sysx.serviceDisable'],
} as const;
type ServiceAction = keyof typeof serviceActions;

interface SystemService {
  unit: string;
  load: string;
  active: string;
  sub: string;
  enabled: string;
  description: string;
  actions: ServiceAction[];
  managed: { name: string; project: string | null } | null;
}

function statusVariant(active: string) {
  if (active === 'active') return 'success';
  if (active === 'failed') return 'destructive';
  if (active === 'activating' || active === 'deactivating') return 'warning';
  return 'secondary';
}

const endpoint = '/toolbox/system-services';

export function SystemServicesTab() {
  const { t } = useI18n();
  const [items, setItems] = useState<SystemService[]>([]);
  const [query, setQuery] = usePanelCacheState('search', 'system.services', '');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = usePageSize('system.services');
  const [busy, setBusy] = useState('');
  const { loading, loadError, refresh } = usePolling(
    useCallback(async (read: PollFetcher) => {
      const result = await read<{ services: SystemService[] }>(endpoint);
      setItems(result.services);
    }, []),
    { pollMs: 0, delayMs: 0 },
  );
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return items;
    return items.filter((item) =>
      [item.unit, item.description, item.active, item.enabled, item.sub].some((text) =>
        text.toLowerCase().includes(needle),
      ),
    );
  }, [items, query]);
  const current = Math.min(page, Math.max(1, Math.ceil(filtered.length / pageSize)));
  const visible = filtered.slice((current - 1) * pageSize, current * pageSize);

  async function control(unit: string, action: ServiceAction) {
    setBusy(unit);
    try {
      await api.post(`${endpoint}/${encodeURIComponent(unit)}/${action}`, {});
    } finally {
      setBusy('');
      refresh();
    }
  }

  return (
    <Card>
      <CardHeader className="flex-wrap gap-3">
        <div className="space-y-0.5">
          <CardTitle className="flex items-center gap-2 text-sm">
            <Power className="size-4 text-primary" />
            {t('sysx.servicesTitle')}
          </CardTitle>
          <p className="text-xs text-muted-foreground">
            {t('sysx.servicesSummary', { count: filtered.length })}
          </p>
        </div>
        <div className="flex min-w-0 flex-1 items-center gap-2 sm:max-w-md">
          <SearchField
            label={t('sysx.serviceSearch')}
            value={query}
            onChange={(value) => {
              setQuery(value);
              setPage(1);
            }}
            className="min-w-28 flex-1 sm:w-auto"
          />
          <RefreshButton size="default" loading={loading} onClick={refresh} />
        </div>
      </CardHeader>
      <CardContent className="p-0">
        {loadError && (
          <Alert variant="destructive">
            <AlertDescription>{loadError}</AlertDescription>
          </Alert>
        )}
        <Table aria-busy={loading}>
          <TableHeader>
            <TableRow>
              <TableHead>{t('sysx.serviceUnit')}</TableHead>
              <TableHead>{t('sysx.serviceDescription')}</TableHead>
              <TableHead>{t('common.status')}</TableHead>
              <TableHead>{t('sysx.serviceBoot')}</TableHead>
              <TableHead className="text-right">{t('common.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!filtered.length && !loadError && (
              <TableRow>
                <TableCell colSpan={5} className="py-10 text-center text-muted-foreground">
                  {t(loading ? 'common.loading' : query ? 'sysx.serviceNoMatch' : 'common.empty')}
                </TableCell>
              </TableRow>
            )}
            {visible.map((item) => (
              <TableRow key={item.unit}>
                <TableCell
                  className="max-w-xs truncate font-mono text-xs font-medium"
                  title={item.unit}
                >
                  <Link
                    to={hostLogLink(item.unit)}
                    className="text-primary hover:underline"
                    aria-label={t('sysx.viewLogs') + ' · ' + item.unit}
                  >
                    {item.unit}
                  </Link>
                </TableCell>
                <TableCell className="max-w-[30rem] truncate text-sm" title={item.description}>
                  {item.description || '—'}
                </TableCell>
                <TableCell>
                  <Badge
                    variant={statusVariant(item.active)}
                    dot
                    title={[item.load, item.sub].filter(Boolean).join(' · ')}
                  >
                    {item.active}
                  </Badge>
                </TableCell>
                <TableCell>
                  {item.enabled ? (
                    <Badge variant={item.enabled === 'enabled' ? 'success' : 'secondary'}>
                      {item.enabled}
                    </Badge>
                  ) : (
                    '—'
                  )}
                </TableCell>
                <TableCell className="text-right">
                  <div className="inline-flex items-center justify-end gap-1">
                    {item.managed && (
                      <Link
                        className="px-2 text-xs text-primary hover:underline"
                        to={
                          item.managed.project
                            ? '/system?' +
                              new URLSearchParams({
                                tab: 'projects',
                                project: item.managed.project,
                              })
                            : '/system?' +
                              new URLSearchParams({ tab: 'daemons', daemon: item.managed.name })
                        }
                      >
                        {t(item.managed.project ? 'runtime.projectHosting' : 'sysx.tabDaemons')}
                      </Link>
                    )}
                    {item.actions.map((action) => {
                      const [Icon, label] = serviceActions[action];
                      const title = `${t(label)} · ${item.unit}`;
                      const confirm =
                        action === 'stop' || action === 'restart' || action === 'disable';
                      return (
                        <AsyncButton
                          key={action}
                          size="icon-sm"
                          variant="outline"
                          title={t(label)}
                          aria-label={title}
                          disabled={!!busy || loading || !!loadError}
                          confirm={
                            confirm
                              ? {
                                  title,
                                  description: item.description || item.unit,
                                  destructive: action !== 'restart',
                                }
                              : undefined
                          }
                          onClick={() => control(item.unit, action)}
                        >
                          <Icon className={action === 'disable' ? 'rotate-180' : undefined} />
                        </AsyncButton>
                      );
                    })}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <TablePagination
          total={filtered.length}
          page={current}
          pageSize={pageSize}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
        />
      </CardContent>
    </Card>
  );
}
