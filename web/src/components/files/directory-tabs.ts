import type { FileEntry } from './types';
import type { FileSort } from './use-file-list';

export type DirectoryView = {
  filter: string;
  hidden: boolean;
  sort: { key: FileSort; descending: boolean };
  anchor: string;
  side: 'before' | 'after' | 'at';
};

export type NavigationMode = 'navigate' | 'initial' | 'refresh' | number;
type Location = Pick<DirectoryView, 'filter' | 'anchor'> & { path: string; scrollTop?: number };

export type DirectoryTab = {
  id: number;
  paths: Location[];
  index: number;
  view: DirectoryView;
  selection: FileEntry[];
};
export type DirectoryTabs = { active: number; items: DirectoryTab[] };
export type SwitchTab = {
  target: DirectoryTab;
  selection: FileEntry[];
  closeCurrent: boolean;
};

export function newDirectoryTab(id: number, view: DirectoryView): DirectoryTab {
  return { id, paths: [], index: -1, view, selection: [] };
}

function visit(tab: DirectoryTab, location: Location, mode: NavigationMode): DirectoryTab {
  const index = typeof mode === 'number' ? mode : tab.index;
  if (tab.paths[index]?.path === location.path) {
    const paths = tab.paths.slice();
    paths[index] = { ...paths[index], ...location };
    return { ...tab, paths, index };
  }
  const paths = [...tab.paths.slice(0, tab.index + 1), location].slice(-80);
  return { ...tab, paths, index: paths.length - 1 };
}

// Only commit a tab switch after its directory is readable. Inactive tabs hold
// navigation state and revisions, never a live directory listing or poller.
export function commitDirectory(
  tabs: DirectoryTabs,
  path: string,
  view: DirectoryView,
  mode: NavigationMode,
  scrollTop: number,
  change?: SwitchTab,
): DirectoryTabs {
  const active = tabs.items.find((tab) => tab.id === tabs.active)!;
  const paths = active.paths.slice();
  if (mode !== 'refresh' && paths[active.index]) {
    paths[active.index] = { ...paths[active.index], scrollTop };
  }
  const current = change?.target ?? { ...active, paths };
  const location = { path, filter: view.filter, anchor: view.anchor };
  const next = { ...visit(current, location, mode), view, selection: [] };
  const items = tabs.items.flatMap((tab) => {
    if (tab.id === next.id) return [next];
    if (!change || tab.id !== tabs.active) return [tab];
    return change.closeCurrent ? [] : [{ ...tab, paths, selection: change.selection }];
  });
  if (!items.some((tab) => tab.id === next.id)) items.push(next);
  return { active: next.id, items };
}

export type PathChange = { source: string; target?: string };

export function relocatedPath(path: string, changes: PathChange[]) {
  const change = changes.find(
    ({ source }) =>
      path === source || path.startsWith(source + '/') || path.startsWith(source + '\\'),
  );
  if (!change) return path;
  return change.target && change.target + path.slice(change.source.length);
}

export function relocateTabs(tabs: DirectoryTabs, changes: PathChange[]): DirectoryTabs {
  const items = tabs.items.flatMap((tab) => {
    let index = -1;
    const paths = tab.paths.flatMap((location, i) => {
      const path = relocatedPath(location.path, changes);
      if (!path) return [];
      if (i <= tab.index) index++;
      return [{ ...location, path }];
    });
    const current = tab.paths[tab.index];
    if (tab.id !== tabs.active && current && !relocatedPath(current.path, changes)) return [];
    const selection = tab.selection.filter(
      (entry) => relocatedPath(entry.path, changes) === entry.path,
    );
    return [{ ...tab, index, paths, selection }];
  });
  return { ...tabs, items };
}
