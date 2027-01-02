import { lazy, Suspense, useState, type ReactNode } from 'react';
import { ArrowCounterClockwise as RotateCcw, FloppyDisk as Save } from '@phosphor-icons/react';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { TextDiff } from '@/components/common/text-diff';
import { ConfigEditorLoading } from '@/components/common/config-editor-loading';
import { useI18n } from '@/hooks/use-i18n';
import type { Configuration } from './use-configuration';
import { RdbRules } from './rdb-rules';

const ConfigEditor = lazy(() => import('@/components/common/config-editor'));

interface WorkbenchConfigTabProps {
  editor: Configuration;
  isAdmin: boolean;
  savingConfig: boolean;
  onReload: () => void;
  history?: ReactNode;
}

export function WorkbenchConfigTab({
  editor,
  isAdmin,
  savingConfig,
  onReload,
  history,
}: WorkbenchConfigTabProps) {
  const { t } = useI18n();
  const [compare, setCompare] = useState(false);
  const [reset, remount] = useState(0);
  const [target, setTarget] = useState('primary');
  const [poolFile, setPoolFile] = useState('secondary');
  const { profile, primaryChanged, secondaryChanged, globalChanged } = editor;
  const count = Number(primaryChanged) + Number(secondaryChanged) + Number(globalChanged);
  const overrides = [...new Set(Object.values(profile?.tune_sources ?? {}))];
  const secondary = !!profile?.secondary_config_path && target === 'secondary';
  const global = secondary && !!profile?.global_config_path && poolFile === 'global';
  const configTarget = global ? 'global' : secondary ? 'secondary' : 'primary';
  const fields =
    profile?.tune_fields?.filter((item) => (item.target === 'secondary') === secondary) ?? [];
  const syntax = global
    ? 'ini'
    : fields.some((item) => item.format === 'terminated')
      ? 'nginx'
      : fields.some(
            (item) =>
              item.format === 'ini' || item.format === 'section_ini' || item.format === 'quoted',
          )
        ? 'ini'
        : 'plain';
  const draft = global ? editor.rawGlobal : secondary ? editor.rawSecondary : editor.rawPrimary;
  const original = global
    ? profile?.global_config_content
    : secondary
      ? profile?.secondary_config_content
      : profile?.config_content;
  const onChangeContent = global
    ? editor.setRawGlobal
    : secondary
      ? editor.setRawSecondary
      : editor.setRawPrimary;
  const changed = global ? globalChanged : secondary ? secondaryChanged : primaryChanged;

  return (
    <div className="space-y-3.5">
      <Alert variant="warning">
        <AlertDescription className="text-sm">
          {profile?.check_on_save
            ? t(profile.global_config_path ? 'apps.fpm.validation' : 'apps.workbench.configChecked')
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
          <Tabs value={secondary ? 'secondary' : 'primary'} onValueChange={setTarget}>
            <TabsList>
              <TabsTrigger value="primary">
                {profile.config_path.split('/').at(-1)}
                {primaryChanged && ' •'}
              </TabsTrigger>
              <TabsTrigger value="secondary">
                {profile.global_config_path
                  ? 'FPM'
                  : profile.secondary_label || profile.secondary_config_path.split('/').at(-1)}
                {(secondaryChanged || globalChanged) && ' •'}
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
            disabled={!changed || savingConfig}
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
            disabled={
              !isAdmin ||
              !profile?.editable ||
              savingConfig ||
              !count ||
              (primaryChanged && !editor.rawPrimary.trim()) ||
              (secondaryChanged && !editor.rawSecondary.trim()) ||
              (globalChanged && !editor.rawGlobal.trim())
            }
            onClick={() => void editor.save('config')}
          >
            {savingConfig ? <Spinner /> : <Save className="size-3.5" />}
            {count === 2 ? t('apps.workbench.saveBoth') : t('apps.workbench.saveConfig')}
            {count > 2 && ` (${count})`}
          </Button>
        </div>
      </div>

      {profile && (
        <>
          {secondary && profile.global_config_path && (
            <NativeSelect
              aria-label={t('apps.tab.config')}
              value={configTarget}
              wrapperClassName="w-64 max-w-full"
              onChange={(event) => setPoolFile(event.target.value)}
            >
              <NativeSelectOption value="secondary">
                {profile.secondary_label || profile.secondary_config_path.split('/').at(-1)}
                {secondaryChanged && ' •'}
              </NativeSelectOption>
              <NativeSelectOption value="global">
                {profile.global_config_path.split('/').at(-1)}
                {globalChanged && ' •'}
              </NativeSelectOption>
            </NativeSelect>
          )}
          {compare && changed && <TextDiff original={original ?? ''} modified={draft} />}
          {!secondary && !compare && fields.some((field) => field.key === 'appendonly') && (
            <RdbRules
              content={draft}
              disabled={!isAdmin || !profile.editable || savingConfig}
              change={(value) => {
                onChangeContent(value);
                remount((x) => x + 1);
              }}
            />
          )}
          <div hidden={compare && changed}>
            <Suspense fallback={<ConfigEditorLoading />}>
              <ConfigEditor
                key={configTarget + profile.config_revision + ':' + reset}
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
