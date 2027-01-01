import { useEffect, useState } from 'react';
import { CaretDown } from '@phosphor-icons/react';
import { DockerIcon } from '@/components/containers/docker-icon';
import { Card } from '@/components/ui/card';
import { useI18n } from '@/hooks/use-i18n';
import { dockerSystem } from '@/lib/docker/api';
import { cacheWriter, getCachedResponse } from '@/lib/query-cache';
import type { AgentTarget } from '@/lib/agent-target';
import type { containerCounts, DockerResource, PruneAction } from '@/lib/docker/resources';
import { DockerDiskUsage } from './docker-disk-usage';

interface Overview {
  available: boolean;
  server_version: string;
  compose_version?: string | null;
  docker_root_dir: string;
  storage_driver: string;
  cgroup_driver: string;
  cgroup_version: string;
  containers: number | null;
  containers_running: number | null;
  containers_paused: number | null;
  containers_stopped: number | null;
  images: number | null;
}

type Props = {
  node?: AgentTarget;
  revision: number;
  counts?: ReturnType<typeof containerCounts>;
  active?: string;
  onFilter: (resource: DockerResource, state?: string) => void;
  onPrune?: (action: PruneAction) => void;
  pending: boolean;
};

function overviewKey(node?: AgentTarget) {
  return `docker:overview:${node ? `${node.id}:${node.binding}` : 'local'}`;
}

export function DockerOverview({
  node,
  revision,
  counts,
  active,
  onFilter,
  onPrune,
  pending,
}: Props) {
  const { t } = useI18n();
  const [data, setData] = useState<Overview | undefined>(() =>
    getCachedResponse<Overview>(overviewKey(node)),
  );
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const writer = cacheWriter(overviewKey(node), signal);
    dockerSystem<Overview>('overview', node, signal)
      .then((v) => {
        if (!signal.aborted) {
          if (v?.available) writer.save(v);
          setData(v);
        }
      })
      .catch(() => {
        if (!signal.aborted) setData(undefined);
      })
      .finally(writer.dispose);
    return () => controller.abort();
  }, [node, revision]);
  if (!data?.available) return null;
  const totals = counts ?? data;
  const metrics = [
    [t('dk.overviewContainers'), totals.containers, ''],
    [t('common.running'), totals.containers_running, 'running'],
    [t('dk.paused'), totals.containers_paused, 'paused'],
    [t('common.stopped'), totals.containers_stopped, 'stopped'],
    [t('containers.problems'), counts?.issues, 'issues'],
    [t('dk.overviewImages'), data.images, 'images'],
  ] as const;
  return (
    <Card className="@container overflow-hidden">
      <div className="grid grid-cols-3 @min-[40rem]:grid-cols-6 @min-[60rem]:grid-cols-[1.25fr_repeat(6,minmax(0,1fr))]">
        <div className="col-span-full flex min-w-0 items-center gap-2.5 px-card py-3 @min-[60rem]:col-span-1">
          <DockerIcon className="size-8 shrink-0 text-[#1d72d8] dark:text-sky-400" />
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 @min-[60rem]:block">
            <h2 className="font-semibold">Docker</h2>
            <p className="truncate text-sm text-muted-foreground">{data.server_version}</p>
          </div>
        </div>
        {metrics.map(([label, count, key]) => (
          <button
            type="button"
            key={key}
            aria-pressed={active === key}
            className="min-w-0 cursor-pointer border-b-2 border-transparent px-3 py-3 text-left transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-pressed:border-primary aria-pressed:bg-muted/60 @min-[72rem]:px-card"
            onClick={() => (key === 'images' ? onFilter('images') : onFilter('containers', key))}
          >
            <span className="block text-sm break-words text-muted-foreground">{label}</span>
            <span
              className={
                key === 'issues' && count
                  ? 'text-xl font-semibold text-destructive tabular-nums'
                  : 'text-xl font-semibold tabular-nums'
              }
            >
              {count ?? '—'}
            </span>
          </button>
        ))}
      </div>
      <details
        className="group border-t text-sm"
        open={expanded}
        onToggle={(event) => setExpanded(event.currentTarget.open)}
      >
        <summary className="flex cursor-pointer list-none items-center gap-3 px-card py-2 text-muted-foreground transition-colors hover:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
          <span className="flex min-w-0 flex-1 flex-col gap-x-3 @min-[32rem]:flex-row @min-[32rem]:items-center">
            {data.compose_version && (
              <span className="truncate @min-[32rem]:shrink-0">Compose {data.compose_version}</span>
            )}
            <span className="truncate @min-[32rem]:shrink-0">
              {t('dk.overviewDriver')} {data.storage_driver}
            </span>
            <span className="truncate" title={data.docker_root_dir}>
              {data.docker_root_dir}
            </span>
          </span>
          <span className="inline-flex shrink-0 items-center gap-1.5 font-medium text-foreground">
            {t('dk.diskUsage')}
            <CaretDown
              aria-hidden="true"
              className="size-4 shrink-0 transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none"
            />
          </span>
        </summary>
        {expanded && (
          <DockerDiskUsage
            key={revision}
            node={node}
            pending={pending}
            onFilter={onFilter}
            onPrune={onPrune}
            cgroup={[data.cgroup_version && 'v' + data.cgroup_version, data.cgroup_driver]
              .filter(Boolean)
              .join(' / ')}
          />
        )}
      </details>
    </Card>
  );
}
