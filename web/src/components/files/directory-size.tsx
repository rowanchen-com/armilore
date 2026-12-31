import { useLayoutEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import { apiRequest, ApiRequestError, errorMessage } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import type { MeasuredSize } from './use-file-list';

interface Props {
  path: string;
  size?: MeasuredSize | null;
  onMeasured: (size: MeasuredSize) => void;
  onDetails?: () => void;
}

export function DirectorySize({ path, size, onMeasured, onDetails }: Props) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => request.current?.abort(), []);

  async function calculate() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      const result = await apiRequest<MeasuredSize>('/files/size?path=' + encodeURIComponent(path), {
        silent: true,
        signal: controller.signal,
      });
      if (!controller.signal.aborted) onMeasured(result);
    } catch (err) {
      if (!controller.signal.aborted) {
        toast.error(
          err instanceof ApiRequestError && err.status === 429
            ? t('fs.inspectBusy')
            : errorMessage(err),
        );
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const label = size ? (size.truncated ? '≥ ' : '') + formatBytes(size.bytes) : t('fs.calculate');
  const title = size?.truncated ? t('fs.partial') : undefined;
  if (size && !onDetails) return <span title={title}>{label}</span>;
  return (
    <button
      type="button"
      className="inline-flex cursor-pointer items-center gap-1 text-(--link) hover:underline disabled:cursor-wait"
      title={title ?? t(size ? 'fs.properties' : 'fsx.dirSize')}
      aria-label={label + ' · ' + path}
      aria-busy={busy}
      disabled={busy}
      onClick={size ? onDetails : calculate}
    >
      {busy && <Spinner className="size-3.5" />}
      {label}
    </button>
  );
}

export function CurrentDirectorySize({ path }: { path: string }) {
  const { t } = useI18n();
  const [size, setSize] = useState<MeasuredSize>();
  return (
    <span className="inline-flex items-center gap-1.5 border-l pl-2" aria-live="polite">
      {t('fs.currentDirectorySize')} ·
      <DirectorySize path={path} size={size} onMeasured={setSize} />
    </span>
  );
}
