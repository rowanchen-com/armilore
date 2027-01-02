import { FormField, FormSection } from '@/components/common/form-section';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { SiteMaintenance } from '../site-maintenance';
import { SiteRewriteSelect } from '../site-rewrite-select';
import { useI18n } from '@/hooks/use-i18n';
import type { WorkbenchForm } from './use-workbench-form';

export function GeneralTab({
  advanced,
  change,
  site,
  spec,
  maintenance,
  setMaintenance,
  root,
  setRoot,
  runDir,
  setRunDir,
  indexes,
  setIndexes,
  rewrite,
  setRewrite,
  rewriteContent,
  setRewriteContent,
  maxBody,
  setMaxBody,
  defaultServer,
  setDefaultServer,
  maintenanceReady,
}: WorkbenchForm['general'] & { maintenanceReady: boolean }) {
  const { t } = useI18n();
  return (
    <div className="space-y-4">
      <SiteMaintenance value={maintenance} manual={!maintenanceReady} onChange={setMaintenance} />
      <FormSection>
        {site.site_type !== 'proxy' && (
          <>
            <FormField label={t('siteLink.root')}>
              <Input
                className="font-mono"
                readOnly={!!spec.subsite_parent_id}
                value={root}
                onChange={(event) => setRoot(event.target.value)}
              />
            </FormField>
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField label={t('web.runDir')}>
                <Input
                  className="font-mono"
                  value={runDir}
                  onChange={(event) => setRunDir(event.target.value.replace(/^\/+/, ''))}
                />
              </FormField>
              <FormField label={t('web.indexes')}>
                <Textarea
                  rows={5}
                  className="font-mono"
                  value={indexes}
                  onChange={(event) => setIndexes(event.target.value)}
                />
              </FormField>
            </div>
            <div className="flex flex-wrap gap-5 text-sm">
              <label className="flex items-center gap-2">
                <Switch
                  checked={advanced.autoindex}
                  onCheckedChange={(autoindex) => change({ autoindex })}
                />
                {t('wb.autoindex')}
              </label>
              {site.site_type === 'php' && (
                <label className="flex items-center gap-2">
                  <Switch
                    checked={advanced.open_basedir}
                    onCheckedChange={(open_basedir) => change({ open_basedir })}
                  />
                  {t('wb.isolate')} · open_basedir
                </label>
              )}
            </div>
            <SiteRewriteSelect
              content={rewriteContent}
              onEdit={setRewriteContent}
              kind={site.site_type}
              label={t('wb.rewritePreset')}
              value={rewrite}
              onChange={setRewrite}
            />
          </>
        )}
        <div className="grid grid-cols-1 items-end gap-4 sm:grid-cols-2">
          <FormField label={t('wb.maxBodySize')}>
            <Input
              value={maxBody}
              onChange={(e) => setMaxBody(e.target.value)}
              placeholder="64m"
              className="font-mono"
            />
          </FormField>
          <label className="flex h-control cursor-pointer items-center justify-between gap-3 rounded-md border border-border/80 bg-card px-3.5 text-sm font-medium select-none">
            <span>{t('wb.defaultServer')}</span>
            <Switch checked={defaultServer} onCheckedChange={setDefaultServer} />
          </label>
        </div>
      </FormSection>
    </div>
  );
}
