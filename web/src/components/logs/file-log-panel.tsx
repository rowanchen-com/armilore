import { usePanelCacheState } from '@/hooks/use-panel-cache-state';
import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';

import { DownloadButton } from '@/components/common/download-button';
import { RefreshButton } from '@/components/common/refresh-button';
import { SearchField } from '@/components/common/search-field';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { useLogFollow } from '@/hooks/use-refresh-preferences';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { api, errorMessage } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import { logRoute, readFileLog, type LogKind, type LogQuery, type LogView } from './file-log';
import { LogTerminalViewer } from './log-terminal-viewer';
import { AccessLogSummary } from './access-log-summary';

interface Props {
  kind: LogKind;
  value: string;
  onChange?: (value: string) => void;
  children?: ReactNode;
  siteViewer?: boolean;
}

type Result = LogView & { query: LogQuery };

export function FileLogPanel({ kind, value, onChange, children, siteViewer = false }: Props) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const initialSite = useRef('');
  const [search, setSearch] = usePanelCacheState(
    'search',
    siteViewer ? undefined : 'logs.' + kind,
    '',
  );
  const [limit, setLimit] = useState(500);
  const { polling, follow, setFollow, onFollowChange } = useLogFollow(
    `${siteViewer ? 'websites' : 'logs'}.${kind}`,
    siteViewer,
  );
  const [clearing, setClearing] = useState(false);
  const [data, setData] = useState<Result>();
  const filter = search.trim();
  const system = kind === 'system';
  const fixed = !onChange;
  const query = useMemo(() => ({ kind, value, filter, limit }), [kind, value, filter, limit]);
  const snapshot = useRef<Pick<Result, 'query' | 'value' | 'revision'> | null>(null);

  const fetcher = useCallback(
    async (read: PollFetcher, signal: AbortSignal, background: boolean) => {
      // Keep following the same site even if another entry becomes first in the list.
      const target = query.value || (query.kind === 'system' ? '' : initialSite.current);
      const previous =
        background && snapshot.current?.query === query ? snapshot.current : undefined;
      const page = await readFileLog(
        read,
        { ...query, value: target },
        fixed || !!previous?.revision,
        previous,
      );
      if (signal.aborted || !page) return;
      if (!target && query.kind !== 'system') initialSite.current = page.value;
      snapshot.current = { query, value: page.value, revision: page.revision };
      setData((prev) => ({
        ...page,
        choices: page.choices ?? prev?.choices,
        query,
      }));
    },
    [query, fixed],
  );
  const { loading, loadError, refresh } = usePolling(fetcher, {
    pollMs: polling ? 3000 : 0,
    paused: clearing,
  });
  const current = data?.query === query ? data : undefined;
  const choices = data?.choices ?? [];
  const selected = value || data?.value || '';
  const missing =
    !!current &&
    !!selected &&
    !fixed &&
    (!system || !!value) &&
    !choices.some((choice) => choice.value === selected);
  const ready = !loadError && !missing && current?.path ? current : undefined;
  const name =
    ready?.path.split('/').pop() || (system ? selected || 'armilore.log' : kind + '.log');
  const canManage = !!ready && ready.size > 0 && !clearing;

  async function clear(page: Result) {
    const ok = await confirm({
      title: t('logs.clearConfirmTitle', { name: page.path }),
      description: t('logs.clearConfirmDesc'),
      confirmText: t('logs.clear'),
      destructive: true,
    });
    if (!ok) return;
    setClearing(true);
    try {
      await api.delete(logRoute(page.query.kind, page.value));
      snapshot.current = null;
      toast.success(t('logs.cleared'));
      setData((prev) =>
        prev?.query.kind === page.query.kind && prev.value === page.value
          ? { ...prev, lines: [], size: 0, truncated: false }
          : prev,
      );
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
      <div className="flex flex-wrap items-center gap-2.5">
        {children}
        {onChange && (
          <NativeSelect
            size="sm"
            aria-label={t(system ? 'logs.logFile' : 'logs.selectSite')}
            value={selected}
            wrapperClassName="w-64 max-w-full max-sm:w-full"
            onChange={(e) => {
              onFollowChange(true);
              onChange(e.target.value);
            }}
          >
            {!choices.some((choice) => choice.value === selected) && (
              <NativeSelectOption value={selected} disabled>
                {system ? selected || t('logs.logFile') : t('logs.selectSite')}
              </NativeSelectOption>
            )}
            {choices.map((choice) => (
              <NativeSelectOption key={choice.value} value={choice.value}>
                {choice.label}
                {choice.global ? ' · ' + t('web.globalLogs') : ''} ·{' '}
                {formatBytes(ready?.value === choice.value ? ready.size : choice.size)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
        <NativeSelect
          size="sm"
          aria-label={t('logs.lineLimit')}
          value={String(limit)}
          wrapperClassName="w-auto"
          onChange={(e) => {
            onFollowChange(true);
            setLimit(Number(e.target.value));
          }}
        >
          {[100, 200, 500, 1000, 2000].map((n) => (
            <NativeSelectOption key={n} value={String(n)}>
              {n} {t('logs.linesUnit')}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm select-none">
          <Switch checked={follow} onCheckedChange={setFollow} />
          {t('logs.follow')}
        </label>
        <SearchField
          size="sm"
          label={t(system ? 'logs.filterLines' : 'web.logFilter')}
          value={search}
          onChange={setSearch}
          className="ms-auto min-w-40 max-w-xs flex-1 basis-44 sm:w-auto"
        />
        <RefreshButton loading={loading} onClick={refresh} />
        <DownloadButton
          size="sm"
          variant="outline"
          source={{ log: logRoute(kind, selected, true), name }}
          label={t('fs.downloadFull')}
          disabled={!canManage}
        />
      </div>

      <LogTerminalViewer
        key={kind + ':' + selected}
        lines={ready?.lines ?? []}
        mode={system ? 'system' : 'nginx'}
        pagePosition="bottom"
        filename={name}
        size={ready?.size ?? 0}
        follow={follow}
        onFollowChange={onFollowChange}
        search={filter}
        loading={loading || (!loadError && !current)}
        emptyText={
          missing
            ? t(system ? 'logs.fileMissing' : 'logs.websiteLogUnavailable')
            : !system && !selected
              ? t('logs.selectSite')
              : t(system ? 'logs.noLogLines' : 'logs.noWebsiteLogLines')
        }
        clearing={clearing}
        onClear={
          ready && (!fixed || siteViewer) && ready.size > 0 ? () => void clear(ready) : undefined
        }
        showExcerptDownload={!!ready?.truncated || !!filter}
      />
      {ready?.truncated && <p className="text-xs text-muted-foreground">{t('logs.tailNotice')}</p>}
      {kind === 'access' && ready && <AccessLogSummary lines={ready.lines} />}
    </div>
  );
}
