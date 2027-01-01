import { useEffect, useState } from 'react';
import type { DaemonItem } from '@/components/system/daemons/types';
import { useAuth } from '@/hooks/use-auth';
import { apiRequest } from '@/lib/api';
import type { InstalledAppInstance } from '@/lib/apps/types';
import { dockerList } from '@/lib/docker/api';
import { cacheWriter, getCachedResponse } from '@/lib/query-cache';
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

async function readSource(source: Source, signal: AbortSignal, silent: boolean): Promise<Options> {
  const options = { signal, silent, trackProgress: false };
  if (source === 'apps') {
    return {
      targets: appTargets(await apiRequest<InstalledAppInstance[]>('/apps/installed', options)),
    };
  }
  if (source === 'projects') {
    return { targets: projectTargets(await apiRequest<DaemonItem[]>('/toolbox/daemons', options)) };
  }
  const docker = await dockerList('containers', undefined, signal);
  if (!docker.available) return { targets: [], error: 'containers.dockerUnavailable' };
  if (docker.error) return { targets: [], error: 'web.proxyLoadFailed' };
  return { targets: containerTargets(docker.containers ?? []) };
}

const adminSources: Source[] = ['containers', 'apps', 'projects'];
const userSources: Source[] = ['apps'];

// Cache only the display fields. A slow Docker daemon must not hold up the
// other lists, and refreshing options must never write to the upstream input.
const projectSources: Source[] = ['projects'];
const inactive: Source[] = [];
type Groups = Partial<Record<Source, Options>>;

function cachedGroups(sources: Source[]): Groups {
  const cached: Groups = {};
  for (const source of sources) {
    const hit = getCachedResponse<Options>('site-proxy:' + source, 5 * 60_000);
    if (hit) cached[source] = hit;
  }
  return cached;
}

export function useProxyTargets(only?: 'apps' | 'projects' | false) {
  const { isAdmin } = useAuth();
  const sources =
    only === false
      ? inactive
      : !isAdmin || only === 'apps'
        ? userSources
        : only === 'projects'
          ? projectSources
          : adminSources;
  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState(() => ({
    sources,
    revision,
    groups: cachedGroups(sources),
    pending: sources,
  }));
  const current = snapshot.sources === sources;
  const groups = current ? snapshot.groups : cachedGroups(sources);
  useEffect(() => {
    if (!sources.length) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
    const cached = cachedGroups(sources);
    async function load(source: Source) {
      const writer = cacheWriter('site-proxy:' + source, signal);
      const result = await readSource(source, signal, revision === 0 && !!cached[source]).catch(
        (): Options => ({ targets: [], error: 'web.proxyLoadFailed' }),
      );
      if (result.error !== 'web.proxyLoadFailed') writer.save(result);
      writer.dispose();
      if (controller.signal.aborted) return;
      setSnapshot((previous) => ({
        ...previous,
        groups: {
          ...previous.groups,
          [source]:
            result.error === 'web.proxyLoadFailed'
              ? { ...result, targets: previous.groups[source]?.targets ?? [] }
              : result,
        },
        pending: previous.pending.filter((s) => s !== source),
      }));
    }
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      setSnapshot((previous) => ({
        sources,
        revision,
        pending: sources,
        groups: previous.sources === sources ? previous.groups : cached,
      }));
      sources.forEach((source) => void load(source));
    });
    return () => controller.abort();
  }, [sources, revision]);
  return {
    sources,
    groups,
    loading: sources.some((source) => !groups[source]),
    refreshing:
      sources.length > 0 &&
      (!current || revision !== snapshot.revision || snapshot.pending.length > 0),
    refresh: () => setRevision((value) => value + 1),
  };
}
