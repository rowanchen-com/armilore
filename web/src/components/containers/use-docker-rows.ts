import { usePanelCacheState } from '@/hooks/use-panel-cache-state';
import { useComposeGroups } from './use-compose-groups';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useI18n } from '@/hooks/use-i18n';
import { usePageSize } from '@/hooks/use-table-page';
import {
  type DockerRow,
  type DockerResource,
  matchesResource,
  resourceStatus,
} from '@/lib/docker/resources';
import { type MessageKey } from '@/lib/i18n';
import { containerPorts, matchesPort } from '@/lib/docker/ports';
import { resourceName, sortResources, type ResourceSort } from './docker-resource-cells';

const empty: DockerRow[] = [];

export function useDockerRows(
  tab: DockerResource | undefined,
  items: DockerRow[] | undefined,
  hidden: Set<MessageKey>,
  initialQuery = '',
  node = 0,
) {
  const groups = useComposeGroups(tab === 'compose', node);
  const group = tab === 'compose' ? groups.current : '';
  const assignments = groups.review?.groups.assignments;
  const { t } = useI18n();
  const [query, setQuery] = usePanelCacheState(
    'search',
    initialQuery || !tab ? undefined : 'containers.' + tab,
    initialQuery,
  );
  const [filter, setFilter] = useState('');
  const [checked, setChecked] = useState<string[]>([]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = usePageSize(tab && `containers.${tab}`);
  const [sorts, setSorts] = useState<Partial<Record<DockerResource, ResourceSort>>>({});
  const sort = tab && sorts[tab];
  const order = tab === 'containers' && sort && hidden.has(sort.key) ? undefined : sort;
  const rows = items ?? empty;
  const search = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (!tab) return empty;
    const matches = rows.filter((row) => {
      if (!matchesResource(row, filter)) return false;
      if (
        group &&
        assignments &&
        row.Name &&
        (Object.hasOwn(assignments, row.Name) ? assignments[row.Name] : '*') !== group
      )
        return false;
      if (!search) return true;
      if (tab === 'containers' && initialQuery && query === initialQuery)
        return resourceName(row, tab).replace(/^\//, '') === initialQuery;
      // Search displayed values, not timestamps and internal flags. Matching IDs
      // by prefix avoids random matches inside long digests for port numbers.
      if (row.ID?.startsWith(search) || row.ID?.replace(/^sha256:/, '').startsWith(search))
        return true;
      const fields = [
        resourceName(row, tab),
        row.Image,
        row.Repository,
        row.Tag,
        row.Networks,
        row.ComposeProject,
        row.ComposeService,
        row.ConfigFiles,
        row.Driver,
        row.Scope,
        ...(row.IPAM ?? []).flatMap(({ Subnet, Gateway, IPRange }) => [Subnet, Gateway, IPRange]),
        row.Mountpoint,
        ...(row.References ?? []),
        row.State,
        resourceStatus(row, t),
      ];
      if (fields.some((field) => field?.toLowerCase().includes(search))) return true;
      return row.Ports && containerPorts(row.Ports).some((port) => matchesPort(port, search));
    });
    return sortResources(matches, tab, order);
  }, [rows, filter, search, tab, order, t, initialQuery, query, group, assignments]);
  const current = Math.min(page, Math.max(1, Math.ceil(filtered.length / pageSize)));
  const visible = filtered.slice((current - 1) * pageSize, current * pageSize);
  const selectedIds = new Set(checked);
  const selected = checked.length
    ? filtered.filter((row) => row.ID && !row.Protected && selectedIds.has(row.ID))
    : [];
  function clear() {
    setChecked([]);
  }
  function changeFilter(state: string, text = query) {
    setFilter(state);
    setQuery(text);
    setPage(1);
    clear();
  }
  function changeSort(next?: ResourceSort) {
    if (!tab) return;
    setSorts((prev) => ({ ...prev, [tab]: next }));
    setPage(1);
  }
  function checkItems(ids: string[], value: boolean) {
    const next = new Set(selected.flatMap((row) => (row.ID ? [row.ID] : [])));
    for (const id of ids) {
      if (value) next.add(id);
      else next.delete(id);
    }
    if (next.size > 100) {
      toast.error(t('containers.batchLimit'));
      return;
    }
    setChecked([...next]);
  }
  function selectFailed(ids: string[]) {
    if (!tab) return;
    setFilter('');
    setQuery('');
    setChecked(ids);
    const index = sortResources(rows, tab, order).findIndex(
      (row) => row.ID && ids.includes(row.ID),
    );
    setPage(Math.max(1, 1 + Math.floor(index / pageSize)));
  }
  function retainFailures(ids: string[]) {
    // Users review pending and unverified items separately in the task report.
    const retryable = new Set(ids);
    setChecked((previous) => previous.filter((id) => retryable.has(id)));
  }
  return {
    groups,
    rows,
    query,
    search,
    filter,
    filtered,
    visible,
    order,
    selected,
    selectedIds,
    changeFilter,
    changeSort,
    checkItems,
    selectFailed,
    clear,
    retainFailures,
    pagination: {
      page: current,
      pageSize,
      total: filtered.length,
      onPageChange: setPage,
      onPageSizeChange: setPageSize,
    },
  };
}
