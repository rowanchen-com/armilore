import { useEffect, useState } from 'react';
import { CaretDown } from '@phosphor-icons/react';
import { DockerIcon } from '@/components/docker-icon';
import { Card } from '@/components/ui/card';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';

interface Overview {
  available: boolean;
  server_version: string;
  docker_root_dir: string;
  storage_driver: string;
  cgroup_driver: string;
  cgroup_version: string;
  containers: number;
  containers_running: number;
  containers_paused: number;
  containers_stopped: number;
  images: number;
}

interface Usage {
  items: { Type: string; Size: string; Reclaimable: string }[];
}

export function DockerOverview({
  revision,
  onFilter,
}: {
  revision: number;
  onFilter: (resource: 'containers' | 'images', state: string) => void;
}) {
  const { t } = useI18n();
  const [data, setData] = useState<Overview>();
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    let active = true;
    api
      .get<Overview>('/containers/overview?disk=false', true)
      .then((v) => {
        if (active) setData(v);
      })
      .catch(() => {
        if (active) setData(undefined);
      });
    return () => {
      active = false;
    };
  }, [revision]);
  if (!data?.available) return null;
  const counts = [
    [t('dk.overviewContainers'), data.containers_running + ' / ' + data.containers, ''],
    [t('common.running'), data.containers_running, 'running'],
    [t('dk.paused'), data.containers_paused, 'paused'],
    [t('common.stopped'), data.containers_stopped, 'stopped'],
    [t('dk.overviewImages'), data.images, 'images'],
  ] as const;
  return (
    <Card className="overflow-hidden">
      <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6">
        <div className="flex items-center gap-3 px-card py-4">
          <DockerIcon className="size-9 shrink-0 text-[#1d72d8]" />
          <div className="min-w-0">
            <h2 className="font-semibold">Docker</h2>
            <p className="truncate text-sm text-muted-foreground">{data.server_version}</p>
          </div>
        </div>
        {counts.map(([label, count, key]) => (
          <button
            type="button"
            key={key}
            className="cursor-pointer px-card py-4 text-left transition-colors hover:bg-muted/60"
            onClick={() =>
              key === 'images' ? onFilter('images', '') : onFilter('containers', key)
            }
          >
            <span className="block text-sm text-muted-foreground">{label}</span>
            <span className="text-xl font-semibold tabular-nums">{count}</span>
          </button>
        ))}
      </div>
      <details
        className="group border-t text-sm"
        open={expanded}
        onToggle={(event) => setExpanded(event.currentTarget.open)}
      >
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-3 px-card py-2 text-muted-foreground">
          <span>
            {t('dk.overviewDriver')} {data.storage_driver}
          </span>
          <span className="truncate">{data.docker_root_dir}</span>
          <span className="ml-auto">{t('dk.diskUsage')}</span>
          <CaretDown className="group-open:rotate-180" />
        </summary>
        <div className="grid gap-3 border-t bg-muted/30 px-card py-4 sm:grid-cols-2 xl:grid-cols-4">
          {expanded && <DiskUsage key={revision} />}
          <div className="col-span-full text-muted-foreground">
            cgroup v{data.cgroup_version} / {data.cgroup_driver}
          </div>
        </div>
      </details>
    </Card>
  );
}

function DiskUsage() {
  const { t } = useI18n();
  const [usage, setUsage] = useState<Usage>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    api
      .get<Usage>('/containers/disk-usage', true)
      .then((result) => {
        if (active) setUsage(result);
      })
      .catch((err) => {
        if (active) setError(errorMessage(err));
      });
    return () => {
      active = false;
    };
  }, []);
  return (
    <>
      {error && (
        <div className="col-span-full text-destructive" role="alert">
          {error}
        </div>
      )}
      {!error && !usage && <div role="status">{t('common.loading')}</div>}
      {usage?.items.map((row) => (
        <div key={row.Type}>
          <div className="font-medium">
            {row.Type} {row.Size}
          </div>
          <span className="text-muted-foreground">
            {t('dk.reclaim')} {row.Reclaimable}
          </span>
        </div>
      ))}
    </>
  );
}
