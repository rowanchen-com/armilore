import { StatusBadge } from '@/components/common/status-badge';
import { useI18n } from '@/hooks/use-i18n';
import { formatTimestamp } from '@/lib/format';
import type { InstalledAppInstance } from '@/lib/apps/types';

export function InstanceStatus({
  instance,
  className,
}: {
  instance: Partial<Pick<InstalledAppInstance, 'service_status' | 'last_probed_at'>>;
  className?: string;
}) {
  const { t } = useI18n();
  return (
    <StatusBadge
      status={'app.' + (instance.service_status ?? 'unknown')}
      className={className}
      title={
        instance.last_probed_at
          ? t('apps.status.checked', { time: formatTimestamp(instance.last_probed_at) })
          : undefined
      }
    />
  );
}
