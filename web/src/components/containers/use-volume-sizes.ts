import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { errorMessage } from '@/lib/api';
import type { AgentTarget } from '@/lib/agent-target';
import { dockerDetail } from '@/lib/docker/api';
import type { DockerRow } from '@/lib/docker/resources';
import { useI18n } from '@/hooks/use-i18n';

type Sizes = Record<string, { created: string | null; driver: string; bytes: number }>;

// Never trigger disk accounting on tab open, filter changes or inventory polling.
export function useVolumeSizes(volumes: DockerRow[] | undefined, node?: AgentTarget) {
  const { t } = useI18n();
  const [snapshot, setSnapshot] = useState<{ sizes: Sizes; time: number; scope: string }>();
  const [loading, setLoading] = useState(false);
  const current = useRef<AbortController | null>(null);
  const scope = node ? node.id + '-' + node.binding : 'local';
  const active = !!volumes;
  useEffect(() => {
    return () => {
      current.current?.abort();
      current.current = null;
    };
  }, [scope, active]);
  const record = snapshot?.scope === scope ? snapshot : undefined;
  const items = useMemo(
    () =>
      !record
        ? volumes
        : volumes?.map((row) => {
            if (!row.Name || !Object.hasOwn(record.sizes, row.Name)) return row;
            const measure = record.sizes[row.Name];
            return measure.driver === row.Driver &&
              (!measure.created || measure.created === row.CreatedAt)
              ? { ...row, VolumeBytes: measure.bytes }
              : row;
          }),
    [volumes, record],
  );
  async function scan() {
    if (current.current || !volumes?.length) return;
    const controller = new AbortController();
    current.current = controller;
    setLoading(true);
    try {
      const { sizes } = await dockerDetail<{ sizes: Sizes }>(
        'volume_sizes',
        'system',
        node,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (!sizes || !Object.keys(sizes).length) {
        setSnapshot(undefined);
        toast.error(t('containers.noVolumeSizes'));
        return;
      }
      setSnapshot({ sizes, time: Date.now() / 1000, scope });
    } catch (error) {
      if (!controller.signal.aborted) toast.error(errorMessage(error));
    } finally {
      if (!current.current || current.current === controller) {
        current.current = null;
        setLoading(false);
      }
    }
  }
  return { items, scan, loading, time: record?.time };
}
