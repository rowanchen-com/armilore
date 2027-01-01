import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { refreshIntervals } from '@/hooks/use-refresh-preferences';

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
      title={t('logs.autoRefresh')}
      value={String(value)}
      wrapperClassName="w-[104px]"
      onChange={(e) => onChange(Number(e.target.value))}
    >
      {refreshIntervals.map((seconds) => (
        <NativeSelectOption key={seconds} value={seconds}>
          {seconds ? `${seconds}s` : t('logs.refreshOff')}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}
