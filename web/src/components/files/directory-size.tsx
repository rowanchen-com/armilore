import { useEffect, useRef } from 'react';
import { useI18n } from '@/hooks/use-i18n';
import { apiRequest } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import type { FileEntry } from './types';

import type { MeasuredSize as Size } from './use-file-list';
const waiting = new Set<() => Promise<void>>();
let active = 0;
function drain() {
  while (active < 2 && waiting.size) {
    const next = waiting.values().next().value!;
    waiting.delete(next);
    active++;
    void next().finally(() => {
      active--;
      drain();
    });
  }
}

export function DirectorySize({
  entry,
  onDetails,
  size,
  measure,
}: {
  entry: FileEntry;
  onDetails: () => void;
  size: Size | null | undefined;
  measure: (entry: FileEntry, size: Size | null) => void;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (size !== undefined) return;
    let delay: number | undefined;
    let request: AbortController | undefined;
    const calculate = async () => {
      request = new AbortController();
      const { signal } = request;
      try {
        const result = await apiRequest<Size>(
          `/files/size?path=${encodeURIComponent(entry.path)}`,
          { silent: true, signal },
        );
        if (!signal.aborted) measure(entry, result);
      } catch {
        if (!signal.aborted) measure(entry, null);
      }
    };
    const cancel = () => {
      window.clearTimeout(delay);
      waiting.delete(calculate);
      request?.abort();
      request = undefined;
    };
    // Rows passed over during fast scrolling shouldn't walk an entire subtree.
    const observer = new IntersectionObserver((records) => {
      cancel();
      if (!records.at(-1)?.isIntersecting) return;
      delay = window.setTimeout(() => {
        waiting.add(calculate);
        drain();
      }, 150);
    });
    observer.observe(ref.current!);
    return () => {
      observer.disconnect();
      cancel();
    };
  }, [entry, size, measure]);
  return (
    <button
      ref={ref}
      type="button"
      className="cursor-pointer text-primary hover:underline"
      title={t(size?.truncated ? 'fs.partial' : 'fsx.dirSize')}
      onClick={onDetails}
    >
      {size
        ? (size.truncated ? '≥ ' : '') + formatBytes(size.bytes)
        : size === null
          ? t('fsx.dirSize')
          : '…'}
    </button>
  );
}
