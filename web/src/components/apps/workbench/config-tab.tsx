import { ArrowCounterClockwise as RotateCcw, FloppyDisk as Save } from '@phosphor-icons/react';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/hooks/use-i18n';
import type { NativeAppProfile } from '@/lib/app-catalog';

interface WorkbenchConfigTabProps {
  appId: string;
  isPhp: boolean;
  profile: NativeAppProfile | null;
  configTarget: 'primary' | 'secondary';
  rawPrimary: string;
  rawSecondary: string;
  isAdmin: boolean;
  savingConfig: boolean;
  onTargetChange: (target: 'primary' | 'secondary') => void;
  onChangeContent: (next: string) => void;
  onReload: () => void;
  onSave: () => void;
}

export function WorkbenchConfigTab({
  appId,
  isPhp,
  profile,
  configTarget,
  rawPrimary,
  rawSecondary,
  isAdmin,
  savingConfig,
  onTargetChange,
  onChangeContent,
  onReload,
  onSave,
}: WorkbenchConfigTabProps) {
  const { t } = useI18n();

  return (
    <div className="space-y-3.5">
      <Alert variant="warning">
        <AlertDescription className="text-xs">
          {appId === 'nginx'
            ? t('apps.native.configWarningNginx')
            : t('apps.native.configWarning')}
        </AlertDescription>
      </Alert>

      <div className="flex flex-wrap items-center justify-between gap-2">
        {isPhp && profile?.secondary_config_path ? (
          <Tabs
            value={configTarget}
            onValueChange={(v) => onTargetChange(v === 'secondary' ? 'secondary' : 'primary')}
          >
            <TabsList>
              <TabsTrigger value="primary">{t('apps.native.phpIni')}</TabsTrigger>
              <TabsTrigger value="secondary">{t('apps.native.phpFpm')}</TabsTrigger>
            </TabsList>
          </Tabs>
        ) : (
          <span className="truncate font-mono text-xs text-muted-foreground">
            {profile?.config_path}
          </span>
        )}

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={savingConfig}
            onClick={onReload}
          >
            <RotateCcw weight="regular" className="size-3.5" />
            {t('apps.native.reloadConfig')}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!isAdmin || !profile?.editable || savingConfig}
            onClick={onSave}
          >
            {savingConfig ? <Spinner /> : <Save className="size-3.5" />}
            {t('apps.native.saveConfig')}
          </Button>
        </div>
      </div>

      <Textarea
        value={configTarget === 'secondary' ? rawSecondary : rawPrimary}
        disabled={!isAdmin || !profile?.editable || savingConfig}
        rows={20}
        spellCheck={false}
        onChange={(e) => onChangeContent(e.target.value)}
        className="font-mono text-xs leading-relaxed"
      />
    </div>
  );
}
