import { useEffect, useState } from 'react';
import { ArrowsClockwise, Trash } from '@phosphor-icons/react';
import { CopyButton } from '@/components/common/copy-button';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/hooks/use-i18n';
import { usePanelCacheState } from '@/hooks/use-panel-cache-state';
import { api, errorMessage } from '@/lib/api';

interface Props {
  installId: number;
  errorPath?: string;
  isAdmin: boolean;
  busy: boolean;
  onClearErrorLog: () => Promise<boolean | undefined>;
}

export function WorkbenchLogsTab({ installId, errorPath, isAdmin, busy, onClearErrorLog }: Props) {
  const { t } = useI18n();
  const [mode, setMode] = useState('runtime');
  const [log, setLog] = useState<{ text: string; source: string }>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [live, setLive] = usePanelCacheState('refresh', 'apps.logs', false);
  const [revision, refresh] = useState(0);
  const runtime = mode === 'runtime' || !errorPath;
  useEffect(() => {
    if (!isAdmin) return;
    let active = true;
    let timer: number | undefined;
    async function load(initial = false) {
      if (initial || !document.hidden) {
        setLoading(true);
        try {
          const result = await api.get<{ text: string; source: string }>(
            `/apps/installed/${installId}/logs?file=${!runtime}`,
            true,
          );
          if (active) {
            setLog(result);
            setError('');
          }
        } catch (err) {
          if (active) setError(errorMessage(err));
        } finally {
          if (active) setLoading(false);
        }
      }
      if (active && live) timer = window.setTimeout(load, 5000);
    }
    void load(true);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [installId, runtime, revision, live, isAdmin]);

  const text = log?.text ?? '';
  if (!isAdmin) return <p>{t('auth.adminRequired')}</p>;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {errorPath && (
          <Tabs
            value={mode}
            onValueChange={(v) => {
              setLog(undefined);
              setError('');
              setMode(v);
            }}
          >
            <TabsList>
              <TabsTrigger value="runtime">{t('apps.workbench.runtimeLog')}</TabsTrigger>
              <TabsTrigger value="error">{t('apps.workbench.fileLog')}</TabsTrigger>
            </TabsList>
          </Tabs>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-2">
            <Switch checked={live} onCheckedChange={setLive} />
            {t('containers.live')}
          </label>
          <Button
            type="button"
            variant="outline"
            size="default"
            disabled={loading}
            onClick={() => refresh((v) => v + 1)}
          >
            {loading ? <Spinner /> : <ArrowsClockwise />}
            {t('apps.refreshLogs')}
          </Button>
          {!runtime && (
            <Button
              type="button"
              variant="outline"
              size="default"
              disabled={busy || loading || !text || !!error}
              onClick={async () => {
                if (await onClearErrorLog()) refresh((v) => v + 1);
              }}
            >
              <Trash />
              {t('apps.clearLogs')}
            </Button>
          )}
          <CopyButton text={text} variant="outline" size="default" showLabel />
        </div>
      </div>
      <div className="break-all text-muted-foreground">{runtime ? log?.source : errorPath}</div>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <pre className="h-[clamp(14rem,48dvh,640px)] overflow-auto rounded-lg border bg-muted p-4 font-mono text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
        {text || (loading ? t('common.loading') : t('tasks.noOutput'))}
      </pre>
    </div>
  );
}
