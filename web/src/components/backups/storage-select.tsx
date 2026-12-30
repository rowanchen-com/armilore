import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { storageKinds, type StorageTarget } from '@/lib/backups/storage';

export function StorageSelect({
  targets,
  value,
  onChange,
  disabled,
  className,
}: {
  targets: StorageTarget[];
  value: number;
  onChange: (id: number) => void;
  disabled?: boolean;
  className?: string;
}) {
  const { t } = useI18n();
  return (
    <NativeSelect
      wrapperClassName={className}
      aria-label={t('bk.storage')}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(Number(e.target.value))}
    >
      <NativeSelectOption value={0}>{t('bk.localOnly')}</NativeSelectOption>
      {value > 0 && !targets.some((item) => item.id === value) && (
        <NativeSelectOption disabled value={value}>
          #{value} · {t('common.refresh')}
        </NativeSelectOption>
      )}
      {targets.map((item) => (
        <NativeSelectOption key={item.id} value={item.id}>
          {item.name} · {storageKinds[item.kind]}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}
