import { useCallback, useEffect, useState } from 'react';
import {
  Code as Code2,
  Plus,
  ArrowsClockwise as RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Trash as Trash2,
} from '@phosphor-icons/react';
import { Link, useSearchParams } from 'react-router';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { StatusBadge } from '@/components/status-badge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { AcmeTab } from '@/components/websites/acme-tab';
import { CertificatesTab } from '@/components/websites/certificates-tab';
import { SiteFormDialog } from '@/components/websites/site-form-dialog';
import { SiteLogsDialog } from '@/components/websites/site-logs-dialog';
import { SiteWorkbenchDialog } from '@/components/websites/site-workbench-dialog';
import type {
  ApplyResponse,
  CertItem,
  SiteBusy,
  ToggleResponse,
  Website,
  WebsitesTab,
} from '@/components/websites/types';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';

export function WebsitesPage() {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const [params, setParams] = useSearchParams();
  const port = Number(params.get('proxyPort'));
  const fromContainer = Number.isInteger(port) && port > 0 && port <= 65535;

  const [tab, setTab] = useState<WebsitesTab>('sites');
  const [sites, setSites] = useState<Website[]>([]);
  const [certs, setCerts] = useState<CertItem[]>([]);
  const [certsLoadedAt, setCertsLoadedAt] = useState(0);
  const [filter, setFilter] = useState('');

  const [siteModalOpen, setSiteModalOpen] = useState(fromContainer && isAdmin);
  const [editing, setEditing] = useState<Website>();
  const [initialProxyPort, setInitialProxyPort] = useState<number | undefined>(
    fromContainer ? port : undefined,
  );
  const [certModalOpen, setCertModalOpen] = useState(false);

  const [logSite, setLogSite] = useState<Website>();
  const [workbenchSite, setWorkbenchSite] = useState<Website>();
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [siteBusy, setSiteBusy] = useState<SiteBusy | null>(null);

  const load = useCallback(
    () =>
      Promise.all([api.get<Website[]>('/websites'), api.get<CertItem[]>('/certificates')])
        .then(([s, c]) => {
          setSites(s || []);
          setCerts(c || []);
          setCertsLoadedAt(Date.now());
        })
        .catch((err: unknown) => {
          toast.error(errorMessage(err));
        }),
    [],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (fromContainer) {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete('proxyPort');
          return next;
        },
        { replace: true },
      );
    }
  }, [fromContainer, setParams]);

  const filtered = sites.filter((site) =>
    [
      site.primary_domain,
      site.name,
      site.remark,
      site.spec?.database?.name || '',
      site.spec?.database?.profile || '',
      ...(site.spec?.aliases || []),
    ]
      .join(' ')
      .toLowerCase()
      .includes(filter.trim().toLowerCase()),
  );

  function openSite(site?: Website) {
    setEditing(site);
    setInitialProxyPort(undefined);
    setSiteModalOpen(true);
  }

  async function handleApplySite(id: number) {
    if (!isAdmin || siteBusy) return;
    setSiteBusy({ id, action: 'apply' });
    try {
      const res = await api.post<ApplyResponse>(`/websites/${id}/apply`, {});
      if (res.applied) {
        toast.success(res.simulated ? t('web.savedConfig') : t('web.applySuccess'));
      } else {
        toast.error(t('web.applyFailed') + (res.apply_error || t('web.applyError')));
      }
    } catch (err) {
      toast.error(t('web.applyFailed') + errorMessage(err));
    } finally {
      await load();
      setSiteBusy(null);
    }
  }

  async function handleToggleSite(id: number) {
    if (!isAdmin || siteBusy) return;
    setSiteBusy({ id, action: 'toggle' });
    try {
      const res = await api.post<ToggleResponse>(`/websites/${id}/toggle`, {});
      if (res.apply_error) {
        toast.error(t('web.toggleApplyFailed') + res.apply_error);
      } else if (res.applied) {
        toast.success(res.simulated ? t('web.savedConfig') : t('web.applySuccess'));
      } else {
        toast.error(t('web.toggleApplyFailed') + t('web.applyError'));
      }
    } catch (err) {
      toast.error(t('web.toggleFailed') + errorMessage(err));
    } finally {
      await load();
      setSiteBusy(null);
    }
  }

  async function handleDeleteSite(site: Website) {
    if (!isAdmin || siteBusy) return;
    setSiteBusy({ id: site.id, action: 'delete' });
    try {
      await api.delete(`/websites/${site.id}`);
    } catch (err) {
      toast.error(t('web.deleteFailed') + errorMessage(err));
    } finally {
      await load();
      setSiteBusy(null);
    }
  }

  async function handlePreview(id: number) {
    try {
      const res = await api.get<{ config: string }>(`/websites/${id}/preview`);
      setPreviewText(res.config);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <div className="space-y-grid">
      {!isAdmin && (
        <Alert variant="warning" className="text-xs">
          <AlertDescription>{t('web.readOnly')}</AlertDescription>
        </Alert>
      )}
      <Card>
        <CardHeader>
          <Tabs value={tab} onValueChange={(value) => setTab(value as WebsitesTab)}>
            <TabsList>
              <TabsTrigger value="sites">
                {t('web.sites')} ({sites.length})
              </TabsTrigger>
              <TabsTrigger value="certs">
                {t('web.certs')} ({certs.length})
              </TabsTrigger>
              {isAdmin && <TabsTrigger value="acme">{t('acme.tab')}</TabsTrigger>}
            </TabsList>
          </Tabs>
          {isAdmin &&
            (tab === 'sites' ? (
              <Button disabled={siteBusy !== null} onClick={() => openSite()}>
                <Plus weight="bold" />
                {t('web.addSite')}
              </Button>
            ) : tab === 'certs' ? (
              <Button onClick={() => setCertModalOpen(true)}>
                <ShieldCheck />
                {t('web.addCert')}
              </Button>
            ) : null)}
        </CardHeader>

        {tab === 'sites' ? (
          <CardContent className="p-0">
            <div className="flex flex-wrap items-center gap-3 border-b px-3.5 py-2">
              <Input
                className="max-w-xs"
                type="search"
                placeholder={t('web.filter')}
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
              {isAdmin && (
                <span className="text-2xs text-muted-foreground">
                  {t(sites[0]?.simulated ? 'web.simulated' : 'web.applyHint')}
                </span>
              )}
            </div>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('web.domain')}</TableHead>
                  <TableHead>{t('web.engine')}</TableHead>
                  <TableHead>{t('web.type')}</TableHead>
                  <TableHead>{t('web.configStatus')}</TableHead>
                  <TableHead>{t('common.status')}</TableHead>
                  <TableHead className="text-right">{t('common.actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                      {t('common.empty')}
                    </TableCell>
                  </TableRow>
                ) : (
                  filtered.map((s) => {
                    const busyHere = siteBusy !== null && siteBusy.id === s.id;
                    const applyingThis = busyHere && siteBusy.action === 'apply';
                    const togglingThis = busyHere && siteBusy.action === 'toggle';
                    return (
                      <TableRow key={s.id}>
                        <TableCell className="font-mono font-medium tabular-nums">
                          <div className="flex items-center gap-1.5">
                            <span>{s.primary_domain}</span>
                            {s.custom_config && (
                              <Badge variant="outline">{t('siteLink.manual')}</Badge>
                            )}
                            {s.spec?.certificate_id && (
                              <ShieldCheck
                                className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
                                aria-label="HTTPS"
                              />
                            )}
                          </div>
                          {isAdmin && s.site_type !== 'proxy' && (
                            <Link
                              className="mt-1 block max-w-64 truncate text-2xs font-normal text-primary hover:underline"
                              title={s.document_root}
                              to={'/files?path=' + encodeURIComponent(s.document_root)}
                            >
                              {s.document_root}
                            </Link>
                          )}
                          {!!s.spec?.aliases?.length && (
                            <div
                              className="max-w-64 truncate text-xs text-muted-foreground"
                              title={s.spec.aliases.join(', ')}
                            >
                              {s.spec.aliases.join(', ')}
                            </div>
                          )}
                          {s.remark && (
                            <div
                              className="max-w-64 truncate font-sans text-xs text-muted-foreground"
                              title={s.remark}
                            >
                              {s.remark}
                            </div>
                          )}
                        </TableCell>
                        <TableCell>
                          <Badge variant="secondary">
                            {s.spec?.deployment === 'system'
                              ? t('web.systemNginx')
                              : t('web.standaloneNginx')}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <Badge variant="secondary">
                            {s.site_type === 'php'
                              ? 'PHP ' + (s.spec?.php?.split(':')[1] || '')
                              : s.site_type === 'static'
                                ? t('web.typeStatic')
                                : t('web.typeProxy')}
                          </Badge>
                          {isAdmin && s.site_type === 'php' && s.php_install_id && (
                            <Link
                              className="mt-1 block text-xs text-primary hover:underline"
                              to={'/apps?tab=installed&focus=php&instance=' + s.php_install_id}
                            >
                              {t('containers.openApp')} ·{' '}
                              {s.spec?.php?.startsWith('system:') ? t('web.system') : 'Armilore'}
                            </Link>
                          )}
                          {isAdmin && s.php_socket_ready === false && (
                            <Badge variant="warning">{t('siteLink.phpUnavailable')}</Badge>
                          )}
                          {isAdmin && s.spec?.database && (
                            <Link
                              className="mt-1 block text-xs text-primary hover:underline"
                              title={t('siteLink.backup')}
                              to={'/backups?' + new URLSearchParams({ site: String(s.id) })}
                            >
                              {s.spec.database.profile} / {s.spec.database.name}
                            </Link>
                          )}
                        </TableCell>
                        <TableCell>
                          <div className="flex max-w-[260px] flex-col items-start gap-1">
                            {s.simulated && s.apply_status === 'applied' ? (
                              <Badge variant="secondary">{t('web.savedConfig')}</Badge>
                            ) : (
                              <StatusBadge
                                status={s.apply_status}
                                title={
                                  s.apply_status === 'error'
                                    ? s.apply_error || undefined
                                    : s.config_path || undefined
                                }
                              />
                            )}
                            {s.apply_status === 'error' && s.apply_error && (
                              <span
                                className="max-h-16 max-w-[260px] overflow-hidden text-2xs leading-snug break-all whitespace-pre-wrap text-destructive"
                                title={s.apply_error}
                              >
                                {s.apply_error}
                              </span>
                            )}
                            {s.apply_status === 'applied' && s.applied_at > 0 && (
                              <span className="text-2xs leading-snug text-muted-foreground">
                                {t('web.appliedAt')} {formatTimestamp(s.applied_at)}
                              </span>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            <Switch
                              checked={s.enabled}
                              disabled={!isAdmin || siteBusy !== null}
                              aria-busy={togglingThis || undefined}
                              title={!isAdmin ? t('auth.adminRequired') : undefined}
                              onCheckedChange={() => void handleToggleSite(s.id)}
                            />
                            {togglingThis && <Spinner className="size-3.5 text-muted-foreground" />}
                          </div>
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                            {isAdmin && (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={siteBusy !== null}
                                onClick={() => setWorkbenchSite(s)}
                              >
                                <SlidersHorizontal className="size-3.5" />
                                {t('wb.btn')}
                              </Button>
                            )}
                            {isAdmin && (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={siteBusy !== null}
                                onClick={() => openSite(s)}
                              >
                                {t('common.edit')}
                              </Button>
                            )}
                            {isAdmin && (
                              <Button variant="outline" size="sm" onClick={() => setLogSite(s)}>
                                {t('web.logs')}
                              </Button>
                            )}
                            {(isAdmin || !s.custom_config) && (
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => void handlePreview(s.id)}
                              >
                                <Code2 className="size-3.5" />
                                {t('web.preview')}
                              </Button>
                            )}
                            {isAdmin && (
                              <AsyncButton
                                variant="secondary"
                                size="sm"
                                disabled={siteBusy !== null}
                                onClick={() => handleApplySite(s.id)}
                              >
                                <RefreshCw weight="regular" className="size-3.5" />
                                {applyingThis ? t('web.applying') : t('web.apply')}
                              </AsyncButton>
                            )}
                            {isAdmin && (
                              <AsyncButton
                                variant="ghost"
                                size="icon-sm"
                                disabled={siteBusy !== null}
                                aria-label={t('common.delete')}
                                title={t('common.delete')}
                                confirm={{
                                  title: t('web.deleteTitle', { domain: s.primary_domain }),
                                  description: t('web.deleteDesc'),
                                  confirmText: t('common.delete'),
                                  destructive: true,
                                  typeToConfirm: s.primary_domain,
                                }}
                                onClick={() => handleDeleteSite(s)}
                              >
                                <Trash2 className="text-destructive" />
                              </AsyncButton>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </CardContent>
        ) : tab === 'certs' ? (
          <CertificatesTab
            certs={certs}
            certsLoadedAt={certsLoadedAt}
            isAdmin={isAdmin}
            certModalOpen={certModalOpen}
            onCertModalChange={setCertModalOpen}
            onReload={load}
          />
        ) : (
          <AcmeTab isAdmin={isAdmin} onCertificatesChanged={load} />
        )}
      </Card>

      {isAdmin && (
        <SiteFormDialog
          open={siteModalOpen}
          editing={editing}
          initialProxyPort={initialProxyPort}
          certs={certs}
          onClose={() => setSiteModalOpen(false)}
          onSaved={load}
        />
      )}

      {logSite && isAdmin && (
        <SiteLogsDialog site={logSite} onClose={() => setLogSite(undefined)} />
      )}

      {workbenchSite && isAdmin && (
        <SiteWorkbenchDialog
          site={workbenchSite}
          onClose={() => setWorkbenchSite(undefined)}
          onSaved={load}
        />
      )}

      <Dialog open={previewText !== null} onOpenChange={(o) => !o && setPreviewText(null)}>
        <DialogContent className="max-w-[640px]">
          <DialogHeader>
            <DialogTitle>{t('web.preview')}</DialogTitle>
          </DialogHeader>
          <pre className="max-h-[380px] overflow-auto rounded-md border bg-muted p-4 font-mono text-xs tabular-nums">
            {previewText}
          </pre>
        </DialogContent>
      </Dialog>
    </div>
  );
}
