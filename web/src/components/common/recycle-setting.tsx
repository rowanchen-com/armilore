import { useI18n } from '@/hooks/use-i18n';
import { Switch } from '@/components/ui/switch';
import { useRecycleSetting } from '@/hooks/use-recycle-setting';
export function RecycleSetting({
  setting,
  compact = false,
}: {
  setting: ReturnType<typeof useRecycleSetting>;
  compact?: boolean;
}) {
  const { t } = useI18n();
  return (
    <label
      title={setting.error || t('fs.recycleDefault')}
      className="flex items-center justify-between gap-2"
    >
      {!compact && <span className="font-medium">{t('fs.recycleDefault')}</span>}
      <Switch
        aria-label={t('fs.recycleDefault')}
        disabled={setting.disabled}
        checked={setting.enabled}
        onCheckedChange={setting.update}
      />
    </label>
  );
}

export function FileDefaults() {
  const setting = useRecycleSetting();
  return <RecycleSetting setting={setting} />;
}
