import { useId } from 'react';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { ProjectPreview, type ProjectBackupPlan } from '@/components/backups/project-backup';
import type { useDeploymentReview } from '@/hooks/use-deployment-review';

export type BackupMode = 'none' | 'settings' | 'directory';

export function UpgradeBackupField({
  mode,
  disabled,
  preview,
  onChange,
}: {
  mode: BackupMode;
  disabled: boolean;
  preview: ReturnType<typeof useDeploymentReview<ProjectBackupPlan>>;
  onChange: (mode: BackupMode) => void;
}) {
  const id = useId();
  const { t } = useI18n();
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{t('apps.beforeUpgrade')}</Label>
      <NativeSelect
        id={id}
        disabled={disabled}
        value={mode}
        onChange={(e) => onChange(e.target.value as BackupMode)}
      >
        <NativeSelectOption value="none">{t('apps.skipArchive')}</NativeSelectOption>
        <NativeSelectOption value="settings">{t('apps.backupConfigOnly')}</NativeSelectOption>
        <NativeSelectOption value="directory">{t('apps.backupProject')}</NativeSelectOption>
      </NativeSelect>
      {mode === 'settings' && (
        <p className="text-sm text-muted-foreground">{t('apps.upgradeBackupHint')}</p>
      )}
      {mode === 'directory' && <ProjectPreview preview={preview} disabled={disabled} upgrade />}
    </div>
  );
}
