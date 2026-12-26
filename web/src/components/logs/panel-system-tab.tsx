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

interface SystemFileEntry {
  name: string;
  size: number;
  modified: number;
}

interface SystemLogResp {
  file: string;
  files: SystemFileEntry[];
  lines: string[];
  size: number;
}

export function PanelSystemLogsTab() {
  const { t } = useI18n();
  const confirm = useConfirm();

  const [file, setFile] = useState('');
  const [search, setSearch] = useState('');
  const [follow, setFollow] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [data, setData] = useState<SystemLogResp>({
    file: '',
    files: [],
    lines: [],
    size: 0,
  });

  const fetcher = useCallback(
    async (read: LogFetcher, signal: AbortSignal) => {
      const qs = new URLSearchParams({ tail: '600' });
      if (file) qs.set('file', file);
      if (search.trim()) qs.set('search', search.trim());
      const res = await read<SystemLogResp>(`/logs/system?${qs.toString()}`);
      if (signal.aborted) return;
      setData(res);
      if (file && !res.files.some((f) => f.name === file)) setFile('');
    },
    [file, search],
  );

  const { loading, loadError, refresh } = useLogLoader(fetcher, {
    pollMs: follow ? 3000 : 0,
    paused: clearing,
  });

  const ready = !!data.file && (!file || file === data.file) && !loadError;

  async function handleClear() {
    if (!data.file) return;
    const ok = await confirm({
      title: t('logs.clearConfirmTitle', { name: data.file }),
      description: t('logs.clearConfirmDesc'),
      confirmText: t('logs.clear'),
      destructive: true,
    });
    if (!ok) return;
    setClearing(true);
    try {
      await api.delete(`/logs/system?file=${encodeURIComponent(data.file)}`);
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
            aria-label={t('logs.logFile')}
            value={file || data.file}
            wrapperClassName="w-[290px]"
            onChange={(e) => setFile(e.target.value)}
          >
            {data.files.length === 0 ? (
              <NativeSelectOption value={data.file}>
                {data.file || 'armilore.log'}
              </NativeSelectOption>
            ) : (
              data.files.map((f) => (
                <NativeSelectOption key={f.name} value={f.name}>
                  {f.name} · {formatBytes(f.size)}
                </NativeSelectOption>
              ))
            )}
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
        mode="system"
        filename={file || data.file || 'armilore.log'}
        size={ready ? data.size : 0}
        follow={follow}
        search={search}
        loading={loading}
        emptyText={t('logs.noLogLines')}
        clearing={clearing}
        onClear={ready && data.size > 0 ? () => void handleClear() : undefined}
      />
    </div>
  );
}
