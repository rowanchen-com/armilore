import { ArrowsClockwise } from '@phosphor-icons/react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';

export function HostPriorityBadge({ priority }: { priority: string }) {
  const { t } = useI18n();
  switch (priority) {
    case 'emerg':
    case 'alert':
    case 'crit':
    case 'error':
      return <Badge variant="destructive">{t('logs.prio.error')}</Badge>;
    case 'warning':
      return <Badge variant="warning">{t('logs.prio.warning')}</Badge>;
    case 'debug':
      return (
        <Badge variant="secondary" dot>
          {t('logs.prio.debug')}
        </Badge>
      );
    default:
      return (
        <Badge variant="default" dot>
          {t('logs.prio.info')}
        </Badge>
      );
  }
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

export function RefreshIconButton({
  loading,
  onClick,
}: {
  loading: boolean;
  onClick: () => void;
}) {
  const { t } = useI18n();
  return (
    <Button
      type="button"
      variant="outline"
      size="icon-sm"
      disabled={loading}
      onClick={onClick}
      title={t('common.refresh')}
      aria-label={t('common.refresh')}
    >
      {loading ? (
        <Spinner className="size-3.5" />
      ) : (
        <ArrowsClockwise weight="regular" className="size-3.5" />
      )}
    </Button>
  );
}
