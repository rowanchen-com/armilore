import { useCallback, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useTaskJobs } from '@/components/tasks/use-task-jobs';
import { useI18n } from '@/hooks/use-i18n';
import { usePanelCacheState } from '@/hooks/use-panel-cache-state';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { useTablePage } from '@/hooks/use-table-page';
import { pickLocalized } from '@/lib/apps/fields';
import type { InstalledAppInstance, LocalizedText } from '@/lib/apps/types';
import type { MessageKey } from '@/lib/i18n';
import { getCachedResponse } from '@/lib/query-cache';

type Column = { key: string; label: LocalizedText };
const columnLabels: Partial<Record<string, MessageKey>> = {
  database: 'sql.database',
  user: 'runtime.username',
  encoding: 'sql.encoding',
  owner: 'sql.owner',
  collation: 'sql.collation',
  size: 'backups.size',
  access: 'sql.access',
  expiry: 'sql.expiry',
  host: 'runtime.address',
};
export type Inventory = {
  mysql_accounts: boolean;
  sql_import: boolean;
  sql_copy: boolean;
  diagnostics: 'postgres' | 'mysql';
  columns: Column[];
  account_columns: Column[];
  databases: string[][];
  backup_names: string[];
  accounts: string[][];
  linked_accounts: string[];
  linked_databases: string[];
  warning: string | null;
};
type Action =
  | 'create'
  | 'drop'
  | 'drop-user'
  | 'user'
  | 'grant'
  | 'revoke'
  | 'password'
  | 'dump'
  | 'tables';
export type Selection = { action: Action; name: string; host?: string };

export type LocalInventory = ReturnType<typeof useLocalInventory>;

export function useLocalInventory(instance: InstalledAppInstance, refresh: number) {
  const { t, locale } = useI18n();
  const [params, setParams] = useSearchParams();
  const focus =
    params.get('instance') === String(instance.install_id) ? params.get('database') : null;
  const [selectedTab, selectTab] = useState('objects');
  const tab = focus ? 'objects' : selectedTab;
  function setTab(value: string) {
    selectTab(value);
    if (focus) {
      const next = new URLSearchParams(params);
      next.delete('database');
      setParams(next, { replace: true });
    }
  }
  const [query, setQuery] = usePanelCacheState(
    'search',
    focus ? undefined : 'databases.' + instance.install_id + '.' + tab,
    '',
  );
  const [lastBackup, setLastBackup] = useState<number>();
  const [working, setWorking] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const inventoryPath = '/databases/' + instance.install_id + '/inventory';
  const inventoryKey = inventoryPath + ':' + instance.package + ':' + instance.installed_at;
  const [loaded, setLoaded] = useState<Inventory | undefined>(() =>
    getCachedResponse<Inventory>(inventoryKey),
  );
  const [operation, setOperation] = useState<Selection>();
  const transfers = useTaskJobs();
  const [transfer, setTransfer] = useState<{
    kind: 'import' | 'copy';
    database: string;
    engine: 'postgres' | 'mysql';
  }>();
  const [transferring, setTransferring] = useState(false);
  const running = transfers.active.length > 0;
  const loadInventory = useCallback(
    async (read: PollFetcher) => {
      const data = await read<Inventory>(inventoryPath, inventoryKey);
      setLoaded(data);
      const current = new Set(data.backup_names);
      setSelected((names) => names.filter((name) => current.has(name)));
    },
    [inventoryPath, inventoryKey, setSelected],
  );
  const { loadError: failure } = usePolling(loadInventory, {
    pollMs: 0,
    delayMs: 0,
    refreshKey: refresh + transfers.version,
  });
  const snapshot = failure ? undefined : loaded;
  const accounts = tab === 'accounts';
  const backups = tab === 'archives';
  const diagnostics = tab === 'diagnostics';
  const filename = backups ? query.trim() : '';
  const matches = (values: string[]) =>
    focus
      ? values[0] === focus
      : values.join(' ').toLowerCase().includes(query.trim().toLowerCase());
  const rows = (accounts ? snapshot?.accounts : snapshot?.databases)?.filter(matches) ?? [];
  const hostIndex = snapshot?.account_columns.findIndex((c) => c.key === 'host') ?? -1;
  const accountHost = (row: string[]) =>
    accounts && snapshot?.mysql_accounts ? row[hostIndex] : undefined;
  const page = useTablePage(rows, JSON.stringify([tab, focus, query]), `databases.${tab}`);
  const choices = new Set(snapshot?.backup_names);
  const picked = selected.filter((name) => choices.has(name) && (!focus || name === focus));
  const pickedNames = new Set(picked);
  const batch = tab === 'objects' && snapshot?.sql_import && choices.size > 0;
  const columns =
    (accounts ? snapshot?.account_columns : snapshot?.columns)?.map(({ key, label }) => {
      const standard = Object.hasOwn(columnLabels, key) ? columnLabels[key] : undefined;
      return label[locale] || (standard ? t(standard) : pickLocalized(label, locale, key));
    }) ?? [];
  function actionLabel(action: Action) {
    return action === 'drop-user' ? t('acct.drop') : t(`sql.${action}`);
  }

  return {
    instance,
    tab,
    setTab,
    focus,
    query,
    setQuery,
    accounts,
    backups,
    diagnostics,
    filename,
    snapshot,
    failure,
    working,
    setWorking,
    lastBackup,
    setLastBackup,
    transfers,
    running,
    table: { rows, columns, page, batch, choices, picked, pickedNames, setSelected, accountHost },
    actions: {
      actionLabel,
      operation,
      setOperation,
      transfer,
      setTransfer,
      transferring,
      setTransferring,
      disabled: !snapshot || !!failure,
    },
  };
}
