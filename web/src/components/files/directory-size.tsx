import { useEffect, useRef, useState } from 'react';
import { useI18n } from '@/hooks/use-i18n';
import { apiRequest } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import type { FileEntry } from './types';

type Size = { bytes: number; truncated: boolean };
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

export function DirectorySize({ entry, onDetails }: { entry: FileEntry; onDetails: () => void }) {
  const { t } = useI18n();
  const ref = useRef<HTMLButtonElement>(null);
  const [size, setSize] = useState<Size | null>();
  useEffect(() => {
    const request = new AbortController();
    const { signal } = request;
    const measure = async () => {
      observer.disconnect();
      try {
        const result = await apiRequest<Size>(
          `/files/size?path=${encodeURIComponent(entry.path)}`,
          { silent: true, signal },
        );
        if (!signal.aborted) setSize(result);
      } catch {
        if (!signal.aborted) setSize(null);
      }
    };
    const observer = new IntersectionObserver(([row]) => {
      if (!row.isIntersecting) {
        waiting.delete(measure);
        return;
      }
      waiting.add(measure);
      drain();
    });
    const target = ref.current!;
    observer.observe(target);
    return () => {
      observer.disconnect();
      waiting.delete(measure);
      request.abort();
    };
  }, [entry]);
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
