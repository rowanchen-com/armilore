import type { ContainerUsage } from '@/lib/docker/api';
import { useI18n } from '@/hooks/use-i18n';
export function ContainerUsageCell({
  sample,
  loading,
  onClick,
}: {
  sample?: ContainerUsage;
  loading: boolean;
  onClick?: () => void;
}) {
  const { t } = useI18n();
  const cpu = sample?.CPUPerc;
  const ram = sample?.MemUsage?.split('/')[0].trim();
  const pct = Number.parseFloat(sample?.MemPerc ?? '');
  const title = sample
    ? [
        t('dash.cpu') + ' ' + (cpu || '—'),
        t('dash.memory') + ' ' + sample.MemUsage + ' (' + sample.MemPerc + ')',
        t('containers.netIO') + ' ' + sample.NetIO,
        t('containers.blockIO') + ' ' + sample.BlockIO,
        t('containers.pids') + ' ' + sample.PIDs,
      ].join('\n')
    : t('containers.stats');
  return (
    <button
      type="button"
      className="group/usage grid w-full min-w-28 cursor-pointer gap-1 rounded text-left tabular-nums focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default"
      disabled={!onClick}
      onClick={onClick}
      title={title}
      aria-busy={loading}
    >
      <span className="flex items-baseline justify-between gap-3 text-xs">
        <span className="text-muted-foreground">CPU</span>
        <span className="font-medium group-hover/usage:underline">
          {cpu || (loading ? '…' : '—')}
        </span>
      </span>
      <span className="flex items-baseline justify-between gap-3 text-xs">
        <span className="text-muted-foreground">{t('dash.memory')}</span>
        <span className="font-medium whitespace-nowrap">{ram || (loading ? '…' : '—')}</span>
      </span>
      <span className="block h-1 overflow-hidden rounded-full bg-border" aria-hidden="true">
        {Number.isFinite(pct) && (
          <span
            className={
              pct >= 90
                ? 'block h-full rounded-full bg-destructive'
                : 'block h-full rounded-full bg-sky-600 transition-[width] motion-reduce:transition-none dark:bg-sky-400'
            }
            style={{ width: Math.max(0, Math.min(100, pct)) + '%' }}
          />
        )}
      </span>
    </button>
  );
}
