import { usePanelCacheState } from '@/hooks/use-panel-cache-state';
import { useCallback, useState } from 'react';
import { useSearchParams } from 'react-router';
import { AlertHistory } from './alert-history';
import { SearchField } from '@/components/common/search-field';
import { AlertEvidence } from './alert-evidence';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  DialogPresence,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from '@/components/ui/table';
import { AsyncButton } from '@/components/common/async-button';
import { RefreshButton } from '@/components/common/refresh-button';
import { NotificationResult } from '@/components/notifications/delivery-result';
import { useI18n } from '@/hooks/use-i18n';
import { useAuth } from '@/hooks/use-auth';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { api } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';
import {
  metricKeys,
  metrics,
  measure,
  conditionLabel,
  eventsPath,
  type AlertEvent,
} from '@/lib/monitor/alerts';
import type { Delivery } from '@/lib/notifications';

function AlertDeliveries({ item, close }: { item: AlertEvent; close: () => void }) {
  const { t } = useI18n();
  const [rows, setRows] = useState<Delivery[]>();
  const load = useCallback(
    async (read: PollFetcher) => {
      setRows(await read<Delivery[]>(eventsPath + '/' + item.id + '/deliveries'));
    },
    [item.id],
  );
  const { loading, loadError, refresh } = usePolling(load, { delayMs: 0, pollMs: 5000 });
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {t('mon.alertNotice')} · #{item.id}
          </DialogTitle>
          <DialogDescription className="break-all">{conditionLabel(item, t)}</DialogDescription>
        </DialogHeader>
        {loadError ? (
          <p role="alert" className="text-sm text-destructive">
            {loadError}
          </p>
        ) : !rows?.length ? (
          <p className="py-4 text-center text-sm text-muted-foreground">
            {t(rows ? 'common.empty' : 'common.loading')}
          </p>
        ) : null}
        <div className="divide-y">
          {rows?.map((d) => (
            <div key={d.id} className="grid grid-cols-2 gap-2 py-3">
              <div className="text-sm">
                {t(
                  d.payload.event === 'firing'
                    ? d.payload.resumed
                      ? 'mon.resumed'
                      : 'mon.firing'
                    : d.payload.event === 'reminder'
                      ? 'mon.reminder'
                      : 'mon.resolved',
                )}
                <p className="text-xs text-muted-foreground">{formatTimestamp(d.payload.time)}</p>
              </div>
              <NotificationResult delivery={d} refresh={refresh} />
            </div>
          ))}
        </div>
        <RefreshButton loading={loading} onClick={refresh} />
      </DialogContent>
    </Dialog>
  );
}

const states = {
  all: 'mon.eventsAll',
  open: 'mon.firing',
  unack: 'mon.unacknowledged',
  ack: 'mon.acknowledged',
  closed: 'mon.closed',
  muted: 'mon.mutedEvent',
  failed: 'notice.delivery_failed',
} as const;
const closedLabels = {
  '': 'mon.closed',
  changed: 'mon.changed',
  disabled: 'common.disabled',
  deleted: 'mon.deleted',
  restored: 'mon.restored',
  removed: 'mon.removed',
  manual: 'mon.manualClose',
  recovered: 'mon.resolved',
} as const;

