import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useI18n } from '@/hooks/use-i18n';
import { api, ApiRequestError, errorMessage } from '@/lib/api';
import { browserZone, localDateTime } from '@/lib/format';
import type { Website } from './types';

export function SiteExpiry({
  site,
  close,
  reload,
}: {
  site: Website;
  close: () => void;
  reload: () => Promise<void>;
}) {
  const { t } = useI18n();
  const id = useId();
  const [pending, setPending] = useState(false);
  const [date, setDate] = useState(() => (site.expires_at ? localDateTime(site.expires_at) : ''));
  const seconds = date ? new Date(date).getTime() / 1000 : 0;
  const invalid =
    !!date &&
    (!Number.isInteger(seconds) ||
      seconds <= 0 ||
      seconds > 253402300799 ||
      !localDateTime(seconds).startsWith(date));

  async function save() {
    if (invalid || pending || site.expires_at === seconds) return;
    setPending(true);
    try {
      await api.put('/websites/' + site.id + '/expiry', {
        revision: site.revision,
        expires_at: seconds,
      });
      toast.success(t('common.changesSaved'));
      close();
      await reload();
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 409) {
        toast.error(t('mon.siteChanged'));
        close();
        await reload();
      } else toast.error(errorMessage(err));
    } finally {
      setPending(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <DialogContent className="max-w-md" showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle className="break-all">
            {t('mon.setDeadline')} · {site.primary_domain}
          </DialogTitle>
          <DialogDescription>{t('mon.siteExpiryHint')}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor={id}>
              {t('mon.endDate')} · {browserZone()}
            </Label>
            <Input
              type="datetime-local"
              id={id}
              step="1"
              min="1970-01-02T00:00"
              max="9999-12-31T23:59:59"
              aria-invalid={invalid}
              disabled={pending}
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
            {invalid && (
              <p role="alert" className="text-xs text-destructive">
                {t('mon.invalidDate')}
              </p>
            )}
          </div>
          <DialogFooter>
            {date && (
              <Button
                type="button"
                variant="ghost"
                className="sm:mr-auto"
                disabled={pending}
                onClick={() => setDate('')}
              >
                {t('mon.clearExpiry')}
              </Button>
            )}
            <Button type="button" variant="outline" disabled={pending} onClick={close}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={invalid || pending || seconds === site.expires_at}>
              {t('common.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
