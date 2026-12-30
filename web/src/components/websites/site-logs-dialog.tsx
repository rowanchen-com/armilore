import { useState } from 'react';

import { FileLogPanel } from '@/components/logs/file-log-panel';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/hooks/use-i18n';
import type { Website } from './types';

export function SiteLogsDialog({ site, onClose }: { site: Website; onClose: () => void }) {
  const { t } = useI18n();
  const [kind, setKind] = useState<'access' | 'error'>('access');
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-6xl">
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">
            {t('web.logs')} · {site.primary_domain}
          </DialogTitle>
        </DialogHeader>
        <FileLogPanel kind={kind} value={String(site.id)}>
          <Tabs value={kind} onValueChange={(tab) => setKind(tab === 'error' ? 'error' : 'access')}>
            <TabsList>
              <TabsTrigger value="access">{t('web.accessLog')}</TabsTrigger>
              <TabsTrigger value="error">{t('web.errorLog')}</TabsTrigger>
            </TabsList>
          </Tabs>
        </FileLogPanel>
      </DialogContent>
    </Dialog>
  );
}
