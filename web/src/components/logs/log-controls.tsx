import { Badge } from '@/components/ui/badge';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import type { LogPriority } from './log-utils';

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

export function AutoRefreshSelect({
  value,
  onChange,
}: {
  value: number;
  onChange: (sec: number) => void;
}) {
  const { t } = useI18n();
  return (
    <NativeSelect
      size="sm"
      aria-label={t('logs.autoRefresh')}
      value={String(value)}
      wrapperClassName="w-[104px]"
      onChange={(e) => onChange(Number(e.target.value))}
    >
      <NativeSelectOption value="0">{t('logs.refreshOff')}</NativeSelectOption>
      <NativeSelectOption value="5">5s</NativeSelectOption>
      <NativeSelectOption value="15">15s</NativeSelectOption>
      <NativeSelectOption value="30">30s</NativeSelectOption>
    </NativeSelect>
  );
}
