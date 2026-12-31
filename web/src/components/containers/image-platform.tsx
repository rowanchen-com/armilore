import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
export function ImagePlatform({ disabled = false }: { disabled?: boolean }) {
  const { t } = useI18n();
  return (
    <label className="grid gap-1.5 text-sm font-medium">
      {t('containers.platform')}
      <NativeSelect name="platform" disabled={disabled}>
        <NativeSelectOption value="">{t('containers.defaultPlatform')}</NativeSelectOption>
        {[
          'linux/amd64',
          'linux/arm64',
          'linux/arm/v7',
          'linux/386',
          'linux/ppc64le',
          'linux/s390x',
          'linux/riscv64',
        ].map((value) => (
          <NativeSelectOption key={value} value={value}>
            {value}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </label>
  );
}
