import { useEffect, useState } from 'react';
import { ArrowUpRight } from '@phosphor-icons/react';
import { RefreshButton } from '@/components/common/refresh-button';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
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
  revision: number;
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

interface Snapshot {
  node?: AgentTarget;
  revision: number;
  attempt: number;
  items?: Usage[];
  error?: string;
}

export function DockerDiskUsage({ node, revision, pending, onFilter, onPrune }: Props) {
  const { t } = useI18n();
  const [attempt, setAttempt] = useState(0);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const current = snapshot?.node === node ? snapshot : undefined;
  const busy = !current || current.revision !== revision || current.attempt !== attempt;
  const items = current?.items;
  const error = !busy && current?.error;
  useEffect(() => {
    const controller = new AbortController();
    dockerSystem<{ items: Usage[] }>('disk_usage', node, controller.signal)
      .then(({ items }) => {
        if (!controller.signal.aborted) setSnapshot({ node, revision, attempt, items });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        const error = errorMessage(err);
        setSnapshot((previous) => ({
          node,
          revision,
          attempt,
          items: previous?.node === node ? previous?.items : undefined,
          error,
        }));
      });
    return () => controller.abort();
  }, [node, revision, attempt]);

  return (
    <Card className="@container min-w-0" aria-busy={busy}>
      <CardHeader>
        <CardTitle>{t('dk.diskUsage')}</CardTitle>
        <RefreshButton compact loading={busy} onClick={() => setAttempt((n) => n + 1)} />
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {error && (
          <p className="break-words text-destructive" role="alert">
            {error}
          </p>
        )}
        {!error && !items?.length && (
          <p className="text-muted-foreground" role="status">
            {t(busy ? 'common.loading' : 'common.empty')}
          </p>
        )}
        {!!items?.length && (
          <div className="grid gap-x-6 gap-y-4 @min-[32rem]:grid-cols-2 @min-[66rem]:grid-cols-4">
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
                        className="inline-flex cursor-pointer items-center gap-1 rounded-sm font-medium hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={() => onFilter(kind)}
                      >
                        {kind === 'volumes'
                          ? t('containers.diskLocalVolumes')
                          : t(`containers.${kind}`)}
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
                        className="h-auto max-w-full px-0 py-0.5 whitespace-normal"
                        disabled={pending || busy || !!error || Number(row.TotalCount) === 0}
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
        {onPrune && !!items?.length && (
          <p className="text-xs text-muted-foreground">{t('containers.reclaimHint')}</p>
        )}
      </CardContent>
    </Card>
  );
}
