import { useCallback, useEffect, useState } from 'react';
import { ArrowsClockwise, Cpu, PlugsConnected } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';

interface DistroProfile {
  os: string;
  id: string;
  family: string;
  pretty_name: string;
  version: string;
  supported: boolean;
  support_tier: string;
  support_reason: string;
  package_manager: string;
  init_system: string;
  preferred_firewall: string;
  nginx_conf_path: string;
  nginx_sites_dir: string;
  php_fpm_unit_pattern: string;
  mysql_unit: string;
  mariadb_unit: string;
  postgresql_unit: string;
  redis_unit: string;
  selinux: string;
  apparmor: string;
}

interface Adopted {
  id: number;
  package: string;
  name: string;
  version: string;
  unit: string;
  binary: string;
  config: string;
}
export function DistroTab() {
  const { t } = useI18n();
  const [distro, setDistro] = useState<DistroProfile | null>(null);
  const [adopted, setAdopted] = useState<Adopted[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get<{
        distro: DistroProfile;
        adopted: Adopted[];
      }>('/system/registered-services');
      setAdopted(res.adopted ?? []);
      setDistro(res.distro);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  function detach(row: Adopted) {
    return (
      <AsyncButton
        variant="outline"
        size="sm"
        confirm={{
          title: t('siteLink.detach') + ' · ' + row.name,
          description: t('siteLink.detachHint'),
          destructive: true,
        }}
        onClick={async () => {
          await api.post(`/apps/adopt/${row.id}/detach`, { name: row.name });
          toast.success(t('siteLink.detached'));
          await load();
        }}
      >
        {t('siteLink.detach')}
      </AsyncButton>
    );
  }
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
              <Badge
                variant={
                  distro.support_tier === 'recommended'
                    ? 'success'
                    : distro.support_tier === 'compatible'
                      ? 'default'
                      : distro.support_tier === 'development'
                        ? 'secondary'
                        : 'destructive'
                }
                dot
              >
                {distro.support_tier === 'recommended'
                  ? t('sysx.tierRecommended')
                  : distro.support_tier === 'compatible'
                    ? t('sysx.tierCompatible')
                    : distro.support_tier === 'development'
                      ? t('sysx.tierDevelopment')
                      : t('sysx.tierUnsupported')}
              </Badge>
            )}
          </div>
          <Button variant="outline" size="sm" disabled={loading} onClick={() => void load()}>
            <ArrowsClockwise className={loading ? 'size-3.5 animate-spin' : 'size-3.5'} />
            {t('common.refresh')}
          </Button>
        </CardHeader>
        <CardContent className="space-y-3">
          {distro?.support_reason && (
            <div className="rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-muted-foreground">
              {distro.support_reason}
            </div>
          )}
          {distro && (
            <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3 lg:grid-cols-4">
              {[
                [t('common.name'), distro.pretty_name || distro.os],
                [t('sysx.family'), distro.family],
                [t('sysx.pkgManager'), distro.package_manager],
                [t('sysx.initSystem'), distro.init_system],
                [t('sysx.firewall'), distro.preferred_firewall],
                [t('sysx.selinux'), distro.selinux],
                [t('sysx.apparmor'), distro.apparmor],
                ['Nginx', distro.nginx_sites_dir || distro.nginx_conf_path || '—'],
              ].map(([label, val]) => (
                <div key={label} className="rounded-md border bg-muted/25 p-2.5">
                  <div className="text-2xs text-muted-foreground">{label}</div>
                  <div className="mt-0.5 truncate font-mono font-medium" title={val}>
                    {val || '—'}
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className="rounded-md border bg-muted/15 px-3 py-2 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">{t('sysx.matrixLabel')}</span>
            {t('sysx.matrixSpec')}
          </div>
        </CardContent>
      </Card>

      {adopted.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm">
              <PlugsConnected className="size-4" /> {t('sysx.adoptTitle')}
            </CardTitle>
          </CardHeader>
          <CardContent className="divide-y">
            {adopted.map((row) => (
              <div key={row.id} className="flex items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="truncate font-medium">{row.name}</p>
                  <p className="truncate font-mono text-xs text-muted-foreground">
                    {row.unit} · {row.version}
                  </p>
                </div>
                {detach(row)}
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
