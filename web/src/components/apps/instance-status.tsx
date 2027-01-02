import { Badge } from '@/components/ui/badge';
import { useI18n } from '@/hooks/use-i18n';
import { formatTimestamp } from '@/lib/format';
import type { InstalledAppInstance } from '@/lib/apps/types';

const states = {
  running: ['success', 'apps.status.running'],
  stopped: ['secondary', 'apps.status.stopped'],
  error: ['destructive', 'apps.status.error'],
  unknown: ['outline', 'apps.status.unknown'],
  starting: ['info', 'apps.status.starting'],
  paused: ['secondary', 'apps.status.paused'],
  installed: ['secondary', 'apps.status.installed'],
  absent: ['warning', 'apps.status.absent'],
} as const;

export function InstanceStatus({
  instance,
  className,
}: {
  instance: Partial<Pick<InstalledAppInstance, 'service_status' | 'last_probed_at'>>;
  className?: string;
}) {
  const { t } = useI18n();
  const key = instance.service_status ?? 'unknown';
  const [variant, label] = Object.hasOwn(states, key)
    ? states[key as keyof typeof states]
    : states.unknown;
  const text = t(label);
  return (
    <Badge
      variant={variant}
      className={className}
      title={
        instance.last_probed_at
          ? text +
            ' · ' +
            t('apps.status.checked', { time: formatTimestamp(instance.last_probed_at) })
          : text
      }
    >
      <span className="truncate">{text}</span>
    </Badge>
  );
}
