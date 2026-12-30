import { useEffect, useRef, useState } from 'react';
import { useI18n } from '@/hooks/use-i18n';
import { apiProgress, ApiRequestError, errorMessage } from '@/lib/api';
import type { FileEntry } from './types';
import type { MeasuredSize } from './use-file-list';

export type Properties = FileEntry & {
  revision: string;
  created: number | null;
  links?: number;
  owner?: string | null;
  group?: string | null;
  allocated?: number;
  mime?: string;
};

export function useInspection(
  info: Properties | { recoveryId: string },
  measure?: (entry: FileEntry, size: MeasuredSize, explicit: boolean) => void,
) {
  const { t } = useI18n();
  const active = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<MeasuredSize | null>(null);
  const [digest, setDigest] = useState<string>();
  const [size, setSize] = useState<MeasuredSize>();
  const [error, setError] = useState('');
  const [changed, setChanged] = useState(false);

  useEffect(() => () => active.current?.abort(), []);

  function stop() {
    active.current?.abort();
    active.current = null;
    setProgress(null);
  }

  async function start() {
    const request =
      'recoveryId' in info
        ? { operation: 'recovery', id: info.recoveryId }
        : { operation: info.is_dir ? 'size' : 'sha256', path: info.path, revision: info.revision };
    if (active.current || changed) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setProgress({ bytes: 0, dirs: 0, files: 0, truncated: false, skipped: 0 });
    setError('');
    setDigest(undefined);
    try {
      const result = await apiProgress<MeasuredSize | { digest: string }, MeasuredSize>(
        '/files/inspect',
        request,
        signal,
        (next) => {
          if (!signal.aborted) setProgress(next);
        },
      );
      if (signal.aborted) return;
      if (request.operation !== 'sha256' && 'files' in result) {
        setSize(result);
        if (!('recoveryId' in info)) measure?.(info, result, true);
      } else if (request.operation === 'sha256' && 'digest' in result) {
        setDigest(result.digest);
      } else throw new Error(t('common.networkError'));
    } catch (e) {
      if (signal.aborted) return;
      if (e instanceof ApiRequestError && e.status === 409) {
        setDigest(undefined);
        setSize(undefined);
        setChanged(true);
        setError(t('fs.serverChanged'));
      } else if (e instanceof ApiRequestError && e.status === 429) {
        setError(t('fs.inspectBusy'));
      } else setError(errorMessage(e));
    } finally {
      if (active.current === controller) {
        active.current = null;
        setProgress(null);
      }
    }
  }
  return { start, stop, progress, error, size, digest, changed };
}
