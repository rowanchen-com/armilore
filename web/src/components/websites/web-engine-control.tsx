import { lazy, Suspense, useCallback, useMemo, useState } from 'react';
import { ArrowsClockwise, Pause, Play, Recycle, SlidersHorizontal } from '@phosphor-icons/react';
import { Link } from 'react-router';

import { DialogPresence } from '@/components/ui/dialog';
import { AsyncButton } from '@/components/common/async-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { getCachedResponse } from '@/lib/query-cache';
import { api } from '@/lib/api';
import type { EngineView } from './web-engine-workbench';
import { toast } from 'sonner';

const loadWorkbench = () => import('./web-engine-workbench');
const preloadWorkbench = () => void loadWorkbench().catch(() => undefined);
const EngineWorkbench = lazy(loadWorkbench);

type Engine = {
  package: string;
  install_id: number;
  name: string;
  version: string;
  unit?: string;
  status: 'incomplete' | 'unknown' | 'running' | 'stopped';
  fastcgi_ready: boolean;
};

type ServiceAction = 'start' | 'stop' | 'restart' | 'reload';

function statusVariant(status: Engine['status']) {
  if (status === 'running') return 'success' as const;
  if (status === 'stopped') return 'warning' as const;
  if (status === 'unknown' || status === 'incomplete') return 'destructive' as const;
  return 'secondary' as const;
}

export function WebEngineControl() {
  const [config, setConfig] = useState<EngineView>();
  const [preparing, setPreparing] = useState(false);
  const [working, setWorking] = useState(false);
  const { t } = useI18n();
  const [engines, setEngines] = useState<Engine[]>(
    () => getCachedResponse<{ providers: Engine[] }>('/websites/engines')?.providers ?? [],
  );
  const [selectedId, setSelectedId] = useState<number>();

  const readEngines = useCallback(async (read: PollFetcher) => {
    const result = await read<{ sites_dir: string; providers: Engine[] }>('/websites/engines');
    setEngines(result.providers);
    setSelectedId((previous) =>
      result.providers.some((engine) => engine.install_id === previous)
        ? previous
        : (result.providers.find((engine) => engine.status === 'running')?.install_id ??
          result.providers[0]?.install_id),
    );
  }, []);
  const { loading, loadError, refresh, refreshSilent } = usePolling(readEngines, {
    trackProgress: false,
    pollMs: 0,
    delayMs: 0,
  });

  const engine = useMemo(
    () => engines.find((item) => item.install_id === selectedId) ?? engines[0],
    [engines, selectedId],
  );

  async function control(action: ServiceAction) {
    if (!engine?.unit) throw new Error(t('web.engineUnavailable'));
    setWorking(true);
    try {
      await api.post(`/toolbox/system-services/${encodeURIComponent(engine.unit)}/${action}`, {});
      const outcome = {
        start: 'status.started',
        stop: 'common.stopped',
        restart: 'common.restarted',
        reload: 'common.reloaded',
      } as const;
      toast.success(engine.name + ' · ' + t(outcome[action]));
      await refreshSilent();
    } finally {
      setWorking(false);
    }
  }

  const actions: { action: ServiceAction; label: string; icon: typeof Play }[] =
    engine?.status === 'running'
      ? [
          { action: 'stop', label: t('sysx.serviceStop'), icon: Pause },
          { action: 'restart', label: t('sysx.serviceRestart'), icon: Recycle },
          { action: 'reload', label: t('sysx.serviceReload'), icon: ArrowsClockwise },
        ]
      : [{ action: 'start', label: t('sysx.serviceStart'), icon: Play }];

  return (
    <div className="flex flex-wrap items-center gap-3 border-b border-border-strong bg-muted/35 px-card py-3">
      <div className="flex min-w-0 items-center gap-2">
        <SlidersHorizontal className="size-4 shrink-0 text-primary" />
        <span className="font-medium">{t('web.engineControl')}</span>
      </div>
      {loading && !engine ? (
        <Spinner className="size-4 text-muted-foreground" />
      ) : engine ? (
        <>
          {engines.length > 1 ? (
            <NativeSelect
              wrapperClassName="w-auto max-w-full"
              className="min-w-40"
              aria-label={t('web.engine')}
              disabled={working || !!config}
              value={engine.install_id}
              onChange={(event) => setSelectedId(Number(event.target.value))}
            >
              {engines.map((item) => (
                <NativeSelectOption key={item.install_id} value={item.install_id}>
                  {item.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          ) : (
            <span className="min-w-0 truncate font-medium" title={engine.name}>
              {engine.name}
            </span>
          )}
          <span className="text-sm text-muted-foreground">{engine.version || '—'}</span>
          <Badge variant={statusVariant(engine.status)} dot>
            {engine.status === 'running'
              ? t('web.engineStatusRunning')
              : engine.status === 'stopped'
                ? t('web.engineStatusStopped')
                : t('web.engineStatusUnavailable')}
          </Badge>
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            {actions.map(({ action, label, icon: Icon }) => (
              <AsyncButton
                key={action}
                size="sm"
                variant="outline"
                disabled={working || !engine.unit || loading}
                title={label}
                confirm={
                  action === 'stop'
                    ? {
                        title: label + ' · ' + engine.name,
                        description: t('web.engineStopHint'),
                        destructive: true,
                      }
                    : undefined
                }
                onClick={() => control(action)}
              >
                <Icon className="size-3.5" />
                {label}
              </AsyncButton>
            ))}
            <Button
              size="icon-sm"
              variant="outline"
              title={t('common.refresh')}
              aria-label={t('common.refresh')}
              disabled={loading}
              onClick={refresh}
            >
              <ArrowsClockwise className="size-3.5" />
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={working || !!config}
              onPointerEnter={preloadWorkbench}
              onFocus={preloadWorkbench}
              onClick={() =>
                setConfig({ action: 'workbench', id: engine.install_id, pkg: engine.package })
              }
              className="relative"
            >
              <span className={preparing ? 'opacity-0' : undefined}>{t('web.engineConfigure')}</span>
              {preparing && <Spinner className="absolute size-4" />}
            </Button>
          </div>
        </>
      ) : (
        <>
          <span className="text-sm text-muted-foreground">{loadError || t('web.noEngine')}</span>
          <Button variant="link" size="sm" asChild>
            <Link to="/apps">{t('nav.apps')}</Link>
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            onClick={refresh}
            aria-label={t('common.refresh')}
          >
            <ArrowsClockwise />
          </Button>
        </>
      )}
      <DialogPresence>
        {config && (
          <Suspense fallback={null}>
            <EngineWorkbench
              view={config}
              onView={setConfig}
              onLoadingChange={setPreparing}
              onClose={() => {
                setPreparing(false);
                setConfig(undefined);
                void refreshSilent();
              }}
              onUpdated={refreshSilent}
            />
          </Suspense>
        )}
      </DialogPresence>
    </div>
  );
}
