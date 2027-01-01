import { lazy, Suspense, useCallback, useMemo, useState } from 'react';
import { ArrowsClockwise, Pause, Play, Recycle } from '@phosphor-icons/react';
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
import type { Engines } from './use-site-environment';
import { toast } from 'sonner';

const loadWorkbench = () => import('./web-engine-workbench');
const preloadWorkbench = () => void loadWorkbench().catch(() => undefined);
const EngineWorkbench = lazy(loadWorkbench);

type Engine = Engines['providers'][number];

type ServiceAction = 'start' | 'stop' | 'restart' | 'reload';

function statusVariant(status: Engine['status']) {
  if (status === 'running') return 'success' as const;
  if (status === 'stopped') return 'warning' as const;
  return 'destructive' as const;
}

export function WebEngineControl() {
  const [config, setConfig] = useState<EngineView>();
  const [preparing, setPreparing] = useState(false);
  const [working, setWorking] = useState(false);
  const { t } = useI18n();
  const [engines, setEngines] = useState<Engine[]>(
    () => getCachedResponse<Engines>('/websites/engines')?.providers ?? [],
  );
  const [selectedId, setSelectedId] = useState<number>();

  const readEngines = useCallback(async (read: PollFetcher) => {
    const result = await read<Engines>('/websites/engines');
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
    if (!engine?.container_name) throw new Error(t('web.engineUnavailable'));
    setWorking(true);
    try {
      await api.post(`/websites/engines/${engine.install_id}/${action}`, {});
      const outcome = {
        start: 'status.started',
        stop: 'common.stopped',
        restart: 'common.restarted',
        reload: 'common.reloaded',
      } as const;
      toast.success(engine.container_name + ' · ' + t(outcome[action]));
    } finally {
      await refreshSilent();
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
      : engine?.status === 'stopped'
        ? [{ action: 'start', label: t('sysx.serviceStart'), icon: Play }]
        : [];

  return (
    <div className="flex flex-wrap items-center gap-3 border-b border-border-strong bg-muted/35 px-card py-3">
      <span className="font-medium">{t('web.engineControl')}</span>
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
                  {item.name} · {item.instance_name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          ) : (
            <span className="min-w-0 truncate font-medium" title={engine.name}>
              {engine.name}
            </span>
          )}
          <span className="text-sm text-muted-foreground">{engine.version || '—'}</span>
          <code
            className="max-w-60 truncate text-xs text-muted-foreground"
            title={t('apps.containerName') + ' · ' + engine.container_name}
          >
            {engine.container_name}
          </code>
          <Badge variant={loadError ? 'destructive' : statusVariant(engine.status)} dot>
            {loadError
              ? t('web.engineStatusUnavailable')
              : engine.status === 'running'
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
                disabled={working || !!loadError || !engine.container_name || loading}
                title={label}
                confirm={
                  action === 'stop'
                    ? {
                        title: label + ' · ' + engine.container_name,
                        description: t('web.engineStopHint'),
                        destructive: true,
                      }
                    : undefined
                }
                onClick={() => control(action)}
              >
                <Icon />
                {label}
              </AsyncButton>
            ))}
            <Button
              size="icon-sm"
              variant="outline"
              title={t('common.refresh')}
              aria-label={t('common.refresh')}
              disabled={loading || working}
              onClick={refresh}
            >
              <ArrowsClockwise />
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={working || loading || !!config}
              onPointerEnter={preloadWorkbench}
              onFocus={preloadWorkbench}
              onClick={() =>
                setConfig({ action: 'workbench', id: engine.install_id, pkg: engine.package })
              }
              className="relative"
            >
              <span className={preparing ? 'opacity-0' : undefined}>
                {t('web.engineConfigure')}
              </span>
              {preparing && <Spinner className="absolute size-4" />}
            </Button>
          </div>
        </>
      ) : (
        <>
          <span className="text-sm text-muted-foreground">{loadError || t('web.noEngine')}</span>
          <Button variant="link" size="sm" asChild>
            <Link to="/apps?group=web">{t('nav.apps')}</Link>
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
      {engine && loadError && (
        <p role="alert" className="w-full text-sm text-destructive wrap-anywhere">
          {loadError}
        </p>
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
