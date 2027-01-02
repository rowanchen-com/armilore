import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { ArrowsClockwise } from '@phosphor-icons/react';
import { LogTerminalViewer } from '@/components/logs/log-terminal-viewer';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/hooks/use-i18n';
import { usePanelCacheState } from '@/hooks/use-panel-cache-state';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';

interface Props {
  installId: number;
  fastcgi: boolean;
  errorPath?: string;
  isAdmin: boolean;
  busy: boolean;
  onClearErrorLog: () => Promise<boolean | undefined>;
}

export function WorkbenchLogsTab({
  installId,
  fastcgi,
  errorPath,
  isAdmin,
  busy,
  onClearErrorLog,
}: Props) {
  const { t } = useI18n();
  const [mode, setMode] = useState('runtime');
  const runtime = mode === 'runtime' || !errorPath;
  if (!isAdmin) return <p>{t('auth.adminRequired')}</p>;
  return (
    <LogReader
      key={mode}
      path={`/apps/installed/${installId}/logs?file=${!runtime}`}
      file={runtime ? undefined : errorPath}
      busy={busy}
      onClear={runtime ? undefined : onClearErrorLog}
    >
      {errorPath && (
        <Tabs value={mode} onValueChange={setMode}>
          <TabsList className="h-auto max-w-full flex-wrap">
            <TabsTrigger value="runtime">
              {t(fastcgi ? 'apps.fpm.containerLog' : 'apps.workbench.runtimeLog')}
            </TabsTrigger>
            <TabsTrigger value="error">
              {t(fastcgi ? 'apps.fpm.errorLog' : 'apps.workbench.fileLog')}
            </TabsTrigger>
          </TabsList>
        </Tabs>
      )}
    </LogReader>
  );
}

export function LogReader({
  path,
  file,
  busy,
  onClear,
  children,
}: {
  path: string;
  file?: string;
  busy: boolean;
  onClear?: () => Promise<boolean | undefined>;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const [log, setLog] = useState<{ text: string; source: string }>();
  const [live, setLive] = usePanelCacheState('refresh', 'apps.logs', false);
  const [revision, resetViewer] = useState(0);
  const { loading, loadError, refresh } = usePolling(
    useCallback(
      async (read: PollFetcher) => {
        setLog(await read<{ text: string; source: string }>(path, null));
      },
      [path],
    ),
    { pollMs: 5000, paused: !live || busy, timeoutMs: 20000 },
  );
  const text = log?.text ?? '';
  const lines = useMemo(() => (text ? text.split('\n') : []), [text]);
  const size = useMemo(() => new TextEncoder().encode(text).length, [text]);
  async function clear() {
    if (busy || loading || loadError || !text || !(await onClear?.())) return;
    setLog(undefined);
    resetViewer((v) => v + 1);
    refresh();
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {children}
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-2">
            <Switch checked={live} onCheckedChange={setLive} />
            {t('containers.live')}
          </label>
          <Button type="button" variant="outline" disabled={loading} onClick={refresh}>
            {loading ? <Spinner /> : <ArrowsClockwise />}
            {t('apps.refreshLogs')}
          </Button>
        </div>
      </div>
      <div className="break-all font-mono text-xs text-muted-foreground">{file || log?.source}</div>
      {loadError && (
        <p role="alert" className="text-destructive">
          {loadError}
        </p>
      )}
      <LogTerminalViewer
        key={revision}
        lines={lines}
        size={size}
        copyContent={text}
        filename={file?.split('/').at(-1) || 'container.log'}
        mode="plain"
        follow={live}
        loading={loading}
        emptyText={loading ? t('common.loading') : t('tasks.noOutput')}
        heightClass="h-[clamp(14rem,48dvh,640px)]"
        onClear={onClear && text && !loadError ? () => void clear() : undefined}
        clearing={busy}
      />
    </div>
  );
}
