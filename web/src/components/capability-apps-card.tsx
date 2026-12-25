import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { waitForTask, type AppPackage } from '@/lib/app-catalog';

interface CapabilityAppsCardProps {
  title: string;
  /** App Store package groups to list, e.g. `['runtime', 'language']`. */
  groups: readonly string[];
}

function installNeedsConfig(app: AppPackage): boolean {
  const install = (app.actions ?? []).find((act) => act.id === 'install');
  return (install?.fields?.length ?? 0) > 0;
}

/** App Store packages of the given groups: installed ones say so, the others have an install button. */
export function CapabilityAppsCard({ title, groups }: CapabilityAppsCardProps) {
  const { locale, t } = useI18n();
  const { isAdmin } = useAuth();
  const navigate = useNavigate();
  const aliveRef = useRef(true);
  const [packages, setPackages] = useState<AppPackage[]>([]);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const apps = packages.filter((a) => groups.includes(a.group));

  const load = useCallback(
    () =>
      api
        .get<AppPackage[]>('/apps')
        .then((list) => setPackages(list || []))
        .catch((err: unknown) => {
          toast.error(errorMessage(err));
        }),
    [],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  async function installApp(app: AppPackage) {
    if (!isAdmin || installingId || app.installed) return;
    if (installNeedsConfig(app)) {
      // The install action needs parameters; the App Store owns the action form.
      navigate('/apps');
      return;
    }
    // The button asked for confirmation before calling this.
    setInstallingId(app.id);
    try {
      const queued = await api.post<{ id: number; status: string }>('/tasks/run', {
        package: app.id,
        action: 'install',
      });
      if (!aliveRef.current) return;
      toast(t('apps.actionQueued'));
      const outcome = await waitForTask(queued.id, () => !aliveRef.current);
      if (!aliveRef.current || outcome === 'cancelled') return;
      if (outcome === 'success') {
        toast.success(t('apps.actionSuccess'));
      } else {
        toast.error(t('apps.actionFailed'));
      }
      if (!aliveRef.current) return;
      await load();
    } catch (err) {
      if (aliveRef.current) toast.error(errorMessage(err));
    } finally {
      if (aliveRef.current) setInstallingId(null);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        {!isAdmin && (
          <Alert variant="warning" className="mb-3 text-xs text-subtle-foreground">
            <AlertDescription>{t('apps.adminOnly')}</AlertDescription>
          </Alert>
        )}
        {apps.length === 0 ? (
          <div className="py-8 text-center text-sm text-muted-foreground">{t('common.empty')}</div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {apps.map((a) => {
              const installing = installingId === a.id;
              return (
                <div
                  key={a.id}
                  className="flex items-center justify-between gap-3 rounded-md border bg-muted p-4"
                >
                  <div className="min-w-0">
                    <div className="font-semibold text-foreground">{a.name}</div>
                    <div className="truncate text-xs text-muted-foreground">
                      {a.description?.[locale] || a.description?.['zh-CN'] || a.id}
                    </div>
                    {isAdmin && !a.installed && installNeedsConfig(a) && (
                      <div className="mt-1 text-2xs text-muted-foreground">
                        {t('runtime.configureInStore')}
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Badge variant="secondary">v{a.version}</Badge>
                    {a.installed ? (
                      <Badge variant="success">{t('apps.installed')}</Badge>
                    ) : (
                      <AsyncButton
                        size="sm"
                        variant="outline"
                        disabled={!isAdmin || installingId !== null}
                        title={!isAdmin ? t('apps.adminOnly') : undefined}
                        confirm={
                          installNeedsConfig(a)
                            ? undefined
                            : {
                                title: t('apps.installTitle', { app: a.name }),
                                description: t('apps.installDesc', {
                                  app: a.name,
                                  version: a.version,
                                }),
                                confirmText: t('apps.install'),
                              }
                        }
                        onClick={() => installApp(a)}
                      >
                        {installing ? t('apps.actionRunning') : t('apps.install')}
                      </AsyncButton>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
