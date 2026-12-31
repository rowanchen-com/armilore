import { useEffect, useState } from 'react';
import { runtimeOptionsPath, type FastCgiRuntime } from '@/lib/apps/fastcgi';
import { api, errorMessage } from '@/lib/api';
import type { Website } from './types';

export type EngineBinding = { package: string; install_id: number };
type Engine = EngineBinding & {
  name: string;
  version: string;
  fastcgi_ready: boolean;
  status: 'incomplete' | 'unknown' | 'running' | 'stopped';
};

type Engines = {
  sites_dir: string;
  providers: Engine[];
};

export function useSiteEnvironment(
  phpSite: boolean,
  previous?: string,
  active = true,
  editing?: Website,
  previousPool?: string,
  siteDomain?: string,
) {
  const [directory, setDirectoryValue] = useState('');
  const [directoryTouched, setDirectoryTouched] = useState(false);
  const [php, setPhp] = useState(previous || undefined);
  const [pool, setPool] = useState(previousPool || '');
  const [engines, setEngines] = useState<Engines>();
  const [chosen, setChosen] = useState<EngineBinding>();
  const [runtimeOptions, setRuntimeOptions] = useState<FastCgiRuntime[]>([]);
  const [error, setError] = useState('');
  const [revision, refresh] = useState(0);
  const setDirectory = (value: string) => {
    setDirectoryTouched(true);
    setDirectoryValue(value);
  };
  useEffect(() => {
    if (!active) return;
    const onFocus = () => refresh((n) => n + 1);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [active]);
  useEffect(() => {
    if (!active) return;
    let live = true;
    Promise.all([
      api.get<Engines>('/websites/engines', true),
      phpSite ? api.get<FastCgiRuntime[]>(runtimeOptionsPath, true) : Promise.resolve([]),
    ])
      .then(([current, versions]) => {
        if (!live) return;
        setEngines(current);
        if (current.providers.length) setChosen((old) => old ?? current.providers[0]);
        setRuntimeOptions(versions);
        const ready = versions.filter((item) => item.ready);
        // Snapshot a single default once. A later refresh must not silently switch versions.
        if (ready.length === 1) setPhp((value) => value ?? ready[0].binding);
        setError('');
      })
      .catch((err: unknown) => {
        if (live) setError(errorMessage(err));
      });
    return () => {
      live = false;
    };
  }, [active, phpSite, revision]);
  const suggestedDirectory = siteDomain
    ?.trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '');
  const visibleDirectory = !editing && !directoryTouched ? suggestedDirectory || '' : directory;
  const folder = visibleDirectory.trim();
  const validDirectory = !folder || /^[a-z0-9_][a-z0-9_.-]{0,254}$/i.test(folder);
  const parent = engines?.sites_dir;
  const prefix = parent && parent + '/';
  const newRoot = prefix && folder ? prefix + folder : undefined;
  const options = engines?.providers ?? [];
  const expected = editing
    ? { package: editing.provider, install_id: editing.spec?.provider_install_id }
    : chosen;
  const selectedEngine = options.find(
    (item) => item.package === expected?.package && item.install_id === expected.install_id,
  );
  const engine = selectedEngine
    ? { package: selectedEngine.package, install_id: selectedEngine.install_id }
    : undefined;
  const missingFastCgi =
    phpSite && selectedEngine?.status === 'running' && !selectedEngine.fastcgi_ready;
  const selectedRuntime = runtimeOptions.find((item) => item.binding === php);
  const poolOptions = selectedRuntime?.pools ?? [];
  const selectedPool = poolOptions.find((item) => item.name === pool);
  const runtimeReady = pool
    ? !!selectedPool?.ready &&
      (selectedPool.owner_id === null || selectedPool.owner_id === editing?.id)
    : !!selectedRuntime?.ready;
  function engineReady() {
    return (
      !!engines &&
      !error &&
      !!selectedEngine &&
      selectedEngine.status === 'running' &&
      !missingFastCgi
    );
  }
  return {
    engineReady,
    engine,
    selectedEngine,
    engineOptions: editing ? [] : options,
    engineName: selectedEngine?.name || editing?.provider_name || expected?.package,
    selectEngine: (id: number) => setChosen(options.find((item) => item.install_id === id)),
    missingFastCgi,
    directory: visibleDirectory,
    setDirectory,
    prefix,
    newRoot,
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
    refresh: () => refresh((n) => n + 1),
  };
}
