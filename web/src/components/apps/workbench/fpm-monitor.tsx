import { useCallback, useState } from 'react';
import { RefreshButton } from '@/components/common/refresh-button';
import { SettingSwitch } from '@/components/common/setting-switch';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/hooks/use-i18n';
import { usePanelCacheState } from '@/hooks/use-panel-cache-state';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { formatTimestamp } from '@/lib/format';
import { unquote } from './fpm-tuning';
import { LogReader } from './logs-tab';

const metrics = {
  active_processes: 'apps.fpm.active',
  idle_processes: 'apps.fpm.idle',
  total_processes: 'apps.fpm.total',
  accepted_conn: 'apps.fpm.accepted',
  listen_queue: 'apps.fpm.queue',
  max_listen_queue: 'apps.fpm.peakQueue',
  max_active_processes: 'apps.fpm.peakActive',
  max_children_reached: 'apps.fpm.limitReached',
  slow_requests: 'apps.fpm.slow',
} as const;

type Pool = Record<keyof typeof metrics, number> & {
  pool: string;
  process_manager: string;
  start_time: number;
};

export function FpmStatus({ installId, busy }: { installId: number; busy: boolean }) {
  const { t, locale } = useI18n();
  const [live, setLive] = usePanelCacheState('refresh', 'apps.fpm', true);
  const [sample, setSample] = useState<{ data: Pool; time: number }>();
  const { loading, loadError, refresh } = usePolling(
    useCallback(
      async (read: PollFetcher) => {
        if (busy) return;
        const data = await read<Pool>('/apps/installed/' + installId + '/fpm-status', null);
        setSample({ data, time: Date.now() / 1000 });
      },
      [busy, installId],
    ),
    { pollMs: 5000, paused: busy || !live, timeoutMs: 15000 },
  );
  return (
    <section className="space-y-4" aria-busy={loading}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">{t('apps.fpm.status')}</h3>
        <div className="flex flex-wrap items-center gap-3">
          {sample && (
            <span className="text-xs tabular-nums text-muted-foreground">
              {t('apps.status.checked', { time: formatTimestamp(sample.time) })}
            </span>
          )}
          <label className="inline-flex items-center gap-2">
            <Switch checked={live} onCheckedChange={setLive} />
            {t('containers.live')}
          </label>
          <RefreshButton loading={loading} disabled={busy} onClick={refresh} />
        </div>
      </header>
      {loadError || busy ? (
        <p role="status" className="wrap-anywhere text-muted-foreground">
          {loadError || t('apps.status.busy')}
        </p>
      ) : !sample ? (
        <p role="status">{t('common.loading')}</p>
      ) : (
        <>
          <dl className="grid gap-3 rounded-lg border px-4 py-3 sm:grid-cols-3">
            <div>
              <dt className="text-xs text-muted-foreground">{t('apps.fpm.pool')}</dt>
              <dd className="mt-1 font-mono wrap-anywhere">{sample.data.pool}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t('apps.fpm.manager')}</dt>
              <dd className="mt-1 font-mono">{sample.data.process_manager}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t('apps.fpm.started')}</dt>
              <dd className="mt-1 tabular-nums">{formatTimestamp(sample.data.start_time)}</dd>
            </div>
          </dl>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {(Object.keys(metrics) as (keyof typeof metrics)[]).map((key) => (
              <div key={key} className="rounded-lg border bg-muted/25 px-4 py-3" title={key}>
                <dt className="text-sm wrap-anywhere text-muted-foreground">{t(metrics[key])}</dt>
                <dd className="mt-1 text-xl font-medium tabular-nums wrap-anywhere">
                  {sample.data[key].toLocaleString(locale)}
                </dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </section>
  );
}

export function FpmSlowLog({
  installId,
  file,
  value,
  disabled,
  busy,
  onChange,
  onClear,
}: {
  installId: number;
  file?: string;
  value: string;
  disabled: boolean;
  busy: boolean;
  onChange: (value: string) => void;
  onClear: () => Promise<boolean | undefined>;
}) {
  const { t } = useI18n();
  const [last, setLast] = useState('5s');
  const [typing, setTyping] = useState(false);
  const threshold = unquote(value);
  const enabled = value ? !/^0[smhd]?$/.test(threshold) : typing;
  return (
    <section className="space-y-4">
      <div className="grid items-center gap-x-6 rounded-lg border p-4 sm:grid-cols-2">
        <SettingSwitch
          label={t('apps.fpm.slowLog')}
          description="slowlog"
          checked={enabled}
          disabled={disabled}
          onCheckedChange={(active) => {
            if (!active && /^[1-9]\d*[smhd]?$/.test(threshold)) setLast(threshold);
            setTyping(false);
            onChange(active ? last : '0');
          }}
        />
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor="fpm-slow-timeout" className="flex flex-wrap gap-1">
            {t('apps.fpm.slowThreshold')}
            <code className="text-xs text-muted-foreground">request_slowlog_timeout</code>
          </Label>
          <Input
            id="fpm-slow-timeout"
            placeholder="5s"
            disabled={disabled || !enabled}
            value={enabled ? value : last}
            onChange={(event) => {
              setTyping(true);
              onChange(event.target.value);
            }}
          />
        </div>
      </div>
      {file && (
        <LogReader
          path={'/apps/installed/' + installId + '/slow-log'}
          file={file}
          busy={busy}
          onClear={onClear}
        />
      )}
    </section>
  );
}
