import { useEffect, useState } from 'react';
import { ArrowUpRight, ArrowsClockwise } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/hooks/use-i18n';
import { taskAction } from '@/lib/tasks/actions';
import type { AgentTarget } from '@/lib/agent-target';
import { errorMessage } from '@/lib/api';
import { pruneActions, type DockerResource, type PruneAction } from '@/lib/docker/resources';
import { dockerSystem } from '@/lib/docker/api';

interface Usage {
  Type: string;
  TotalCount?: number | string;
  Active?: number | string;
  Size: string;
  Reclaimable: string;
}

type Props = {
  node?: AgentTarget;
  cgroup: string;
  pending: boolean;
  onFilter: (resource: DockerResource) => void;
  onPrune?: (action: PruneAction) => void;
};

function resource(type: string) {
  switch (type) {
    case 'Images':
      return 'images';
    case 'Containers':
      return 'containers';
    case 'Local Volumes':
      return 'volumes';
    case 'Build Cache':
      return 'cache';
  }
}

export function DockerDiskUsage({ node, cgroup, pending, onFilter, onPrune }: Props) {
  const { t } = useI18n();
  const [revision, setRevision] = useState(0);
  const [items, setItems] = useState<Usage[]>();
  const [error, setError] = useState('');
  const busy = !items && !error;
  useEffect(() => {
    const controller = new AbortController();
    dockerSystem<{ items: Usage[] }>('disk_usage', node, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setItems(result.items);
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(err));
      });
    return () => controller.abort();
  }, [node, revision]);
  function reload() {
    setItems(undefined);
    setError('');
    setRevision((n) => n + 1);
  }
  return (
    <div className="border-t bg-muted/20" aria-busy={busy}>
      {error && (
        <p className="px-card pt-3 break-words text-destructive" role="alert">
          {error}
        </p>
      )}
      {(busy || items?.length === 0) && (
        <p className="px-card pt-3" role="status">
          {t(busy ? 'common.loading' : 'common.empty')}
        </p>
      )}
      {!!items?.length && (
        <div className="grid gap-x-6 gap-y-4 px-card pt-4 @min-[34rem]:grid-cols-2 @min-[72rem]:grid-cols-4">
          {items.map((row) => {
            const kind = resource(row.Type);
            const action = kind && pruneActions[kind];
            const ratio = row.Reclaimable?.match(/\((\d+(?:\.\d+)?)%\)/)?.[1];
            const percent = ratio === undefined ? undefined : Math.min(100, Number(ratio));
            return (
              <div key={row.Type} className="flex min-w-0 flex-col gap-1.5">
                <div className="flex flex-wrap items-center justify-between gap-x-2">
                  {kind && kind !== 'cache' ? (
                    <button
                      type="button"
                      className="inline-flex cursor-pointer items-center gap-1 font-medium hover:underline"
                      onClick={() => onFilter(kind)}
                    >
                      {t(`containers.${kind}`)}
                      <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0" />
                    </button>
                  ) : (
                    <span className="font-medium">
                      {kind === 'cache' ? t('containers.buildCache') : row.Type}
                    </span>
                  )}
                  <span className="font-semibold tabular-nums">{row.Size || '—'}</span>
                </div>
                <div className="text-xs text-muted-foreground tabular-nums">
                  {t('containers.diskActive')} {row.Active ?? '—'} / {row.TotalCount ?? '—'}
                </div>
                {percent !== undefined && (
                  <div aria-hidden="true" className="h-1 overflow-hidden rounded-full bg-border">
                    <div
                      className="h-full rounded-full bg-emerald-600 dark:bg-emerald-400"
                      style={{ width: percent + '%' }}
                    />
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
                  <span className="text-muted-foreground tabular-nums">
                    {t('dk.reclaim')} {row.Reclaimable || '—'}
                  </span>
                  {onPrune && action && (
                    <Button
                      size="xs"
                      variant="link"
                      className="px-0"
                      disabled={pending || Number(row.TotalCount) === 0}
                      onClick={() => onPrune(action)}
                    >
                      {taskAction(action, t)}
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-card py-2 text-xs text-muted-foreground">
        {cgroup && <span>cgroup {cgroup}</span>}
        {onPrune && !!items?.length && <span>{t('containers.reclaimHint')}</span>}
        <Button variant="ghost" size="xs" className="ml-auto" disabled={busy} onClick={reload}>
          <ArrowsClockwise
            aria-hidden="true"
            className={busy ? 'size-3.5 motion-safe:animate-spin' : 'size-3.5'}
          />
          {t(error ? 'containers.retry' : 'common.refresh')}
        </Button>
      </div>
    </div>
  );
}
