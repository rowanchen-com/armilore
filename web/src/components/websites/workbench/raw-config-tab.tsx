import { lazy, Suspense } from 'react';
import { ConfigEditorLoading } from '@/components/common/config-editor-loading';
import { TextDiff } from '@/components/common/text-diff';
import { CopyButton } from '@/components/common/copy-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/hooks/use-i18n';
import type { SiteSpec } from '../types';
import type { WorkbenchConfig } from './use-workbench-config';

const ConfigEditor = lazy(() => import('@/components/common/config-editor'));

interface Props {
  config: WorkbenchConfig;
  spec: SiteSpec;
  maintenanceActive: boolean;
}

export function RawConfigTab({ config, spec, maintenanceActive }: Props) {
  const { t } = useI18n();
  const {
    baseline,
    previous,
    issue,
    stale,
    revision,
    rawPath,
    rawDirty,
    compare,
    setCompare,
    rawContent,
    setRawContent,
    siteRevision,
    reset,
  } = config;
  if (maintenanceActive)
    return (
      <div className="grid grid-cols-1 gap-3">
        <Alert>
          <AlertDescription>{t('maint.readOnly')}</AlertDescription>
        </Alert>
        <pre className="max-h-[42dvh] overflow-auto rounded-md border bg-muted p-3 text-xs">
          {baseline}
        </pre>
      </div>
    );
  return (
    <div className="space-y-3">
      <Alert variant="warning" className="text-xs">
        <AlertDescription>
          {t('wb.rawWarning')}
          {previous?.project ? (
            <span className="block">
              {t('project.return')} · {previous.project.name} · 127.0.0.1:
              {previous.project.port}
            </span>
          ) : (
            spec.project && (
              <span className="block">{t('project.detach', { name: spec.project.name })}</span>
            )
          )}
        </AlertDescription>
      </Alert>
      {!revision && !issue && !stale && <ConfigEditorLoading />}
      {revision && (
        <>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="min-w-0 flex-1 break-all font-mono text-xs text-muted-foreground">
              {rawPath}
            </span>
            <CopyButton text={rawPath} variant="ghost" size="icon-sm" />
            {previous ? (
              <span className="font-medium">{t('web.comparePrevious')}</span>
            ) : (
              rawDirty && (
                <Button size="sm" variant="outline" onClick={() => setCompare(!compare)}>
                  {t(compare ? 'common.edit' : 'web.compareDraft')}
                </Button>
              )
            )}
          </div>
          {(previous || compare) && (
            <TextDiff original={baseline} modified={previous?.content ?? rawContent} />
          )}
          <div hidden={!!previous || compare}>
            <Suspense fallback={<ConfigEditorLoading />}>
              <ConfigEditor
                syntax="nginx"
                key={siteRevision + '-' + reset}
                initial={rawContent}
                onChange={setRawContent}
              />
            </Suspense>
          </div>
        </>
      )}
    </div>
  );
}
