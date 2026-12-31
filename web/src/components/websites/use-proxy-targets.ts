import { useEffect, useState } from 'react';
import type { DaemonItem } from '@/components/system/daemons/types';
import { useAuth } from '@/hooks/use-auth';
import { apiRequest } from '@/lib/api';
import type { InstalledAppInstance } from '@/lib/apps/types';
import { dockerList } from '@/lib/docker/api';
import { getCachedResponse, setCachedResponse } from '@/lib/query-cache';
import {
  appTargets,
  containerTargets,
  projectTargets,
  type ProxyTarget,
  type Source,
} from './proxy-targets';

interface Options {
  targets: ProxyTarget[];
  error?: 'containers.dockerUnavailable' | 'web.proxyLoadFailed';
}

async function readSource(source: Source, signal: AbortSignal): Promise<Options> {
  const options = { signal, silent: true };
  if (source === 'apps') {
    return {
      targets: appTargets(await apiRequest<InstalledAppInstance[]>('/apps/installed', options)),
    };
  }
  if (source === 'projects') {
    return { targets: projectTargets(await apiRequest<DaemonItem[]>('/toolbox/daemons', options)) };
  }
  const docker = await dockerList('containers', undefined, signal, true);
  if (!docker.available) return { targets: [], error: 'containers.dockerUnavailable' };
  if (docker.error) return { targets: [], error: 'web.proxyLoadFailed' };
  return { targets: containerTargets(docker.containers ?? []) };
}

const adminSources: Source[] = ['containers', 'apps', 'projects'];
const userSources: Source[] = ['apps'];

// Cache only the display fields. A slow Docker daemon must not hold up the
// other lists, and refreshing options must never write to the upstream input.
const projectSources: Source[] = ['projects'];
export function useProxyTargets(only?: 'apps' | 'projects') {
  const { isAdmin } = useAuth();
  const sources =
    !isAdmin || only === 'apps' ? userSources : only === 'projects' ? projectSources : adminSources;
  const [groups, setGroups] = useState<Partial<Record<Source, Options>>>({});
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
    async function load(source: Source) {
      if (controller.signal.aborted) return;
      const key = 'site-proxy:' + source;
      const cached = revision === 0 ? getCachedResponse<Options>(key, 30_000) : undefined;
      const result =
        cached ??
        (await readSource(source, signal).catch((): Options => ({
          targets: [],
          error: 'web.proxyLoadFailed',
        })));
      if (controller.signal.aborted) return;
      // A refresh that reports a stopped daemon must replace old live options.
      if (!cached) setCachedResponse(key, result);
      setGroups((prev) => ({ ...prev, [source]: result }));
    }
    queueMicrotask(() => sources.forEach((source) => void load(source)));
    return () => controller.abort();
  }, [sources, revision]);
  return {
    sources,
    groups,
    loading: sources.some((source) => !groups[source]),
    refresh() {
      setGroups({});
      setRevision((value) => value + 1);
    },
  };
}
