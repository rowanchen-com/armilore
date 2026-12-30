import { useCallback, useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { AsyncButton } from '@/components/common/async-button';
import { RefreshButton } from '@/components/common/refresh-button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { api, ApiRequestError } from '@/lib/api';
import { eventsPath } from '@/lib/monitor/alerts';
import { formatTimestamp } from '@/lib/format';

const endpoint = eventsPath + '/history';
const windows = [7, 30, 60, 90, 180, 365, 730];
type Preview = { cutoff: number; ids: number[]; more: boolean; days: number };
type Props = { onClear: () => void };

export function AlertHistory({ onClear }: Props) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        {t('mon.historySettings')}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        {open && (
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle>{t('mon.historySettings')}</DialogTitle>
              <DialogDescription>{t('mon.historyScope')}</DialogDescription>
            </DialogHeader>
            <HistoryControls onClear={onClear} />
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}

function HistoryControls({ onClear }: Props) {
  const { t } = useI18n();
  const [age, setAge] = useState(90);
  const [proposed, setProposed] = useState<number>();
  const [result, setResult] = useState<Preview & { age: number }>();
  const load = useCallback(
    async (read: PollFetcher) => {
      const data = await read<Preview>(endpoint + '?days=' + age);
      setResult({ ...data, age });
    },
    [age],
  );
  const { loading, loadError, refresh } = usePolling(load, { delayMs: 0, pollMs: 0 });
  const preview = result?.age === age && !loadError ? result : undefined;
  const policy = proposed ?? result?.days ?? 0;
  const duration = (days: number) => t('mon.historyDays', { n: days });
  const summary = preview
    ? t('mon.historyPreview', { n: preview.ids.length, time: formatTimestamp(preview.cutoff) })
    : '';
  const description = policy ? t('mon.historyAutoHint', { n: policy }) : t('mon.historyKeep');
  async function submit(action: () => Promise<unknown>) {
    try {
      await action();
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 409) {
        setProposed(undefined);
        throw new Error(t('mon.historyChanged'));
      }
      throw err;
    } finally {
      setResult(undefined);
      refresh();
    }
  }
  return (
    <div className="space-y-5 text-sm">
      <section className="space-y-2">
        <h3 className="font-medium">{t('mon.historyAuto')}</h3>
        <div className="flex gap-2">
          <NativeSelect
            aria-label={t('mon.historyAuto')}
            disabled={!preview || loading}
            value={policy}
            onChange={(e) => setProposed(Number(e.target.value))}
          >
            <NativeSelectOption value="0">{t('mon.historyKeep')}</NativeSelectOption>
            {windows.map((n) => (
              <NativeSelectOption key={n} value={n}>
                {duration(n)}
              </NativeSelectOption>
            ))}
            {policy > 0 && !windows.includes(policy) && (
              <NativeSelectOption value={policy}>{duration(policy)}</NativeSelectOption>
            )}
          </NativeSelect>
          <AsyncButton
            disabled={!preview || loading || preview.days === policy}
            confirm={
              policy ? { title: t('mon.historyAuto'), description, destructive: true } : undefined
            }
            onClick={async () => {
              if (!preview) return;
              await submit(() => api.put(endpoint, { previous: preview.days, days: policy }));
              setProposed(undefined);
              toast.success(t('mon.historySaved'));
            }}
          >
            {t('common.save')}
          </AsyncButton>
        </div>
        {policy > 0 && <p className="text-muted-foreground">{description}</p>}
      </section>
      <section className="space-y-2 border-t pt-4">
        <div className="flex items-center justify-between">
          <h3 className="font-medium">{t('mon.historyManual')}</h3>
          <RefreshButton loading={loading} onClick={refresh} />
        </div>
        <div className="flex gap-2">
          <NativeSelect
            aria-label={t('mon.historyManual')}
            value={age}
            onChange={(e) => setAge(Number(e.target.value))}
          >
            {windows.map((n) => (
              <NativeSelectOption key={n} value={n}>
                {t('mon.historyOlder', { n })}
              </NativeSelectOption>
            ))}
            <NativeSelectOption value="0">{t('mon.historyAll')}</NativeSelectOption>
          </NativeSelect>
          <AsyncButton
            variant="destructive"
            disabled={!preview?.ids.length || loading}
            confirm={{
              title: t('mon.historyDelete'),
              description: summary + ' ' + t('mon.historyScope'),
              destructive: true,
              confirmText: t('common.delete'),
            }}
            onClick={async () => {
              if (!preview) return;
              await submit(() =>
                api.post(endpoint + '/clear', { cutoff: preview.cutoff, ids: preview.ids }),
              );
              onClear();
              toast.success(t('mon.historyDeleted', { n: preview.ids.length }));
            }}
          >
            {t('common.delete')}
          </AsyncButton>
        </div>
        {loadError ? (
          <p role="alert" className="text-destructive">
            {loadError}
          </p>
        ) : (
          <p aria-live="polite" className="text-muted-foreground">
            {!preview || loading ? t('common.loading') : summary}
            {preview?.more && !loading && ' ' + t('mon.historyBatch')}
          </p>
        )}
      </section>
    </div>
  );
}
