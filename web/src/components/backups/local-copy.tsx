import { useEffect, useRef, useState } from 'react';
import { ShieldCheck, ShieldWarning } from '@phosphor-icons/react';
import { DialogPresence } from '@/components/ui/dialog';
import { CopyButton } from '@/components/common/copy-button';
import { DownloadButton } from '@/components/common/download-button';
import { AppDialog } from '@/components/apps/app-dialog';
import { Button } from '@/components/ui/button';
import { ProgressBar } from '@/components/ui/progress';
import { useI18n } from '@/hooks/use-i18n';
import { apiProgress, ApiRequestError, errorMessage } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import type { BackupRecord } from './backup-records';

type Check = {
  revision: string;
  expected: string;
  sha256: string;
  matched: boolean;
};

export function LocalCopy({ record }: { record: BackupRecord }) {
  const { t } = useI18n();
  const { id, filename, revision, size, sha256 } = record;
  const source = {
    endpoint: '/backup-records/' + id + '/download',
    name: filename,
    revision,
    size,
  };
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<Check>();
  const [bytes, setBytes] = useState<number>();
  const [error, setError] = useState('');
  const [changed, setChanged] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const busy = bytes !== undefined;
  const mismatch = result?.matched === false;
  const title = t('bk.verifyLocal');
  const outcome = t(mismatch ? 'fs.digestDiffers' : 'fs.digestMatches');

  function close() {
    active.current?.abort();
    active.current = null;
    setBytes(undefined);
    setOpen(false);
  }

  async function verify() {
    if (active.current || !revision) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setError('');
    // A cancelled retry cannot clear a known mismatch for this revision.
    if (!mismatch) setResult(undefined);
    setBytes(0);
    try {
      const checked = await apiProgress<Check, { bytes: number }>(
        '/backup-records/' + id + '/verify-local',
        { revision },
        signal,
        (progress) => {
          if (!signal.aborted) setBytes(progress.bytes);
        },
      );
      if (signal.aborted) return;
      if (checked.revision !== revision || checked.expected !== sha256) {
        setChanged(true);
        setError(t('fs.outputChanged'));
        return;
      }
      setChanged(false);
      setResult(checked);
    } catch (err) {
      if (signal.aborted) return;
      const status = err instanceof ApiRequestError ? err.status : 0;
      if (status === 404 || status === 409) setChanged(true);
      setError(
        status === 404 || status === 409
          ? t('fs.outputChanged')
          : status === 429
            ? t('fs.inspectBusy')
            : errorMessage(err),
      );
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBytes(undefined);
      }
    }
  }

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        title={result ? title + ' · ' + outcome : title}
        aria-label={result ? title + ' · ' + outcome : title}
        disabled={!revision}
        onClick={() => {
          setOpen(true);
          if (!result || error) void verify();
        }}
      >
        {mismatch ? (
          <ShieldWarning className="text-destructive" />
        ) : (
          <ShieldCheck className={result ? 'text-success' : undefined} />
        )}
      </Button>
      <DownloadButton
        variant="ghost"
        size="icon-sm"
        source={source}
        disabled={busy || changed || mismatch}
      />
      <DialogPresence>
        {open && (
          <AppDialog title={title + ' · #' + id} onClose={close}>
            <div className="min-h-0 space-y-4 overflow-y-auto px-5 py-4 text-left text-sm whitespace-normal">
              <div className="break-all font-medium">
                {filename} · {formatBytes(size)}
              </div>
              <div className="divide-y rounded-md border">
                <Digest label={t('bk.savedDigest')} value={sha256} />
                {!busy && !error && result && (
                  <Digest label={t('bk.localDigest')} value={result.sha256} />
                )}
              </div>
              {busy ? (
                <div className="space-y-1">
                  <div className="flex flex-wrap justify-between gap-2 tabular-nums">
                    <span>
                      {formatBytes(bytes)} / {formatBytes(size)}
                    </span>
                    <span>{size > 0 ? Math.floor((bytes * 100) / size) : 0}%</span>
                  </div>
                  <ProgressBar
                    className="h-2"
                    aria-label={title}
                    max={size || 1}
                    value={bytes}
                  />
                </div>
              ) : error ? (
                <p role="alert" className="text-destructive">
                  {error}
                </p>
              ) : result ? (
                <p role="status" className={mismatch ? 'text-destructive' : 'text-success'}>
                  {mismatch ? t('bk.localMismatch') : outcome}
                </p>
              ) : null}
            </div>
            <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t px-5 py-3">
              <Button variant="outline" onClick={close}>
                {t(busy ? 'common.cancel' : 'common.close')}
              </Button>
              {!busy && (
                <Button variant="outline" onClick={() => void verify()}>
                  {t('jobs.verify')}
                </Button>
              )}
              {!busy && !error && result?.matched && <DownloadButton source={source} />}
            </div>
          </AppDialog>
        )}
      </DialogPresence>
    </>
  );
}

function Digest({ label, value }: { label: string; value: string }) {
  return (
    <div className="space-y-1 px-3 py-2">
      <div className="flex items-center justify-between gap-2 text-muted-foreground">
        {label}
        <CopyButton text={value} size="icon-xs" variant="ghost" />
      </div>
      <code className="break-all text-xs">{value}</code>
    </div>
  );
}