export function AlertEvents({ tick }: { tick: number }) {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const [query, setQuery] = useSearchParams();
  const selectedFilter = query.get('status') ?? 'all';
  const filter =
    Object.hasOwn(states, selectedFilter) && (isAdmin || selectedFilter !== 'failed')
      ? selectedFilter
      : 'all';
  function setFilter(value: string) {
    const next = new URLSearchParams(query);
    if (value === 'all') next.delete('status');
    else next.set('status', value);
    setQuery(next, { replace: true });
  }
  const [search, setSearch] = usePanelCacheState('search', 'monitor.alerts', '');
  const [metric, setMetric] = useState('');
  const [cursors, setCursors] = useState<number[]>([]);
  const [selected, select] = useState<AlertEvent>();
  const [incident, inspect] = useState<AlertEvent>();
  const cursor = cursors.at(-1);
  const params = new URLSearchParams({ limit: '11' });
  if (search.trim()) params.set('q', search.trim());
  if (metric) params.set('metric', metric);
  if (cursor) params.set('before', String(cursor));
  if (filter === 'failed' && isAdmin) params.set('failed', 'true');
  if (filter === 'muted') params.set('silenced', 'true');
  if (filter === 'closed') params.set('active', 'false');
  if (['open', 'unack', 'ack'].includes(filter)) params.set('active', 'true');
  if (filter === 'unack' || filter === 'ack') params.set('acknowledged', String(filter === 'ack'));
  const path = eventsPath + '?' + params;
  const [page, setPage] = useState<{ path: string; tick: number; items: AlertEvent[] }>();
  const load = useCallback(
    async (read: PollFetcher) => {
      setPage({ path, tick, items: await read<AlertEvent[]>(path) });
    },
    [path, tick],
  );
  const { loading, loadError, refresh } = usePolling(load, {
    delayMs: search.trim() ? 220 : 0,
    pollMs: cursor ? 0 : 5000,
  });
  const items = page?.path === path && page.tick === tick ? page.items : undefined;
  return (
    <Card className="min-w-0">
      <CardHeader className="flex-wrap gap-2">
        <CardTitle className="shrink-0">{t('mon.alertEvents')}</CardTitle>
        <div className="flex max-w-full flex-wrap gap-2">
          <SearchField
            size="sm"
            label={t('mon.findEvent')}
            className="w-48 max-w-full sm:w-48"
            maxLength={256}
            value={search}
            onChange={(value) => {
              setSearch(value);
              setCursors([]);
            }}
          />
          <NativeSelect
            size="sm"
            wrapperClassName="w-auto max-w-full"
            value={metric}
            aria-label={t('mon.metric')}
            onChange={(e) => {
              setMetric(e.target.value);
              setCursors([]);
            }}
          >
            <NativeSelectOption value="">{t('mon.allMetrics')}</NativeSelectOption>
            {metricKeys.map((k) => (
              <NativeSelectOption key={k} value={k}>
                {t(metrics[k])}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <NativeSelect
            size="sm"
            wrapperClassName="w-auto max-w-full"
            value={filter}
            aria-label={t('common.status')}
            onChange={(e) => {
              setFilter(e.target.value);
              setCursors([]);
            }}
          >
            {Object.entries(states).map(
              ([k, v]) =>
                (isAdmin || k !== 'failed') && (
                  <NativeSelectOption key={k} value={k}>
                    {t(v)}
                  </NativeSelectOption>
                ),
            )}
          </NativeSelect>
          {isAdmin && (
            <AlertHistory
              onClear={() => {
                setCursors([]);
                refresh();
              }}
            />
          )}
          <RefreshButton
            loading={loading}
            onClick={() => {
              setCursors([]);
              refresh();
            }}
          />
        </div>
      </CardHeader>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('mon.metric')}</TableHead>
              <TableHead>{t('mon.value')}</TableHead>
              <TableHead>{t('mon.raisedAt')}</TableHead>
              <TableHead>{t('common.status')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(loadError || !items?.length) && (
              <TableRow>
                <TableCell colSpan={4} className="py-8 text-center text-muted-foreground">
                  {loadError || t(items ? 'common.empty' : 'common.loading')}
                </TableCell>
              </TableRow>
            )}
            {items?.slice(0, 10).map((item) => {
              const active = item.resolved_at === null;
              return (
                <TableRow key={item.id}>
                  <TableCell className="max-w-56 min-w-32 whitespace-normal break-all">
                    <div className="flex flex-wrap items-baseline gap-x-1.5 font-medium">
                      <span className="text-xs text-muted-foreground tabular-nums">#{item.id}</span>
                      {item.name}
                    </div>
                    <div>{conditionLabel(item, t)}</div>
                    <Button
                      size="xs"
                      variant="link"
                      className="mr-3 p-0"
                      onClick={() => inspect(item)}
                    >
                      {t('mon.evidence')}
                    </Button>
                    {isAdmin && !!item.messages && (
                      <Button
                        type="button"
                        size="xs"
                        variant="link"
                        className={item.errors ? 'p-0 text-destructive' : 'p-0'}
                        onClick={() => select(item)}
                      >
                        {item.errors
                          ? t('notice.failures', { n: item.errors })
                          : t('mon.alertNotice') + ' · ' + item.messages}
                      </Button>
                    )}
                  </TableCell>
                  <TableCell className="tabular-nums">
                    {measure(item.metric, item.value, t)}
                    {item.extreme !== item.value && (
                      <div className="text-xs text-muted-foreground">
                        {t('mon.extreme')} {measure(item.metric, item.extreme, t)}
                      </div>
                    )}
                    {item.resolved_value !== null && (
                      <div className="text-xs text-muted-foreground">
                        {t('mon.resolved')} {measure(item.metric, item.resolved_value, t)}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="tabular-nums">
                    {formatTimestamp(item.raised_at)}
                    {item.resolved_at !== null && (
                      <div className="text-xs text-muted-foreground">
                        {t(item.reason === 'recovered' ? 'mon.resolvedAt' : 'mon.closed')}{' '}
                        {formatTimestamp(item.resolved_at)}
                      </div>
                    )}
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={
                        !active
                          ? item.reason === 'recovered'
                            ? 'success'
                            : 'secondary'
                          : item.ack_at
                            ? 'warning'
                            : 'destructive'
                      }
                    >
                      {t(
                        active
                          ? item.ack_at
                            ? 'mon.acknowledged'
                            : 'mon.firing'
                          : closedLabels[item.reason],
                      )}
                    </Badge>
                    {item.missing && (
                      <div className="mt-1 text-xs text-muted-foreground">
                        {t('mon.unavailable')}
                      </div>
                    )}
                    {item.silenced && (
                      <div className="mt-1 text-xs text-muted-foreground">
                        {t(item.resume_pending ? 'mon.resumePending' : 'mon.mutedEvent')}
                      </div>
                    )}
                    {!!item.ack_at && (
                      <div
                        className="mt-1 max-w-48 truncate text-xs text-muted-foreground"
                        title={item.ack_by}
                      >
                        {item.ack_by} {formatTimestamp(item.ack_at)}
                      </div>
                    )}
                    {isAdmin && active && item.missing && (
                      <AsyncButton
                        size="xs"
                        variant="outline"
                        disabled={!!loadError}
                        className="mt-1"
                        confirm={{
                          title: t('mon.closeMissing') + ' · #' + item.id,
                          description: t('mon.closeHint'),
                        }}
                        onClick={async () => {
                          try {
                            await api.post(eventsPath + '/' + item.id + '/close', {});
                          } finally {
                            refresh();
                          }
                        }}
                      >
                        {t('mon.closeMissing')}
                      </AsyncButton>
                    )}
                    {isAdmin && active && !item.ack_at && (
                      <AsyncButton
                        variant="outline"
                        size="xs"
                        className="ml-2"
                        disabled={!!loadError}
                        confirm={{
                          title: t('mon.ack') + ' · #' + item.id,
                          description: t('mon.ackHint'),
                        }}
                        onClick={async () => {
                          try {
                            await api.post(eventsPath + '/' + item.id + '/ack', {});
                          } finally {
                            refresh();
                          }
                        }}
                      >
                        {t('mon.ack')}
                      </AsyncButton>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        {(cursor || Number(items?.length) > 10) && (
          <div className="flex items-center justify-end gap-2 border-t p-2">
            <Button
              size="sm"
              variant="outline"
              disabled={!cursor}
              onClick={() => setCursors((c) => c.slice(0, -1))}
            >
              {t('common.previousPage')}
            </Button>
            <span className="text-sm tabular-nums">{cursors.length + 1}</span>
            <Button
              size="sm"
              variant="outline"
              disabled={!items || items.length <= 10 || !!loadError}
              onClick={() => items && setCursors((c) => [...c, items[9].id])}
            >
              {t('common.nextPage')}
            </Button>
          </div>
        )}
        <DialogPresence>
          {incident && (
            <AlertEvidence
              item={items?.find((e) => e.id === incident.id) ?? incident}
              close={() => inspect(undefined)}
            />
          )}
        </DialogPresence>
        <DialogPresence>
          {selected && isAdmin && (
            <AlertDeliveries
              item={selected}
              close={() => {
                select(undefined);
                refresh();
              }}
            />
          )}
        </DialogPresence>
      </CardContent>
    </Card>
  );
}
