import { useCallback, useEffect, useState } from 'react';
import { ArrowsClockwise, CheckCircle, Cpu, PlugsConnected } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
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

interface DiscoveredService {
  package: string;
  display_name: string;
  version: string;
  binary_path: string;
  config_path: string;
  systemd_unit: string;
  status: string;
  adopted: boolean;
  install_id?: number | null;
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
export function DistroAdoptTab() {
  const { t } = useI18n();
  const [distro, setDistro] = useState<DistroProfile | null>(null);
  const [adopted, setAdopted] = useState<Adopted[]>([]);
  const [services, setServices] = useState<DiscoveredService[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get<{
        distro: DistroProfile;
        services: DiscoveredService[];
        adopted: Adopted[];
      }>('/apps/adopt/scan');
      setAdopted(res.adopted ?? []);
      setDistro(res.distro);
      setServices(res.services || []);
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
  async function adopt(svc: DiscoveredService) {
    try {
      await api.post('/apps/adopt', {
        package: svc.package,
        systemd_unit: svc.systemd_unit,
        binary_path: svc.binary_path,
        config_path: svc.config_path,
        version: svc.version,
        name: svc.package === 'php' ? `php-system-${svc.version}` : `${svc.package}-system`,
      });
      toast.success(t('sysx.adoptDone', { name: svc.display_name }));
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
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
            {t('sysx.scanHost')}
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

      <Card>
        <CardHeader className="flex-col items-start gap-1">
          <CardTitle className="flex items-center gap-2 text-sm">
            <PlugsConnected className="size-4 text-primary" />
            {t('sysx.adoptTitle')}
          </CardTitle>
          <p className="text-xs text-muted-foreground">{t('sysx.adoptDesc')}</p>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('common.name')}</TableHead>
                <TableHead>{t('common.status')}</TableHead>
                <TableHead>Binary / Unit / Config</TableHead>
                <TableHead className="text-right">{t('common.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {services.length === 0 && adopted.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4} className="py-8 text-center text-muted-foreground">
                    {t('common.empty')}
                  </TableCell>
                </TableRow>
              ) : (
                services.map((svc) => (
                  <TableRow key={svc.package + ':' + svc.systemd_unit + ':' + svc.version}>
                    <TableCell>
                      <div className="font-medium">{svc.display_name}</div>
                      {svc.version && (
                        <div className="font-mono text-2xs text-muted-foreground">
                          {svc.version}
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      {svc.adopted ? (
                        <Badge variant="success" dot>
                          {t('sysx.adopted')}
                        </Badge>
                      ) : (
                        <Badge variant={svc.status === 'running' ? 'success' : 'secondary'} dot>
                          {svc.status === 'running'
                            ? t('common.running')
                            : svc.status === 'stopped'
                              ? t('common.stopped')
                              : t('sysx.detected')}
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground">
                      <div>{svc.binary_path || '—'}</div>
                      {(svc.systemd_unit || svc.config_path) && (
                        <div className="text-2xs">
                          {[svc.systemd_unit, svc.config_path].filter(Boolean).join(' · ')}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      {adopted.find((r) => r.id === svc.install_id) ? (
                        detach(adopted.find((r) => r.id === svc.install_id)!)
                      ) : svc.adopted ? (
                        <span className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
                          <CheckCircle className="size-3.5" />
                          {t('sysx.adopted')}
                        </span>
                      ) : (
                        <AsyncButton
                          size="sm"
                          variant="outline"
                          confirm={{
                            title: t('sysx.adoptBtn') + ' · ' + svc.display_name,
                            description: t('siteLink.adoptHint', { unit: svc.systemd_unit }),
                          }}
                          onClick={() => adopt(svc)}
                        >
                          {t('sysx.adoptBtn')}
                        </AsyncButton>
                      )}
                    </TableCell>
                  </TableRow>
                ))
              )}
              {adopted
                .filter((row) => !services.some((s) => s.install_id === row.id))
                .map((row) => (
                  <TableRow key={row.id}>
                    <TableCell>{row.name}</TableCell>
                    <TableCell>
                      <Badge variant="warning">{t('siteLink.notDetected')}</Badge>
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {[row.unit, row.binary, row.config].filter(Boolean).join(' · ')}
                    </TableCell>
                    <TableCell className="text-right">{detach(row)}</TableCell>
                  </TableRow>
                ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
