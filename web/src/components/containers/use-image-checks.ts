import { useCallback, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { api, errorMessage } from '@/lib/api';
import type { DockerRow } from '@/lib/docker/resources';
import type { ImageCheckStatus } from '@/lib/docker/image-check';

const path = '/containers/image-checks';

export function useImageChecks(enabled: boolean) {
  const { t } = useI18n();
  const [status, setStatus] = useState<ImageCheckStatus>();
  const [busy, setBusy] = useState(false);
  const [dialog, open] = useState<{ rows: DockerRow[]; host: boolean }>();
  const revision = useRef(0);
  const writing = useRef(false);
  const running = status?.task?.status === 'running';
  const completed = useRef<number | undefined>(undefined);
  const apply = useCallback((data: ImageCheckStatus & { unchanged?: number }) => {
    if (data.unchanged !== undefined) {
      setStatus((previous) =>
        previous && previous.task?.id === data.unchanged && previous.hour !== data.hour
          ? { ...previous, hour: data.hour }
          : previous,
      );
      return;
    }
    completed.current = data.task?.status === 'running' ? undefined : data.task?.id;
    setStatus(data);
  }, []);
  const load = useCallback(
    async (read: PollFetcher) => {
      if (!enabled || writing.current) return;
      const request = revision.current;
      const known = completed.current;
      const data = await read<ImageCheckStatus & { unchanged?: number }>(
        known ? path + '?known=' + known : path,
      );
      if (revision.current === request) apply(data);
    },
    [enabled, apply],
  );
  const { loadError, refresh } = usePolling(load, {
    pollMs: enabled ? (running ? 2000 : 60000) : 0,
    delayMs: 0,
  });

  async function update(hour?: number, rows?: DockerRow[]) {
    if (!enabled || writing.current) return;
    writing.current = true;
    revision.current++;
    setBusy(true);
    try {
      const data =
        hour === undefined
          ? await api.post<ImageCheckStatus>(path)
          : await api.put<ImageCheckStatus>(path, { hour });
      apply(data);
      if (rows) open({ host: true, rows });
      if (hour !== undefined)
        toast.success(
          t('containers.checkSchedule') +
            ' · ' +
            (data.hour === null
              ? t('common.disabled')
              : String(data.hour).padStart(2, '0') + ':00 UTC'),
        );
    } catch (error) {
      toast.error(errorMessage(error));
      refresh();
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  return {
    dialog,
    close: () => open(undefined),
    start: (rows: DockerRow[], all: boolean) => {
      if (!enabled || !all) open({ rows, host: false });
      else if (running) open({ rows, host: true });
      else void update(undefined, rows);
    },
    last: (rows: DockerRow[]) => open({ rows, host: true }),
    canConfigure: enabled && !!status,
    task: enabled ? status?.task : undefined,
    busy,
    host:
      dialog?.host && status
        ? {
            ...status,
            error: loadError,
            start: () => void update(),
            configure: (hour: number) => void update(hour),
            busy,
          }
        : undefined,
  };
}
