import { useCallback, useState } from 'react';
import { runtimeOptionsPath, type FastCgiRuntime } from '@/lib/apps/fastcgi';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { getCachedResponse } from '@/lib/query-cache';
import { siteFolder } from './domain-values';
import { validSiteFolder } from './site-validation';
import type { Website } from './types';

export type EngineBinding = { package: string; install_id: number };
type Engine = EngineBinding & {
  site_dir?: string;
  bind_host?: string;
  http_port?: number;
  https_port?: number;
  instance_name: string;
  container_name: string;
  name: string;
  version: string;
  fastcgi_ready: boolean;
  status: 'incomplete' | 'unknown' | 'running' | 'stopped';
};

export type Engines = {
  sites_dir: string;
  providers: Engine[];
};

export function useSiteEnvironment(
  phpSite: boolean,
  previous?: string,
  active = true,
  editing?: Website,
  previousPool?: string,
) {
  const [directory, setDirectory] = useState<string>();
  const [php, setPhp] = useState(previous || undefined);
  const [pool, setPool] = useState(previousPool || '');
  const [engines, setEngines] = useState<Engines | undefined>(() =>
    getCachedResponse<Engines>('/websites/engines'),
  );
  const [chosen, setChosen] = useState<EngineBinding>();
  const [runtimeOptions, setRuntimeOptions] = useState<FastCgiRuntime[]>(
    () => getCachedResponse<FastCgiRuntime[]>(runtimeOptionsPath) ?? [],
  );
  const [revision, refresh] = useState(0);
  const readEngines = useCallback(
    async (read: PollFetcher) => {
      if (active) setEngines(await read<Engines>('/websites/engines'));
    },
    [active],
  );
  const readRuntimes = useCallback(
    async (read: PollFetcher) => {
      if (!active || !phpSite) return;
      const versions = await read<FastCgiRuntime[]>(runtimeOptionsPath);
      setRuntimeOptions(versions);
      const ready = versions.filter((item) => item.ready);
      // A refresh must not replace an explicit version or pool selection.
      // When creating a new PHP site, default to the highest ready PHP version.
      if (ready.length > 0) {
        const preferredRuntime = ready.reduce((best, item) => {
          const a = item.version.split('.').map(Number);
          const b = best.version.split('.').map(Number);
          for (let i = 0; i < Math.max(a.length, b.length); i++) {
            const diff = (a[i] || 0) - (b[i] || 0);
            if (diff !== 0) return diff > 0 ? item : best;
          }
          return best;
        });
        setPhp((value) => value ?? preferredRuntime.binding);
      }
    },
    [active, phpSite],
  );
  const optionsForRead = { trackProgress: false, pollMs: 0, delayMs: 0, refreshKey: revision };
  const providers = usePolling(readEngines, optionsForRead);
  const runtimes = usePolling(readRuntimes, optionsForRead);
  const runtimeError = phpSite ? runtimes.loadError : '';
  const error = providers.loadError || runtimeError;
  const runtimeLoading = phpSite && runtimes.loading;
  const validDirectory = directory === undefined || validSiteFolder(directory.trim());
  const options = engines?.providers ?? [];
  const preferred =
    options.find((item) => item.status === 'running' && (!phpSite || item.fastcgi_ready)) ??
    options.find((item) => item.status === 'running') ??
    options[0];
  const expected = editing
    ? { package: editing.provider, install_id: editing.spec?.provider_install_id }
    : (chosen ?? preferred);
  const selectedEngine = options.find(
    (item) => item.package === expected?.package && item.install_id === expected.install_id,
  );
  const parent = selectedEngine?.site_dir ?? engines?.sites_dir;
  const prefix = parent && parent + '/';
  function siteDirectory(domain: string) {
    const suggested =
      !editing && domain && validSiteFolder(siteFolder(domain)) ? siteFolder(domain) : '';
    const visibleDirectory = directory ?? suggested;
    const folder = visibleDirectory.trim();
    return { directory: visibleDirectory, newRoot: prefix && folder ? prefix + folder : undefined };
  }
  const engine = selectedEngine
    ? { package: selectedEngine.package, install_id: selectedEngine.install_id }
    : undefined;
  const missingFastCgi =
    phpSite && selectedEngine?.status === 'running' && !selectedEngine.fastcgi_ready;
  const selectedRuntime = runtimeOptions.find((item) => item.binding === php);
  const poolOptions = selectedRuntime?.pools ?? [];
  const selectedPool = poolOptions.find((item) => item.name === pool);
  const runtimeReady =
    !runtimeLoading &&
    !runtimeError &&
    (pool
      ? !!selectedPool?.ready &&
        (selectedPool.owner_id === null || selectedPool.owner_id === editing?.id)
      : !!selectedRuntime?.ready);
  function engineIssue() {
    if (missingFastCgi) return 'web.fastCgiParamsMissing';
    switch (selectedEngine?.status) {
      case 'stopped':
        return 'web.engineStopped';
      case 'incomplete':
        return 'web.engineIncomplete';
      case 'unknown':
        return 'web.engineUnknown';
      default:
        return 'web.noEngine';
    }
  }
  function engineReady() {
    return (
      !!engines &&
      !providers.loading &&
      !error &&
      !!selectedEngine &&
      selectedEngine.status === 'running' &&
      !missingFastCgi
    );
  }
  return {
    engineIssue,
    engineReady,
    engine,
    selectedEngine,
    engineOptions: editing ? [] : options,
    engineName: selectedEngine?.name || editing?.provider_name || expected?.package,
    selectEngine: (id: number) => setChosen(options.find((item) => item.install_id === id)),
    missingFastCgi,
    siteDirectory,
    customDirectory: directory !== undefined,
    resetDirectory: () => setDirectory(undefined),
    setDirectory,
    prefix,
    validDirectory,
    engines,
    runtimeOptions,
    selectedRuntime,
    php: php ?? '',
    setPhp,
    pool,
    runtimeReady,
    setPool,
    poolOptions,
    error,
    engineError: providers.loadError,
    engineLoading: providers.loading,
    runtimeError,
    runtimeLoading,
    refresh: () => refresh((n) => n + 1),
  };
}
