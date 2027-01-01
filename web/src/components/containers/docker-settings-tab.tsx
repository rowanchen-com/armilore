import { useEffect, useState } from 'react';
import { Cloud, Package } from '@phosphor-icons/react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import type { AgentTarget } from '@/lib/agent-target';
import { errorMessage } from '@/lib/api';
import { dockerSystem } from '@/lib/docker/api';
import type { DockerResource, PruneAction } from '@/lib/docker/resources';
import { cacheWriter, getCachedResponse } from '@/lib/query-cache';
import { DaemonConfigCard } from './daemon-config-card';
import { DockerDiskUsage } from './docker-disk-usage';
import { DockerIcon } from './docker-icon';

interface Overview {
  available: boolean;
  server_version: string;
  compose_version?: string | null;
  docker_root_dir: string;
  storage_driver: string;
  cgroup_driver: string;
  cgroup_version: string;
}

interface Props {
  node?: AgentTarget;
  revision: number;
  pending: boolean;
  onLoadingChange: (loading: boolean) => void;
  onSavingChange: (saving: boolean) => void;
  onSaved: () => void;
  onFilter: (resource: DockerResource) => void;
  onPrune: (action: PruneAction) => void;
  onRegistry: () => void;
  onTemplates: () => void;
}

export function DockerSettingsTab({
  node,
  revision,
  pending,
  onLoadingChange,
  onSavingChange,
  onSaved,
  onFilter,
  onPrune,
  onRegistry,
  onTemplates,
}: Props) {
  const { t } = useI18n();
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
    return () => controller.abort();
  }, [key, node, revision, onLoadingChange]);

  const engine = overview?.available ? overview : undefined;
  const ready = !!engine && !error;
  const cgroup = engine?.cgroup_version?.replace(/^v/, '');
  if (node && /unknown detail|unsupported (?:detail|method)/i.test(error)) {
    return (
      <p className="border-t p-card text-sm text-muted-foreground">{t('containers.nodeUpgrade')}</p>
    );
  }

  return (
    <div className="space-y-5 border-t p-card">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/30 px-4 py-3">
        <div className="flex min-w-0 flex-[1_1_24rem] items-center gap-3">
          <DockerIcon className="size-8 shrink-0 text-[#1d72d8] dark:text-sky-400" />
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-semibold">Docker</h2>
              {engine && (
                <span className="text-sm text-muted-foreground">{engine.server_version}</span>
              )}
              {!overview && !error ? (
                <span role="status" className="text-sm text-muted-foreground">
                  {t('common.loading')}
                </span>
              ) : (
                <Badge variant={ready ? 'success' : 'destructive'}>
                  {t(ready ? 'common.running' : 'containers.problems')}
                </Badge>
              )}
            </div>
            {engine && (
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                {engine.compose_version && <span>Compose {engine.compose_version}</span>}
                {engine.storage_driver && (
                  <span>
                    {t('dk.overviewDriver')} {engine.storage_driver}
                  </span>
                )}
                {cgroup && (
                  <span>
                    cgroup v{cgroup}
                    {engine.cgroup_driver && ' / ' + engine.cgroup_driver}
                  </span>
                )}
                <code className="min-w-0 truncate" title={engine.docker_root_dir}>
                  {engine.docker_root_dir}
                </code>
              </div>
            )}
            {(error || overview?.available === false) && (
              <p role="alert" className="text-sm break-words text-muted-foreground">
                {error || t('containers.dockerUnavailable')}
              </p>
            )}
          </div>
        </div>
        {localAdmin && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" disabled={pending} onClick={onRegistry}>
              <Cloud />
              {t('dk.registry')}
            </Button>
            <Button variant="outline" size="sm" disabled={pending} onClick={onTemplates}>
              <Package />
              {t('dk.templates')}
            </Button>
          </div>
        )}
      </div>
      {(!node || engine) && (
        <DockerDiskUsage
          node={node}
          revision={revision}
          pending={pending || !ready}
          onFilter={onFilter}
          onPrune={localAdmin ? onPrune : undefined}
        />
      )}
      {localAdmin && (
        <DaemonConfigCard
          revision={revision}
          pending={pending}
          onSavingChange={onSavingChange}
          onSaved={onSaved}
        />
      )}
    </div>
  );
}
