import { useEffect, useState } from 'react';

import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useI18n } from '@/hooks/use-i18n';
import { api } from '@/lib/api';

/** Payload of `GET /version`. */
interface VersionInfo {
  version: string;
  latest: string;
  has_update: boolean;
  runtime: string;
  os: string;
  release_notes: string;
}

interface VersionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Version from the session, shown until `/version` responds. */
  fallbackVersion?: string;
}

export function VersionDialog({ open, onOpenChange, fallbackVersion }: VersionDialogProps) {
  const { t } = useI18n();
  const [info, setInfo] = useState<VersionInfo | null>(null);

  useEffect(() => {
    if (!open || info) return;
    api
      .get<VersionInfo>('/version', true)
      .then(setInfo)
      .catch(() => {});
  }, [open, info]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('set.updateTitle')}</DialogTitle>
          <DialogDescription>{info ? `${info.runtime} · ${info.os}` : '\u00a0'}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <div className="flex items-center justify-between rounded-md border bg-muted p-3.5">
            <div>
              <div className="text-xs text-muted-foreground">{t('set.currentVersion')}</div>
              <div className="mt-0.5 font-mono text-title font-semibold tabular-nums">
                v{info?.version ?? fallbackVersion}
              </div>
            </div>
            {/* No verdict until `/version` has answered. */}
            {info && !info.has_update && <Badge variant="success">{t('set.upToDate')}</Badge>}
          </div>
          {info?.has_update && (
            <div className="flex items-center justify-between rounded-md border border-border-strong bg-muted/50 p-3.5">
              <div>
                <div className="text-xs text-muted-foreground">{t('set.latestVersion')}</div>
                <div className="mt-0.5 font-mono text-title font-semibold tabular-nums">
                  {info.latest ? `v${info.latest}` : '—'}
                </div>
              </div>
              <Badge variant="default">{t('set.updateAvailable')}</Badge>
            </div>
          )}
          <div className="rounded-md border p-3.5 text-subtle-foreground">
            {info?.release_notes ?? t('common.loading')}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
