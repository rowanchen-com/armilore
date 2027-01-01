import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useI18n } from '@/hooks/use-i18n';
import type { Website } from './types';
import { LogsTab } from './workbench/logs-tab';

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
          <LogsTab site={site} />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
