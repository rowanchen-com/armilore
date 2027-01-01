import { lazy, Suspense, useState, type ReactNode } from 'react';
import { ArrowCounterClockwise as RotateCcw, FloppyDisk as Save } from '@phosphor-icons/react';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { TextDiff } from '@/components/common/text-diff';
import { ConfigEditorLoading } from '@/components/common/config-editor-loading';
import { useI18n } from '@/hooks/use-i18n';
import type { WorkbenchProfile } from '@/lib/apps/types';

const ConfigEditor = lazy(() => import('@/components/common/config-editor'));

interface WorkbenchConfigTabProps {
  profile: WorkbenchProfile | null;
  configTarget: 'primary' | 'secondary';
  rawPrimary: string;
  rawSecondary: string;
  isAdmin: boolean;
  savingConfig: boolean;
  onTargetChange: (target: 'primary' | 'secondary') => void;
  onChangeContent: (next: string) => void;
  onReload: () => void;
  onSave: () => void;
  history?: ReactNode;
}

export function WorkbenchConfigTab({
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
  history,
}: WorkbenchConfigTabProps) {
  const { t } = useI18n();
  const [compare, setCompare] = useState(false);
  const primaryChanged = !!profile && rawPrimary !== profile.config_content;
  const secondaryChanged = !!profile && rawSecondary !== profile.secondary_config_content;
  const count = Number(primaryChanged) + Number(secondaryChanged);
  const overrides = [...new Set(Object.values(profile?.tune_sources ?? {}))];
  const secondary = configTarget === 'secondary';
  const fields =
    profile?.tune_fields?.filter((item) => (item.target === 'secondary') === secondary) ?? [];
  const syntax = fields.some((item) => item.format === 'terminated')
    ? 'nginx'
    : fields.some(
          (item) =>
            item.format === 'ini' || item.format === 'section_ini' || item.format === 'quoted',
        )
      ? 'ini'
      : 'plain';
  const draft = secondary ? rawSecondary : rawPrimary;
  const original = secondary ? profile?.secondary_config_content : profile?.config_content;

  return (
    <div className="space-y-3.5">
      <Alert variant="warning">
        <AlertDescription className="text-sm">
          {profile?.check_on_save
            ? t('apps.workbench.configChecked')
            : t('apps.workbench.configWarning')}
        </AlertDescription>
        {overrides.length > 0 && (
          <AlertDescription className="break-all">
            {t('apps.workbench.overrides')} <code>{overrides.join(', ')}</code>
          </AlertDescription>
        )}
      </Alert>

      <div className="flex flex-wrap items-center justify-between gap-2">
        {profile?.secondary_config_path ? (
          <Tabs
            value={configTarget}
            onValueChange={(v) => onTargetChange(v === 'secondary' ? 'secondary' : 'primary')}
          >
            <TabsList>
              <TabsTrigger value="primary">
                {profile.config_path.split('/').at(-1)}
                {primaryChanged && ' •'}
              </TabsTrigger>
              <TabsTrigger value="secondary">
                {profile.secondary_label || profile.secondary_config_path.split('/').at(-1)}
                {secondaryChanged && ' •'}
              </TabsTrigger>
            </TabsList>
          </Tabs>
        ) : (
          <span className="truncate font-mono text-sm text-muted-foreground">
            {profile?.config_path}
          </span>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {history}
          <Button
            variant={compare ? 'secondary' : 'outline'}
            aria-pressed={compare}
            disabled={!count || savingConfig}
            onClick={() => setCompare(!compare)}
          >
            {t('web.compareDraft')}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="default"
            disabled={savingConfig}
            onClick={onReload}
          >
            <RotateCcw weight="regular" className="size-3.5" />
            {t('apps.workbench.reloadConfig')}
          </Button>
          <Button
            type="button"
            size="default"
            disabled={!isAdmin || !profile?.editable || savingConfig || !count}
            onClick={onSave}
          >
            {savingConfig ? <Spinner /> : <Save className="size-3.5" />}
            {count > 1 ? t('apps.workbench.saveBoth') : t('apps.workbench.saveConfig')}
          </Button>
        </div>
      </div>

      {profile && (
        <>
          {compare && count > 0 && <TextDiff original={original ?? ''} modified={draft} />}
          <div hidden={compare && count > 0}>
            <Suspense fallback={<ConfigEditorLoading />}>
              <ConfigEditor
                key={configTarget + profile.config_revision}
                syntax={syntax}
                initial={draft}
                onChange={onChangeContent}
                readOnly={!isAdmin || !profile.editable || savingConfig}
              />
            </Suspense>
          </div>
        </>
      )}
    </div>
  );
}
