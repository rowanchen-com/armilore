import { useState } from 'react';
import { toast } from 'sonner';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogBody,
  DialogFooter,
} from '@/components/ui/dialog';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/common/copy-button';
import { useI18n } from '@/hooks/use-i18n';
import { useRequestReview } from '@/hooks/use-request-review';
import { api, getBasePath, errorMessage } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';
import type { FileEntry } from './types';

const path = '/files/shares';
type Grant = { id: number; path: string; expires: number; protected: boolean; locked: boolean };

export function FileSharesDialog({ entry, close }: { entry: FileEntry | null; close: () => void }) {
  const { t } = useI18n();
  const { review, refresh, error } = useRequestReview<Grant[]>(path, true);
  const [link, setLink] = useState<{ url: string; id: number }>();
  const [minutes, setMinutes] = useState(60);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const invalid = !!code && !/^[A-Za-z0-9]{6,64}$/.test(code);
  async function change(id?: number) {
    if (busy) return;
    setBusy(true);
    try {
      if (id) {
        await api.delete(path + '/' + id);
        if (id === link?.id) setLink(undefined);
      } else if (entry && !invalid) {
        const result = await api.post<{ token: string; id: number }>(
          path,
          { path: entry.path, revision: entry.revision, minutes, code },
          true,
        );
        setLink({
          id: result.id,
          url: location.origin + getBasePath() + '/files/share#' + result.token,
        });
      }
      refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy && !link) close();
      }}
    >
      <DialogContent drawer showCloseButton={!busy && !link} className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t(entry ? 'fs.share' : 'fs.shares')}</DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-4">
          <p className="text-sm text-muted-foreground">{t('fs.shareHint')}</p>
          {entry && (
            <div className="space-y-3 rounded-lg border p-4">
              <div className="break-all font-mono text-sm">{entry.path}</div>
              {link ? (
                <div className="flex items-center gap-2">
                  <Input
                    readOnly
                    value={link.url}
                    onFocus={(e) => e.target.select()}
                    aria-label={t('fs.share')}
                  />
                  <CopyButton text={link.url} showLabel />
                </div>
              ) : (
                <>
                  <NativeSelect
                    value={String(minutes)}
                    aria-label={t('common.expiresAt')}
                    onChange={(event) => setMinutes(Number(event.target.value))}
                  >
                    {[15, 60, 1440, 10080].map((n) => (
                      <NativeSelectOption key={n} value={String(n)}>
                        {n < 60
                          ? t('common.durationMinutes', { count: n })
                          : n < 1440
                            ? t('common.durationHours', { count: n / 60 })
                            : t('common.durationDays', { count: n / 1440 })}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  <Input
                    aria-label={t('fs.shareCode')}
                    placeholder={t('fs.shareCode')}
                    aria-invalid={invalid}
                    value={code}
                    autoComplete="off"
                    maxLength={64}
                    onChange={(e) => setCode(e.target.value)}
                  />
                  <Button disabled={busy || invalid} onClick={() => void change()}>
                    {t('common.create')}
                  </Button>
                </>
              )}
            </div>
          )}
          <div className="divide-y">
            {error && <p role="alert">{error}</p>}
            {review?.length === 0 && (
              <p className="text-sm text-muted-foreground">{t('common.empty')}</p>
            )}
            {review?.map((row) => (
              <div key={row.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                <div className="min-w-0">
                  <div className="break-all">
                    #{row.id} · {row.path}
                  </div>
                  <div className="text-muted-foreground">
                    {t('common.expiresAt')} · {formatTimestamp(row.expires)}{' '}
                    {row.locked ? t('status.expired') : row.protected ? '🔒' : ''}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void change(row.id)}
                >
                  {t('fs.revokeShare')}
                </Button>
              </div>
            ))}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button disabled={busy} onClick={close}>
            {t('common.close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
