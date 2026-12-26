import { ArrowSquareOut, ArrowsClockwise, DownloadSimple } from '@phosphor-icons/react';
import { formatBytes } from '@/lib/format';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useI18n } from '@/hooks/use-i18n';
import { apiRequest } from '@/lib/api';

/** Payload of `GET /version`. */
interface VersionInfo {
  version: string;
  channel: 'stable' | 'local';
  build_id: string | null;
  commit: string | null;
  built_at: string | null;
  runtime: string;
  os: string;
}

interface UpdateInfo {
  latest: string;
  build_id: string | null;
  has_update: boolean;
  published_at: string | null;
  commit: string | null;
  notes: string;
  assets: { name: string; size: number; digest: string | null }[];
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
      <DialogContent className="max-w-[52rem] p-5 sm:p-7">
        {open && <VersionDetails fallbackVersion={fallbackVersion} />}
      </DialogContent>
    </Dialog>
  );
}

function VersionDetails({ fallbackVersion }: Pick<VersionDialogProps, 'fallbackVersion'>) {
  const { t } = useI18n();
  const [info, setInfo] = useState<VersionInfo | null>(null);
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [checkedAt, setCheckedAt] = useState<Date>();
  const [failed, setFailed] = useState(false);
  const [revision, refresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal, silent: true, cache: 'no-store' as const };
    async function check() {
      const current = await apiRequest<VersionInfo>('/version', options);
      if (controller.signal.aborted) return;
      setInfo(current);
      if (current.channel !== 'stable') return;
      const latest = await apiRequest<UpdateInfo>('/version/check', options);
      if (controller.signal.aborted) return;
      setUpdate(latest);
      setCheckedAt(new Date());
    }
    void check().catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [revision]);

  function retry() {
    setFailed(false);
    setUpdate(null);
    setCheckedAt(undefined);
    refresh((n) => n + 1);
  }

  const checking = !failed && !update && info?.channel !== 'local';
  const repo = 'https://github.com/rowanchen-com/armilore';
  const link = 'inline-flex items-center gap-1 text-primary hover:underline';
  const installed = info?.version ?? fallbackVersion;
  return (
    <>
      <DialogHeader>
        <DialogTitle className="text-xl">{t('set.updateTitle')}</DialogTitle>
        <DialogDescription>
          {info
            ? t(info.channel === 'local' ? 'set.localHelp' : 'set.checkHelp')
            : !failed && t('common.loading')}
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-5 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border bg-muted/40 p-5">
          <div>
            <div className="mb-1 text-muted-foreground">{t('set.currentVersion')}</div>
            <div className="flex items-center gap-3">
              <span className="text-2xl font-semibold tabular-nums">v{installed}</span>
              {info && (
                <Badge variant="outline">
                  {t(info.channel === 'stable' ? 'set.stable' : 'set.localBuild')}
                </Badge>
              )}
            </div>
          </div>
          {info?.channel !== 'local' && (
            <Button disabled={checking} aria-busy={checking} onClick={retry}>
              {checking ? <Spinner /> : <ArrowsClockwise />}
              {t(checking ? 'common.loading' : failed ? 'set.checkUpdate' : 'common.refresh')}
            </Button>
          )}
        </div>
        {info && (
          <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2 [&_dt]:mb-1 [&_dt]:text-muted-foreground [&_dd]:font-medium">
            <div>
              <dt>{t('set.environment')}</dt>
              <dd>
                {info.os} / {info.runtime}
              </dd>
            </div>
            <div>
              <dt>{t('set.builtAt')}</dt>
              <dd>{info.built_at ? new Date(info.built_at).toLocaleString() : '—'}</dd>
            </div>
            <div>
              <dt>{t('set.buildId')}</dt>
              <dd>
                {info.build_id ? (
                  <a
                    className={link}
                    href={`${repo}/actions/runs/${info.build_id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    #{info.build_id}
                    <ArrowSquareOut />
                  </a>
                ) : (
                  '—'
                )}
              </dd>
            </div>
            <div>
              <dt>{t('set.commit')}</dt>
              <dd>
                {info.commit ? (
                  <a
                    className={link}
                    href={`${repo}/commit/${info.commit}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {info.commit.slice(0, 12)}
                    <ArrowSquareOut />
                  </a>
                ) : (
                  '—'
                )}
              </dd>
            </div>
          </dl>
        )}
        {failed && (
          <p role="alert" className="text-destructive">
            {t('set.updateCheckFailed')}
          </p>
        )}
        {update && (
          <section className="space-y-3 border-t pt-4">
            <div className="flex flex-wrap items-center gap-3" role="status">
              <strong className="text-base">
                {t('set.latestVersion')} v{update.latest}
              </strong>
              {update.build_id && (
                <a
                  className={link}
                  href={repo + '/actions/runs/' + update.build_id}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  #{update.build_id}
                  <ArrowSquareOut />
                </a>
              )}
              {update.commit && (
                <a
                  className={link}
                  href={repo + '/commit/' + update.commit}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {update.commit.slice(0, 12)}
                  <ArrowSquareOut />
                </a>
              )}
              <Badge variant={update.has_update ? 'default' : 'success'}>
                {t(update.has_update ? 'set.updateAvailable' : 'set.upToDate')}
              </Badge>
            </div>
            {update.published_at && (
              <p className="text-muted-foreground">
                {t('set.publishedAt')} {new Date(update.published_at).toLocaleString()}
              </p>
            )}
            {update.notes && (
              <div>
                <h3 className="mb-1 font-semibold">{t('set.releaseNotes')}</h3>
                <p className="max-h-48 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {update.notes}
                </p>
              </div>
            )}
            {update.assets.length > 0 && (
              <>
                <h3 className="font-semibold">{t('set.releaseFiles')}</h3>
                <div className="grid gap-2 sm:grid-cols-2">
                  {update.assets.map((asset) => (
                    <a
                      key={asset.name}
                      title={asset.digest ?? undefined}
                      className="flex items-center justify-between gap-1 rounded-lg border px-3 py-2 hover:bg-accent"
                      href={`${repo}/releases/download/v${update.latest}/${asset.name}`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <span className="flex items-center gap-2 break-all">
                        <DownloadSimple className="shrink-0" />
                        {asset.name}
                      </span>
                      <span className="shrink-0 text-muted-foreground">
                        {formatBytes(asset.size)}
                      </span>
                    </a>
                  ))}
                </div>
              </>
            )}
          </section>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
          <a href={repo + '/releases'} className={link} target="_blank" rel="noopener noreferrer">
            {t('set.releasePage')}
            <ArrowSquareOut />
          </a>
          {checkedAt && (
            <span className="text-muted-foreground">
              {t('set.checkedAt')} {checkedAt.toLocaleString()}
            </span>
          )}
        </div>
      </div>
    </>
  );
}
