import { useState } from 'react';
import { CloudCheck, HardDrive } from '@phosphor-icons/react';
import { DialogPresence } from '@/components/ui/dialog';
import { AppDialog } from '@/components/apps/app-dialog';
import { AsyncButton } from '@/components/common/async-button';
import { CopyButton } from '@/components/common/copy-button';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/hooks/use-i18n';
import { formatBytes, formatTimestamp } from '@/lib/format';
import type { BackupRecord } from './backup-records';

type Action = 'verify-remote' | 'release-local';

export function CloudCopies({
  record: r,
  working,
  submit,
}: {
  record: BackupRecord;
  working: boolean;
  submit: (action: Action) => Promise<void>;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const time = r.remote_checked_at ? formatTimestamp(r.remote_checked_at) : '';
  const status = t(
    !time ? 'bk.unchecked' : r.remote_check_ok ? 'bk.cloudVerified' : 'bk.cloudFailed',
  );
  const disabled = working || !!r.active_task;
  const protectedCopy =
    r.protected ||
    r.rollback_install_id != null ||
    r.resume_failed ||
    ['applying', 'failed', 'interrupted', 'files_recovered'].includes(r.restore_state);
  async function start(action: Action) {
    await submit(action);
    setOpen(false);
  }
  return (
    <>
      <Button type="button" size="xs" variant="link" className="px-0" onClick={() => setOpen(true)}>
        <CloudCheck className="size-3.5" />
        {t('bk.cloudCopies')}
      </Button>
      {time && (
        <div
          title={time}
          className={r.remote_check_ok ? 'text-muted-foreground' : 'font-medium text-destructive'}
        >
          {status}
        </div>
      )}
      <DialogPresence>
        {open && (
          <AppDialog
            title={t('bk.cloudCopies') + ' · #' + r.id}
            busy={working}
            onClose={() => setOpen(false)}
          >
            <div className="min-h-0 space-y-4 overflow-y-auto px-5 py-4 text-sm whitespace-normal">
              <div>
                <p className="break-all font-medium">
                  {r.filename} · {formatBytes(r.size)}
                </p>
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="min-w-0 break-all font-mono">SHA-256 {r.sha256}</span>
                  <CopyButton text={r.sha256} size="icon-xs" variant="ghost" />
                </div>
              </div>
              <div className="divide-y rounded-md border">
                <div className="space-y-1.5 p-3">
                  <div className="flex items-center gap-2 font-medium">
                    <CloudCheck className="size-4 shrink-0" />
                    {r.storage_name}
                  </div>
                  <p className="break-all font-mono text-xs text-muted-foreground">{r.remote_path}</p>
                  <p
                    className={
                      time && !r.remote_check_ok ? 'text-destructive' : 'text-muted-foreground'
                    }
                  >
                    {status}
                    {time && ' · ' + time}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 p-3">
                  <HardDrive className="size-4" />
                  {t(
                    r.local
                      ? 'bk.localPresent'
                      : r.local_released_at
                        ? 'bk.localReleased'
                        : 'bk.missing',
                  )}
                  {!r.local && !!r.local_released_at && (
                    <span className="text-xs text-muted-foreground">
                      {formatTimestamp(r.local_released_at)}
                    </span>
                  )}
                  {r.local && protectedCopy && (
                    <span className="text-xs text-muted-foreground">{t('bk.protected')}</span>
                  )}
                </div>
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t('bk.readCost', { size: formatBytes(r.size) })}
              </p>
            </div>
            <div className="flex flex-wrap justify-end gap-2 border-t px-5 py-3">
              <Button type="button" variant="ghost" disabled={working} onClick={() => setOpen(false)}>
                {t('common.cancel')}
              </Button>
              {r.local && !protectedCopy && (
                <AsyncButton
                  disabled={disabled}
                  variant="outline"
                  confirm={{
                    title: t('bk.releaseLocal'),
                    description: t('bk.releaseConfirm', { name: r.filename }),
                    destructive: true,
                    confirmText: t('bk.releaseLocal'),
                  }}
                  onClick={() => start('release-local')}
                >
                  {t('bk.releaseLocal')}
                </AsyncButton>
              )}
              <AsyncButton disabled={disabled} onClick={() => start('verify-remote')}>
                {t('bk.verifyCloud')}
              </AsyncButton>
            </div>
          </AppDialog>
        )}
      </DialogPresence>
    </>
  );
}
