import { useEffect, useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { useI18n } from '@/hooks/use-i18n';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { downloadLog } from '@/lib/download-log';
import { dockerDetail } from '@/lib/docker/api';
import { errorMessage } from '@/lib/api';
import type { AgentTarget } from '@/lib/agent-target';
import { formatBytes, localDateTime } from '@/lib/format';
import {
  logRange,
  type LogRange,
  type LogRequest,
  type LogResponse,
  type LogTools,
} from '@/lib/docker/logs';

type Props = {
  tools: LogTools;
  node?: AgentTarget;
  request: LogRequest;
  filename: string;
  exporting: boolean;
  apply: (range: LogRange) => void;
  close: () => void;
};

export function LogRangeDialog({ tools, node, request, filename, exporting, apply, close }: Props) {
  const { t } = useI18n();
  const [now] = useState(() => Math.floor(Date.now() / 1000));
  const { start, end, since } = request.options;
  const [from, setFrom] = useState(() => localDateTime(start ?? now - (since || 3600)));
  const [until, setUntil] = useState(() => localDateTime(end ?? now));
  const [fixed, setFixed] = useState(!exporting || !!start);
  const [tail, setTail] = useState(String(tools.export_lines));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<LogResponse>();
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const range = fixed ? logRange(from, until, tools.max_days) : undefined;
  const invalid = fixed && !range;
  const stamp = localDateTime(range?.end ?? now).replaceAll(':', '-');
  const title = t(exporting ? 'logs.exportRange' : 'logs.customRange');
  function save(data: LogResponse) {
    if (!data.text) return;
    downloadLog(
      data.text,
      (node ? node.name + '-' : '') +
        filename +
        '-' +
        stamp +
        (data.truncated || data.error ? '-partial' : '') +
        '.log',
    );
    if (data.limited && !data.truncated && !data.error)
      toast.info(t('logs.tailOnly', { count: Number(tail) }));
    close();
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (invalid || loading) return;
    if (!exporting) {
      if (range) apply(range);
      close();
      return;
    }
    if (result?.text) {
      save(result);
      return;
    }
    const current = new AbortController();
    controller.current = current;
    setLoading(true);
    setError('');
    try {
      const response = await dockerDetail<LogResponse>(
        request.kind,
        request.target,
        node,
        current.signal,
        {
          ...request.options,
          start: range?.start,
          end: range?.end,
          since: fixed ? 0 : since,
          tail: Number(tail),
          export: true,
        },
      );
      if (current.signal.aborted) return;
      if (response.missing) setError(t('logs.memberGone'));
      else if (!response.text) setError(response.error || t('logs.noLogLines'));
      else if (response.truncated || response.error) setResult(response);
      else save(response);
    } catch (err) {
      if (!current.signal.aborted) setError(errorMessage(err));
    } finally {
      if (!current.signal.aborted) setLoading(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <div className="truncate text-sm text-muted-foreground">
            {node && node.name + ' · '}
            {filename}
          </div>
        </DialogHeader>
        <form
          onSubmit={submit}
          onChange={() => {
            setResult(undefined);
            setError('');
          }}
        >
          <fieldset className="grid min-w-0 gap-3 text-sm" disabled={loading}>
            {exporting && (
              <>
                <label className="grid min-w-0 gap-1.5">
                  {t('containers.logTail')}
                  <Input
                    type="number"
                    min={1}
                    max={tools.export_lines}
                    required
                    value={tail}
                    onChange={(e) => setTail(e.target.value)}
                  />
                </label>
                <p className="text-xs text-muted-foreground">
                  {t('logs.exportScope', {
                    lines: tools.export_lines,
                    size: formatBytes(tools.export_bytes),
                  })}
                </p>
                <label className="flex items-center gap-2">
                  <NativeInput
                    type="checkbox"
                    checked={fixed}
                    onChange={(e) => setFixed(e.target.checked)}
                  />
                  {t('logs.customRange')}
                </label>
                {!fixed && (
                  <span>
                    {t('logs.timeRange')} ·{' '}
                    {since ? t('common.durationMinutes', { count: since / 60 }) : t('logs.noLimit')}
                  </span>
                )}
              </>
            )}
            {fixed && (
              <>
                <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                  <label className="grid min-w-0 gap-1.5">
                    {t('logs.rangeStart')}
                    <Input
                      required
                      type="datetime-local"
                      step={1}
                      value={from}
                      onChange={(e) => setFrom(e.target.value)}
                    />
                  </label>
                  <label className="grid min-w-0 gap-1.5">
                    {t('logs.rangeEnd')}
                    <Input
                      required
                      type="datetime-local"
                      step={1}
                      value={until}
                      onChange={(e) => setUntil(e.target.value)}
                    />
                  </label>
                </div>
                <p className="text-xs text-muted-foreground">
                  {Intl.DateTimeFormat().resolvedOptions().timeZone} ·{' '}
                  {t('logs.historyHint', { days: tools.max_days })}
                </p>
                {invalid && (
                  <p role="alert" className="text-destructive">
                    {t('logs.rangeInvalid', { days: tools.max_days })}
                  </p>
                )}
              </>
            )}
          </fieldset>
          {(error || result) && (
            <div
              role="alert"
              className="mt-3 grid max-h-36 gap-1 overflow-auto rounded-md border p-3 text-sm break-words whitespace-pre-wrap"
            >
              {result && <span>{t('logs.incomplete')}</span>}
              {result?.truncated && (
                <span>{t('logs.byteLimit', { size: formatBytes(tools.export_bytes) })}</span>
              )}
              {(error || result?.error) && (
                <span className="text-destructive">{error || result?.error}</span>
              )}
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={loading || invalid}>
              {t(
                loading
                  ? 'common.loading'
                  : result
                    ? 'logs.savePartial'
                    : exporting
                      ? 'fs.download'
                      : 'common.confirm',
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
