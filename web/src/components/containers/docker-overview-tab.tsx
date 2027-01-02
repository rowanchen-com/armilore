import { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  Cloud,
  Cube,
  Database,
  Files,
  Package,
  PauseCircle,
  PlayCircle,
  ShareNetwork,
  Stack,
  StopCircle,
} from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import type { AgentTarget } from '@/lib/agent-target';
import { errorMessage } from '@/lib/api';
import { dockerSystem } from '@/lib/docker/api';
import type { DockerResource, PruneAction } from '@/lib/docker/resources';
import { cacheWriter, getCachedResponse } from '@/lib/query-cache';
import { DockerDiskUsage } from './docker-disk-usage';

const metrics = [
  ['containers', 'containers.containers', Cube, 'containers', ''],
  ['containers_running', 'common.running', PlayCircle, 'containers', 'running'],
  ['containers_paused', 'dk.paused', PauseCircle, 'containers', 'paused'],
  ['containers_stopped', 'common.stopped', StopCircle, 'containers', 'stopped'],
  ['compose_projects', 'containers.compose', Package, 'compose', ''],
  ['compose_templates', 'dk.templates', Files, 'templates', ''],
  ['images', 'containers.images', Stack, 'images', ''],
  ['registries', 'dk.registryTab', Cloud, 'registries', ''],
  ['networks', 'containers.networks', ShareNetwork, 'networks', ''],
  ['volumes', 'containers.volumes', Database, 'volumes', ''],
] as const;

type Overview = {
  available: boolean;
} & Partial<Record<(typeof metrics)[number][0], number | null>>;

interface Props {
  node?: AgentTarget;
  revision: number;
  pending: boolean;
  onLoadingChange: (loading: boolean) => void;
  onFilter: (
    resource: DockerResource | 'templates' | 'registries' | 'settings',
    filter?: string,
  ) => void;
  onPrune: (action: PruneAction) => void;
  onRetry: () => void;
}

export function DockerOverviewTab({
  node,
  revision,
  pending,
  onLoadingChange,
  onFilter,
  onPrune,
  onRetry,
}: Props) {
  const { t, locale } = useI18n();
  const { isAdmin } = useAuth();
  const localAdmin = !node && isAdmin;
  const key = 'docker:overview:' + (node ? `${node.id}:${node.binding}` : 'local');
  const [overview, setOverview] = useState(() => getCachedResponse<Overview>(key));
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const writer = cacheWriter(key, signal);
    onLoadingChange(true);
    dockerSystem<Overview>('overview', node, signal)
      .then((data) => {
        if (signal.aborted) return;
        writer.save(data);
        setOverview(data);
        setError('');
      })
      .catch((err: unknown) => {
        if (!signal.aborted) setError(errorMessage(err));
      })
      .finally(() => {
        writer.dispose();
        if (!signal.aborted) onLoadingChange(false);
      });
    return () => {
      controller.abort();
      onLoadingChange(false);
    };
  }, [key, node, revision, onLoadingChange]);

  if (error || overview?.available === false) {
    const unsupported = node && /unknown detail|unsupported (?:detail|method)/i.test(error);
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 border-t p-card text-sm">
        <p className="min-w-0 flex-1 wrap-anywhere text-destructive">
          {unsupported ? t('containers.nodeUpgrade') : error || t('containers.dockerUnavailable')}
        </p>
        {localAdmin && (
          <Button size="sm" onClick={() => onFilter('settings')}>
            {t('containers.settings')}
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={onRetry}>
          {t('containers.retry')}
        </Button>
      </div>
    );
  }
  if (!overview) {
    return (
      <p role="status" className="border-t p-card text-sm text-muted-foreground">
        {t('common.loading')}
      </p>
    );
  }

  return (
    <div className="@container space-y-5 border-t p-card">
      <div
        className={
          localAdmin
            ? 'grid grid-cols-2 gap-3 @min-[46rem]:grid-cols-5'
            : 'grid grid-cols-2 gap-3 @min-[46rem]:grid-cols-4'
        }
      >
        {metrics.map(([field, label, Icon, resource, filter]) => {
          if (!localAdmin && (resource === 'templates' || resource === 'registries')) return null;
          // Agents predating the extra counts still support their original overview.
          if (node && overview[field] === undefined) return null;
          return (
            <button
              type="button"
              key={field}
              onClick={() => onFilter(resource, filter)}
              className="group min-w-0 cursor-pointer rounded-lg border p-4 text-left transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="flex items-center gap-2 text-sm text-muted-foreground">
                <Icon aria-hidden className="size-4 shrink-0" />
                <span className="wrap-anywhere">{t(label)}</span>
                <ArrowUpRight
                  aria-hidden
                  className="ml-auto size-3.5 shrink-0 opacity-0 group-hover:opacity-100"
                />
              </span>
              <span className="mt-1.5 block text-xl font-semibold tabular-nums">
                {overview[field]?.toLocaleString(locale) ?? '—'}
              </span>
            </button>
          );
        })}
      </div>
      <DockerDiskUsage
        node={node}
        revision={revision}
        pending={pending}
        onFilter={onFilter}
        onPrune={localAdmin ? onPrune : undefined}
      />
    </div>
  );
}
