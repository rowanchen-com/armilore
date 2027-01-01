import { Badge } from '@/components/ui/badge';
import { useI18n } from '@/hooks/use-i18n';
import type { LogPriority } from '@/lib/log-utils';

export function HostPriorityBadge({ priority }: { priority: LogPriority }) {
  const { t } = useI18n();
  const variant = {
    emerg: 'destructive',
    alert: 'destructive',
    crit: 'destructive',
    error: 'destructive',
    warning: 'warning',
    notice: 'outline',
    info: 'default',
    debug: 'secondary',
  } as const;
  return <Badge variant={variant[priority]}>{t(`logs.prio.${priority}`)}</Badge>;
}
