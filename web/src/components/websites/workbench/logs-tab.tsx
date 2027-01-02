import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import type { WorkbenchForm } from './use-workbench-form';
import { useState } from 'react';
import { FileLogPanel } from '@/components/logs/file-log-panel';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/hooks/use-i18n';
import type { Website } from '../types';

export function LogsTab({
  site,
  advanced,
  change,
}: { site: Website } & Partial<WorkbenchForm['options']>) {
  const { t } = useI18n();
  const [kind, setKind] = useState<'access' | 'error'>('access');
  return (
    <>
      {advanced && change && site.site_type !== 'stream' && (
        <div className="mb-3 flex flex-wrap items-center gap-4 text-sm">
          <label className="flex items-center gap-2">
            <Switch
              checked={!advanced.disable_access_log}
              onCheckedChange={(v) => change({ disable_access_log: !v })}
            />
            {t('web.accessLog')}
          </label>
          <label className="flex items-center gap-2">
            <Switch
              checked={!advanced.disable_error_log}
              onCheckedChange={(v) => change({ disable_error_log: !v })}
            />
            {t('web.errorLog')}
          </label>
          <label className="flex items-center gap-2">
            {t('wb.rotate')}
            <Input
              className="w-24"
              type="number"
              min={0}
              max={365}
              value={advanced.log_retention_days}
              onChange={(e) => change({ log_retention_days: Number(e.target.value) })}
            />
          </label>
        </div>
      )}
      <FileLogPanel siteViewer kind={kind} value={String(site.id)}>
        <Tabs value={kind} onValueChange={(tab) => setKind(tab === 'error' ? 'error' : 'access')}>
          <TabsList>
            <TabsTrigger value="access">{t('web.accessLog')}</TabsTrigger>
            <TabsTrigger value="error">{t('web.errorLog')}</TabsTrigger>
          </TabsList>
        </Tabs>
      </FileLogPanel>
    </>
  );
}
