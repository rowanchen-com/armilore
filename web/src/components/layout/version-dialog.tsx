import { useEffect, useState } from 'react';

import { AsyncButton } from '@/components/async-button';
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
  channel: 'dev' | 'stable' | 'local';
  build_id: string | null;
  commit: string | null;
  built_at: string | null;
  runtime: string;
  os: string;
  release_notes: string;
}

interface UpdateInfo {
  latest: string;
  build_id: string | null;
  has_update: boolean;
}

interface VersionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Version from the session, shown until `/version` responds. */
  fallbackVersion?: string;
}

export function VersionDialog({ open, onOpenChange, fallbackVersion }: VersionDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <VersionDetails fallbackVersion={fallbackVersion} />
      </DialogContent>
    </Dialog>
  );
}

function VersionDetails({ fallbackVersion }: Pick<VersionDialogProps, 'fallbackVersion'>) {
  const { t } = useI18n();
  const [info, setInfo] = useState<VersionInfo | null>(null);
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    api
      .get<VersionInfo>('/version', true)
      .then((value) => {
        if (active) setInfo(value);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, []);

  async function check() {
    setFailed(false);
    setUpdate(null);
    try {
      setUpdate(await api.get<UpdateInfo>('/version/check', true));
    } catch {
      setFailed(true);
    }
  }

  return (
    <>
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
          {info && <Badge variant="outline">{info.channel}</Badge>}
        </div>
        {info?.build_id && (
          <div className="flex flex-wrap justify-between gap-1 font-mono text-xs text-muted-foreground">
            <span>
              #{info.build_id} · {info.commit?.slice(0, 12)}
            </span>
            {info.built_at && (
              <time dateTime={info.built_at}>{new Date(info.built_at).toLocaleString()}</time>
            )}
          </div>
        )}
        {update?.has_update && (
          <div className="flex items-center justify-between rounded-md border border-border-strong bg-muted/50 p-3.5">
            <div>
              <div className="text-xs text-muted-foreground">{t('set.latestVersion')}</div>
              <div className="mt-0.5 font-mono text-title font-semibold tabular-nums">
                v{update.latest}
                {update.build_id && ` · #${update.build_id}`}
              </div>
            </div>
            <Badge variant="default">{t('set.updateAvailable')}</Badge>
          </div>
        )}
        {info?.channel === 'dev' || info?.channel === 'stable' ? (
          <div className="flex items-center justify-between gap-2">
            <AsyncButton variant="outline" size="sm" onClick={check}>
              {t('set.checkUpdate')}
            </AsyncButton>
            {update && !update.has_update && <Badge variant="success">{t('set.upToDate')}</Badge>}
          </div>
        ) : (
          !failed && (
            <div className="text-subtle-foreground">
              {info?.release_notes ?? t('common.loading')}
            </div>
          )
        )}
        {failed && (
          <p role="alert" className="text-destructive">
            {t('set.updateCheckFailed')}
          </p>
        )}
      </div>
    </>
  );
}
