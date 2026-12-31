import { useCallback, useEffect, useState } from 'react';
import { ArrowsClockwise, Cpu } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { getCachedResponse, setCachedResponse } from '@/lib/query-cache';

import { seriesLabel, type DistroProfile } from '@/lib/distro';

export function DistroTab() {
  const { t } = useI18n();
  const [distro, setDistro] = useState<DistroProfile | null>(
    () => getCachedResponse<DistroProfile>('/system/distro') ?? null,
  );
  const [loading, setLoading] = useState(
    () => getCachedResponse<DistroProfile>('/system/distro') === undefined,
  );
  const [loadError, setLoadError] = useState('');

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const next = await api.get<DistroProfile>('/system/distro', silent);
      setCachedResponse('/system/distro', next);
      setDistro(next);
      setLoadError('');
    } catch (e) {
      const message = errorMessage(e);
      setLoadError(message);
      if (!silent) toast.error(message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const warm = getCachedResponse<DistroProfile>('/system/distro') !== undefined;
    queueMicrotask(() => {
      void load(warm);
    });
  }, [load]);

  return (
    <div className="space-y-grid">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle className="flex items-center gap-2 text-sm">
              <Cpu className="size-4 text-primary" />
              {t('sysx.distroTitle')}
            </CardTitle>
            {distro && (
              <Badge variant={distro.supported ? 'success' : 'destructive'} dot>
                {t(distro.supported ? 'sysx.hostSupported' : 'sysx.hostUnsupported')}
              </Badge>
            )}
          </div>
          <Button variant="outline" size="sm" disabled={loading} onClick={() => void load()}>
            <ArrowsClockwise className={loading ? 'size-3.5 animate-spin' : 'size-3.5'} />
            {t('common.refresh')}
          </Button>
        </CardHeader>
        <CardContent className="space-y-3">
          {loadError ? (
            <Alert variant="destructive">
              <AlertDescription className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 break-words">{loadError}</span>
                <Button size="sm" variant="outline" onClick={() => void load()}>
                  {t('common.refresh')}
                </Button>
              </AlertDescription>
            </Alert>
          ) : loading ? (
            <p className="py-8 text-center text-sm text-muted-foreground">{t('common.loading')}</p>
          ) : distro ? (
            <>
              <dl className="grid gap-x-5 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
                {[
                  [
                    t('common.name'),
                    distro.pretty_name || [distro.id, distro.version].join(' ').trim(),
                  ],
                  [t('dash.arch'), distro.arch],
                  [t('sysx.pkgManager'), distro.package_manager],
                  [t('sysx.initSystem'), distro.init_system],
                  [t('sysx.selinux'), distro.selinux],
                  [t('sysx.apparmor'), distro.apparmor],
                ].map(([label, val]) => (
                  <div key={label} className="min-w-0">
                    <dt className="text-xs text-muted-foreground">{label}</dt>
                    <dd className="mt-1 font-medium wrap-anywhere">{val || '—'}</dd>
                  </div>
                ))}
              </dl>
              <div className="border-t pt-3 text-sm">
                <h3 className="font-medium">{t('sysx.matrixLabel')}</h3>
                <p className="mt-1 text-xs text-muted-foreground">systemd · AMD64 / ARM64</p>
                <ul className="mt-3 grid gap-x-6 gap-y-2 sm:grid-cols-2 xl:grid-cols-3">
                  {distro.supported_systems.map((system) => (
                    <li
                      key={system.id}
                      className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1"
                    >
                      <span>{system.name}</span>
                      <span className="tabular-nums text-muted-foreground">
                        {seriesLabel(system)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
