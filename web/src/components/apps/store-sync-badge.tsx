import { ArrowsClockwise } from '@phosphor-icons/react';
import { Badge } from '@/components/ui/badge';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import type { SyncDetails } from '@/lib/apps/types';
import { formatTimestamp } from '@/lib/format';

const states = {
  idle: ['apps.storeSettings.statusIdle', 'secondary'],
  syncing: ['apps.storeSettings.statusSyncing', 'secondary'],
  success: ['apps.storeSettings.statusSuccess', 'success'],
  local: ['apps.storeSettings.statusLocal', 'secondary'],
  degraded: ['apps.storeSettings.statusDegraded', 'warning'],
  paused: ['apps.storeSettings.statusPaused', 'warning'],
  failed: ['apps.storeSettings.statusFailed', 'destructive'],
  interrupted: ['tasks.interrupted', 'warning'],
} as const;

export function StoreSyncBadge({
  status,
  details,
  compact = false,
}: {
  status: string;
  details: SyncDetails;
  compact?: boolean;
}) {
  const { t } = useI18n();
  const syncing = status === 'syncing';
  let latest = Object.hasOwn(states, status) ? states[status as keyof typeof states] : states.idle;
  if (status === 'success' && details.last_sync_mode === 'local') latest = states.local;
  if (status === 'degraded' && details.auto_sync_state !== 'retrying') latest = states.failed;
  const schedule =
    details.auto_sync_state === 'paused'
      ? states.paused
      : details.auto_sync_state === 'retrying'
        ? states.degraded
        : null;
  const warning = !syncing && schedule && schedule !== latest ? schedule : null;
  const [label, variant] = compact && warning ? warning : latest;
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
        {syncing ? (
          <Spinner className="size-3" />
        ) : (
          compact && <ArrowsClockwise className="size-3" />
        )}
        <span className={compact ? 'max-w-36 truncate' : 'truncate'}>{t(label)}</span>
      </Badge>
      {!compact && warning && <Badge variant={warning[1]}>{t(warning[0])}</Badge>}
    </>
  );
}
