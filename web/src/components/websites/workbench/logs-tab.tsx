import { useState } from 'react';
import { FileLogPanel } from '@/components/logs/file-log-panel';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/hooks/use-i18n';
import type { Website } from '../types';

export function LogsTab({ site }: { site: Website }) {
  const { t } = useI18n();
  const [kind, setKind] = useState<'access' | 'error'>('access');
  return (
    <FileLogPanel siteViewer kind={kind} value={String(site.id)}>
      <Tabs value={kind} onValueChange={(tab) => setKind(tab === 'error' ? 'error' : 'access')}>
        <TabsList>
          <TabsTrigger value="access">{t('web.accessLog')}</TabsTrigger>
          <TabsTrigger value="error">{t('web.errorLog')}</TabsTrigger>
        </TabsList>
      </Tabs>
    </FileLogPanel>
  );
}
