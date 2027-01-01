import { usePanelCacheState, usePanelTab } from '@/hooks/use-panel-cache-state';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { isContainerApp } from '@/lib/apps/instances';
import type { InstalledAppInstance } from '@/lib/apps/types';
import { useAppCatalog } from './use-app-catalog';

type AppsTab = 'native' | 'container' | 'installed' | 'settings';

export function useAppNavigation() {
  const [params, setParams] = useSearchParams();
  const requestedTab = usePanelTab<AppsTab>(
    'apps',
    params.get('tab') ?? (params.has('group') || params.has('q') ? 'native' : null),
    ['native', 'container', 'installed', 'settings'],
    'native',
  );
  const focus = params.get('focus');
  const instance = params.get('instance');
  const catalog = useAppCatalog({
    pollIdle:
      requestedTab === 'installed' || requestedTab === 'settings' || !!focus || instance !== null,
    trackProgress: true,
  });
  const { installed, instancesReady, pkgById } = catalog;
  const app = pkgById(focus);
  const matches = focus ? installed.filter((item) => item.package === focus) : [];
  // A link to a removed instance must never open a sibling or an installation form.
  const selected =
    instance !== null
      ? matches.find((item) => String(item.install_id) === instance)
      : matches.length === 1
        ? matches[0]
        : undefined;
  let tab = requestedTab;
  if (!params.has('tab')) {
    if (instance !== null || matches.length) tab = 'installed';
    else if (app) tab = isContainerApp(app) ? 'container' : 'native';
  }
  const group = params.get('group') || 'all';
  // Typing filters immediately. Only a committed search or navigation changes history.
  const [draft, setDraft] = useState<{ params: URLSearchParams; value: string }>();
  const [savedSearch, setSavedSearch] = usePanelCacheState('search', 'apps', '');
  const query = draft?.params === params
    ? draft.value
    : params.get('q') ?? (focus || params.has('group') ? '' : savedSearch);
  function listParams(nextTab = tab, nextGroup = group, search = query) {
    const next = new URLSearchParams(params);
    for (const name of ['tab', 'group', 'q', 'focus', 'instance', 'view']) next.delete(name);
    next.set('tab', nextTab);
    if (nextGroup !== 'all') next.set('group', nextGroup);
    if (search) next.set('q', search);
    return next;
  }
  function showList(nextTab = tab, nextGroup = group, search = query) {
    const next = listParams(nextTab, nextGroup, search);
    setDraft(undefined);
    setSavedSearch(search);
    if (next.toString() !== params.toString())
      setParams(next, { replace: nextTab === tab && nextGroup === group });
  }
  function openInstance(item: InstalledAppInstance, view: 'status' | 'logs') {
    const next = listParams('installed');
    next.set('focus', item.package);
    next.set('instance', String(item.install_id));
    if (view === 'logs') next.set('view', view);
    setParams(next, { replace: true });
  }
  return {
    catalog,
    tab,
    group,
    query,
    setQuery: (value: string) => {
      setDraft({ params, value });
      setSavedSearch(value);
    },
    showList,
    openInstance,
    focus,
    multiple: instance === null && matches.length > 1,
    missingInstance: instancesReady && instance !== null && !selected,
    selected: instancesReady ? selected : undefined,
    initialTab: params.get('view') === 'logs' ? ('logs' as const) : ('status' as const),
    install: instancesReady && instance === null && !matches.length && !app?.installed ? app : null,
  };
}
