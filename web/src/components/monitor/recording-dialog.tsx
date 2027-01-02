import { useState } from 'react';
import { toast } from 'sonner';
import {
  Dialog,
  DialogContent,
  DialogBody,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/hooks/use-i18n';
import { useConfirm } from '@/hooks/use-confirm';
import { api, errorMessage } from '@/lib/api';
import type { DeviceRates } from '@/lib/monitor/metrics';

export interface Recording {
  enabled: boolean;
  seconds: number;
  days: number;
  network: string;
  disk: string;
}
export function RecordingDialog({
  initial,
  rates,
  close,
  changed,
}: {
  initial: Recording;
  rates?: DeviceRates;
  close: () => void;
  changed: () => void;
}) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(initial) !== JSON.stringify(value);
  async function submit(clear: boolean) {
    if (busy) return;
    if (
      clear &&
      !(await confirm({
        title: t('mon.clearMetrics'),
        description: t('mon.clearMetricsHint'),
        destructive: true,
      }))
    )
      return;
    setBusy(true);
    try {
      if (clear) await api.post('/monitor/history/clear', { confirm: true }, true);
      else await api.put('/monitor/recording', { previous: initial, settings: value }, true);
      toast.success(t('common.actionCompleted'));
      changed();
      close();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent drawer showCloseButton={!busy} className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t('mon.recording')}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <fieldset disabled={busy} className="space-y-5 text-sm">
            <label className="flex items-center justify-between">
              {t('mon.collect')}
              <Switch
                checked={value.enabled}
                onCheckedChange={(enabled) => setValue({ ...value, enabled })}
              />
            </label>
            <p className="text-muted-foreground">{t('mon.collectHint')}</p>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="space-y-2">
                <span>{t('mon.period')}</span>
                <NativeSelect
                  value={String(value.seconds)}
                  onChange={(event) => setValue({ ...value, seconds: Number(event.target.value) })}
                >
                  {[5, 10, 15, 30, 60].map((n) => (
                    <NativeSelectOption key={n} value={String(n)}>
                      {n} s
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </label>
              <label className="space-y-2">
                <span>{t('mon.historyAuto')}</span>
                <NativeSelect
                  value={String(value.days)}
                  onChange={(event) => setValue({ ...value, days: Number(event.target.value) })}
                >
                  {Array.from({ length: 30 }, (_, i) => (
                    <NativeSelectOption key={i} value={String(i + 1)}>
                      {t('mon.historyDays', { n: i + 1 })}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </label>
            </div>
            {(['network', 'disk'] as const).map((kind) => (
              <label key={kind} className="block space-y-2">
                <span>{t(kind === 'network' ? 'mon.interface' : 'mon.device')}</span>
                <NativeSelect
                  value={value[kind]}
                  onChange={(event) => setValue({ ...value, [kind]: event.target.value })}
                >
                  <NativeSelectOption value="">{t('mon.hostTotal')}</NativeSelectOption>
                  {Array.from(new Set([...Object.keys(rates?.[kind] ?? {}), value[kind]]))
                    .filter(Boolean)
                    .map((name) => (
                      <NativeSelectOption key={name} value={name}>
                        {name}
                      </NativeSelectOption>
                    ))}
                </NativeSelect>
              </label>
            ))}
            <Button
              variant="outline"
              className="text-destructive"
              disabled={dirty}
              onClick={() => void submit(true)}
            >
              {t('mon.clearMetrics')}
            </Button>
          </fieldset>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={close}>
            {t('common.cancel')}
          </Button>
          <Button disabled={!dirty || busy} onClick={() => void submit(false)}>
            {t('common.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
