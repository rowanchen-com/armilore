import { Badge } from '@/components/ui/badge';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import type { StoreSettings } from '@/lib/apps/types';
import { formatTimestamp } from '@/lib/format';

const states = {
  idle: ['apps.storeSettings.statusIdle', 'secondary'],
  syncing: ['apps.storeSettings.statusSyncing', 'info'],
  success: ['apps.storeSettings.statusSuccess', 'success'],
  local: ['apps.storeSettings.statusLocal', 'secondary'],
  offline: ['apps.storeSettings.statusOffline', 'success'],
  degraded: ['apps.storeSettings.statusDegraded', 'warning'],
  paused: ['apps.storeSettings.statusPaused', 'warning'],
  failed: ['apps.storeSettings.statusFailed', 'destructive'],
  interrupted: ['tasks.interrupted', 'warning'],
} as const;

export function StoreSyncBadge({ status, details }: { status: string; details: StoreSettings }) {
  const { t } = useI18n();
  const syncing = status === 'syncing';
  let latest = Object.hasOwn(states, status) ? states[status as keyof typeof states] : states.idle;
  if (status === 'success' && details.last_sync_mode === 'local') latest = states.local;
  if (status === 'success' && details.last_sync_mode === 'offline') latest = states.offline;
  if (status === 'degraded' && details.auto_sync_state !== 'retrying') latest = states.failed;
  const schedule =
    details.auto_sync_state === 'paused'
      ? states.paused
      : details.auto_sync_state === 'retrying'
        ? states.degraded
        : null;
  const warning = !syncing && schedule && schedule !== latest ? schedule : null;
  const [label, variant] = latest;
  const description = [
    t('apps.storeSettings.repoTitle'),
    t(latest[0]),
    warning && t(warning[0]),
    details.last_sync_at
      ? t('apps.storeSettings.lastSync') + ' ' + formatTimestamp(details.last_sync_at)
      : t('apps.storeSettings.neverSynced'),
    details.next_auto_sync_at > 0 &&
      t('apps.storeSettings.nextAutoSync') + ' ' + formatTimestamp(details.next_auto_sync_at),
    details.last_sync_commit,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <>
      <Badge
        variant={variant}
        className="min-w-0 max-w-full"
        title={description}
        aria-label={description}
      >
        {syncing && <Spinner aria-hidden className="size-3.5" />}
        <span className="truncate">{t(label)}</span>
      </Badge>
      {warning && <Badge variant={warning[1]}>{t(warning[0])}</Badge>}
    </>
  );
}
