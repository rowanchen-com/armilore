import { useCallback, useState } from 'react';
import { MagnifyingGlass } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { LogTerminalViewer } from '@/components/logs/log-terminal-viewer';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import { RefreshIconButton } from './log-controls';
import { useLogLoader, type LogFetcher } from './log-utils';

export type WebsiteLogKind = 'access' | 'error';

interface WebsiteTarget {
  id: number;
  domain: string;
  access_size: number;
  error_size: number;
}

interface WebsiteLogResp {
  sites: WebsiteTarget[];
  site_id: number;
  kind: WebsiteLogKind;
  lines: string[];
  size: number;
  path: string;
}

export function WebsiteLogsTab({ kind }: { kind: WebsiteLogKind }) {
  const { t } = useI18n();
  const confirm = useConfirm();

  const [siteId, setSiteId] = useState('');
  const [search, setSearch] = useState('');
  const [follow, setFollow] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [data, setData] = useState<WebsiteLogResp>({
    sites: [],
    site_id: 0,
    kind: 'access',
    lines: [],
    size: 0,
    path: '',
  });

  const fetcher = useCallback(
    async (read: LogFetcher, signal: AbortSignal) => {
      const qs = new URLSearchParams({ kind, tail: '600' });
      if (siteId !== '') qs.set('site_id', siteId);
      if (search.trim()) qs.set('search', search.trim());
      const res = await read<WebsiteLogResp>(`/logs/websites?${qs.toString()}`);
      if (signal.aborted) return;
      setData(res);
      if (siteId !== '' && siteId !== String(res.site_id)) setSiteId('');
    },
    [kind, siteId, search],
  );

  const { loading, loadError, refresh } = useLogLoader(fetcher, {
    pollMs: follow ? 3000 : 0,
    paused: clearing,
  });

  const ready =
    !!data.path &&
    data.kind === kind &&
    (siteId === '' || siteId === String(data.site_id)) &&
    !loadError;

  async function handleClear() {
    const ok = await confirm({
      title: t('logs.clearConfirmTitle', { name: data.path }),
      description: t('logs.clearConfirmDesc'),
      confirmText: t('logs.clear'),
      destructive: true,
    });
    if (!ok) return;
    setClearing(true);
    try {
      await api.delete(`/logs/websites?site_id=${data.site_id}&kind=${data.kind}`);
      toast.success(t('logs.cleared'));
      refresh();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setClearing(false);
    }
  }

  return (
    <div className="space-y-3">
      {loadError && (
        <Alert variant="warning">
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <NativeSelect
            size="sm"
            aria-label={t('logs.selectSite')}
            value={siteId !== '' ? siteId : String(data.site_id)}
            wrapperClassName="w-[240px]"
            onChange={(e) => setSiteId(e.target.value)}
          >
            {data.sites.map((site) => {
              const bytes = kind === 'access' ? site.access_size : site.error_size;
              return (
                <NativeSelectOption key={site.id} value={String(site.id)}>
                  {site.domain} ({formatBytes(bytes)})
                </NativeSelectOption>
              );
            })}
          </NativeSelect>

          <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs font-medium text-foreground select-none">
            <span>{t('logs.follow')}</span>
            <Switch checked={follow} onCheckedChange={setFollow} />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-[220px]">
            <MagnifyingGlass className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('logs.filterLines')}
              className="h-8 pl-8 text-[13px]"
            />
          </div>
          <RefreshIconButton loading={loading} onClick={refresh} />
        </div>
      </div>

      <LogTerminalViewer
        lines={ready ? data.lines : []}
        mode="nginx"
        filename={ready ? data.path.split('/').pop() || `${kind}.log` : `${kind}.log`}
        size={ready ? data.size : 0}
        follow={follow}
        search={search}
        loading={loading}
        emptyText={t('logs.noWebsiteLogLines')}
        clearing={clearing}
        onClear={ready && data.size > 0 ? () => void handleClear() : undefined}
      />
    </div>
  );
}
