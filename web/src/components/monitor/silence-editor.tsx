import { useId, useState } from 'react';
import { toast } from 'sonner';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useI18n } from '@/hooks/use-i18n';
import { api, ApiRequestError, errorMessage } from '@/lib/api';
import { conditionLabel, rulesPath, type RuleRow } from '@/lib/monitor/alerts';
import { formatTimestamp } from '@/lib/format';

export function SilenceEditor({
  rule,
  close,
  refresh,
}: {
  rule: RuleRow;
  close: () => void;
  refresh: () => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [minutes, setMinutes] = useState('60');
  const [note, setNote] = useState(rule.silence?.note ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  async function change(duration: number) {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      await api.post(rulesPath + '/' + rule.id + '/silence', {
        revision: rule.revision,
        silence_revision: rule.silence_revision,
        minutes: duration,
        note: duration ? note.trim() : '',
      });
      toast.success(t('common.changesSaved'));
      refresh();
      close();
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 409) {
        if (err.message === 'notification delivery in progress') setError(t('mon.sending'));
        else {
          toast.error(t('mon.ruleChanged'));
          refresh();
          close();
        }
      } else setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) close();
      }}
    >
      <DialogContent showCloseButton={!saving} className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('mon.mute')}</DialogTitle>
          <DialogDescription className="wrap-anywhere">{conditionLabel(rule, t)}</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void change(Number(minutes));
          }}
        >
          <fieldset disabled={saving} className="min-w-0 space-y-4">
            {rule.silence && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted px-3 py-1.5 text-sm">
                <span>{t('mon.mutedUntil', { time: formatTimestamp(rule.silence.until) })}</span>
                <Button type="button" size="sm" variant="outline" onClick={() => void change(0)}>
                  {t('mon.resume')}
                </Button>
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor={id}>{t('mon.muteDuration')}</Label>
              <div className="flex flex-wrap gap-1.5">
                <Input
                  id={id}
                  type="number"
                  className="min-w-20 flex-1"
                  min={1}
                  max={10080}
                  required
                  step={1}
                  value={minutes}
                  onChange={(e) => setMinutes(e.target.value)}
                />
                {[
                  [15, '15m'],
                  [60, '1h'],
                  [240, '4h'],
                  [1440, '24h'],
                ].map(([value, label]) => (
                  <Button
                    type="button"
                    key={value}
                    size="sm"
                    aria-pressed={String(value) === minutes}
                    variant={String(value) === minutes ? 'default' : 'outline'}
                    onClick={() => setMinutes(String(value))}
                  >
                    {label}
                  </Button>
                ))}
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={id + '-note'}>{t('mon.muteNote')}</Label>
              <Input
                id={id + '-note'}
                maxLength={160}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">{t('mon.muteHint')}</p>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close}>
                {t('common.cancel')}
              </Button>
              <Button type="submit">{t(rule.silence ? 'common.save' : 'mon.mute')}</Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}
