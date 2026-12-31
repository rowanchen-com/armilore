import { useState } from 'react';

import { FileLogPanel } from '@/components/logs/file-log-panel';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/hooks/use-i18n';
import type { Website } from './types';

export function SiteLogsDialog({ site, onClose }: { site: Website; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent drawer scrollable={false} className="max-w-5xl" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">
            {t('web.logs')} · {site.primary_domain}
          </DialogTitle>
        </DialogHeader>
        <DialogBody>
          <SiteLogViewer site={site} />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

export function SiteLogViewer({ site }: { site: Website }) {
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
