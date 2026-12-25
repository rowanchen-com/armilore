import { useCallback, useEffect, useId, useState } from 'react';
import { Code2, Plus, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { StatusBadge } from '@/components/status-badge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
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
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';

type ApplyStatus = 'draft' | 'applied' | 'error';

interface Website {
  id: number;
  name: string;
  primary_domain: string;
  provider: string;
  site_type: string;
  enabled: boolean;
  remark: string;
  apply_status: ApplyStatus;
  config_path: string;
  apply_error: string;
  applied_at: number;
}

interface ApplyResponse {
  id: number;
  applied: boolean;
  apply_status: ApplyStatus;
  apply_error: string;
  config_path: string;
  applied_at: number;
}

interface ToggleResponse extends ApplyResponse {
  enabled: boolean;
}

type SiteAction = 'apply' | 'toggle' | 'delete';

interface SiteBusy {
  id: number;
  action: SiteAction;
}

type WebsitesTab = 'sites' | 'certs';
type CertSource = 'self_signed' | 'manual';

/** A certificate counts as expiring once it has fewer than 30 days left. */
const CERT_EXPIRING_MS = 30 * 24 * 60 * 60 * 1000;

/** Status value for the certificate badge; `notAfter` is a Unix timestamp in seconds. */
function certValidity(notAfter: number, now: number): 'valid' | 'expiring' | 'expired' {
  const expiresAt = notAfter * 1000;
  if (expiresAt <= now) return 'expired';
  return expiresAt - now < CERT_EXPIRING_MS ? 'expiring' : 'valid';
}

interface CertItem {
  id: number;
  name: string;
  source: string;
  domains: string[];
  issuer: string;
  not_after: number;
  bound_panel: boolean;
}

export function WebsitesPage() {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const fieldId = useId();
  const [tab, setTab] = useState<WebsitesTab>('sites');
  const [sites, setSites] = useState<Website[]>([]);
  const [certs, setCerts] = useState<CertItem[]>([]);
  // When the certificate list was loaded: the reference time for the validity badges.
  const [certsLoadedAt, setCertsLoadedAt] = useState(0);

  // Create site dialog
  const [siteModal, setSiteModal] = useState(false);
  const [domain, setDomain] = useState('');
  const [provider, setProvider] = useState('nginx');
  const [siteType, setSiteType] = useState('static');
  const [proxyPass, setProxyPass] = useState('http://127.0.0.1:3000');

  // Preview dialog
  const [previewText, setPreviewText] = useState<string | null>(null);

  // Row mutation state: allow one site action at a time so Nginx reloads cannot race.
  const [siteBusy, setSiteBusy] = useState<SiteBusy | null>(null);
  const [creatingSite, setCreatingSite] = useState(false);

  // Create cert dialog: 20-year self-signed or manual PEM (no ACME, per product decision)
  const [certModal, setCertModal] = useState(false);
  const [certName, setCertName] = useState('');
  const [certSource, setCertSource] = useState<CertSource>('self_signed');
  const [certDomains, setCertDomains] = useState('');
  const [certPem, setCertPem] = useState('');
  const [keyPem, setKeyPem] = useState('');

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

  async function handleCreateSite() {
    if (!isAdmin || creatingSite) return;
    if (!domain.trim()) return;
    setCreatingSite(true);
    try {
      const res = await api.post<ApplyResponse>('/websites', {
        name: domain.trim(),
        primary_domain: domain.trim(),
        provider,
        site_type: siteType,
        enabled: true,
        spec: siteType === 'proxy' ? { proxy_pass: proxyPass } : {},
      });
      if (res.applied) {
        toast.success(t('web.applySuccess'));
      } else {
        toast.error(t('web.savedApplyFailed') + (res.apply_error || ''));
      }
      setSiteModal(false);
      setDomain('');
      await load();
    } catch (err) {
      toast.error(t('web.createFailed') + errorMessage(err));
    } finally {
      setCreatingSite(false);
    }
  }

  async function handleApplySite(id: number) {
    if (!isAdmin || siteBusy) return;
    setSiteBusy({ id, action: 'apply' });
    try {
      const res = await api.post<ApplyResponse>(`/websites/${id}/apply`, {});
      if (res.applied) {
        toast.success(t('web.applySuccess'));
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
        toast.success(t('web.applySuccess'));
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

  async function handleDeleteCert(cert: CertItem) {
    if (!isAdmin) return;
    try {
      await api.delete(`/certificates/${cert.id}`);
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function handleCreateCert() {
    if (!isAdmin) return;
    if (!certName.trim()) return;
    try {
      await api.post('/certificates', {
        name: certName.trim(),
        source: certSource,
        domains: certDomains
          .split(/[,\s]+/)
          .map((s) => s.trim())
          .filter(Boolean),
        cert_pem: certPem,
        key_pem: keyPem,
      });
      toast.success(t('common.create'));
      setCertModal(false);
      setCertName('');
      setCertDomains('');
      setCertPem('');
      setKeyPem('');
      await load();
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
            </TabsList>
          </Tabs>
          {isAdmin &&
            (tab === 'sites' ? (
              <Button onClick={() => setSiteModal(true)}>
                <Plus />
                {t('web.addSite')}
              </Button>
            ) : (
              <Button onClick={() => setCertModal(true)}>
                <ShieldCheck />
                {t('web.addCert')}
              </Button>
            ))}
        </CardHeader>

        {tab === 'sites' ? (
          <CardContent className="p-0">
            {isAdmin && (
              <div className="border-b px-3.5 py-2 text-2xs text-muted-foreground">
                {t('web.applyHint')}
              </div>
            )}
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
                {sites.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                      {t('common.empty')}
                    </TableCell>
                  </TableRow>
                ) : (
                  sites.map((s) => {
                    const busyHere = siteBusy !== null && siteBusy.id === s.id;
                    const applyingThis = busyHere && siteBusy.action === 'apply';
                    const togglingThis = busyHere && siteBusy.action === 'toggle';
                    return (
                      <TableRow key={s.id}>
                        <TableCell className="font-mono font-medium tabular-nums">
                          {s.primary_domain}
                        </TableCell>
                        <TableCell>
                          <Badge variant="secondary">{s.provider}</Badge>
                        </TableCell>
                        <TableCell>
                          <Badge variant="secondary">{s.site_type}</Badge>
                        </TableCell>
                        <TableCell>
                          <div className="flex max-w-[260px] flex-col items-start gap-1">
                            <StatusBadge
                              status={s.apply_status}
                              title={
                                s.apply_status === 'error'
                                  ? s.apply_error || undefined
                                  : s.config_path || undefined
                              }
                            />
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
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => void handlePreview(s.id)}
                            >
                              <Code2 className="size-3.5" />
                              {t('web.preview')}
                            </Button>
                            {isAdmin && (
                              <AsyncButton
                                variant="secondary"
                                size="sm"
                                disabled={siteBusy !== null}
                                onClick={() => handleApplySite(s.id)}
                              >
                                <RefreshCw className="size-3.5" />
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
        ) : (
          <CardContent className="space-y-4">
            <div className="rounded-md border bg-muted px-3.5 py-2.5 text-xs text-subtle-foreground">
              {t('web.certNote')}
            </div>
            <div className="overflow-hidden rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('common.name')}</TableHead>
                    <TableHead>{t('web.certSource')}</TableHead>
                    <TableHead>{t('web.certSan')}</TableHead>
                    <TableHead>{t('web.certExpires')}</TableHead>
                    <TableHead className="text-right">{t('common.actions')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {certs.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={5} className="py-10 text-center text-muted-foreground">
                        {t('common.empty')}
                      </TableCell>
                    </TableRow>
                  ) : (
                    certs.map((c) => (
                      <TableRow key={c.id}>
                        <TableCell className="font-medium">{c.name}</TableCell>
                        <TableCell>
                          <Badge variant={c.source === 'self_signed' ? 'default' : 'secondary'}>
                            {c.issuer}
                          </Badge>
                        </TableCell>
                        <TableCell className="font-mono text-xs tabular-nums">
                          {(c.domains || []).join(', ') || '—'}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            <span className="font-mono tabular-nums">
                              {formatTimestamp(c.not_after)}
                            </span>
                            {c.not_after > 0 && certsLoadedAt > 0 && (
                              <StatusBadge status={certValidity(c.not_after, certsLoadedAt)} />
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="text-right">
                          {isAdmin && (
                            <AsyncButton
                              variant="ghost"
                              size="icon-sm"
                              disabled={c.bound_panel}
                              aria-label={t('common.delete')}
                              title={t('common.delete')}
                              confirm={{
                                title: t('web.certDeleteTitle', { name: c.name }),
                                description: t('web.certDeleteDesc'),
                                confirmText: t('common.delete'),
                                destructive: true,
                              }}
                              onClick={() => handleDeleteCert(c)}
                            >
                              <Trash2 className="text-destructive" />
                            </AsyncButton>
                          )}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        )}
      </Card>

      {/* Create Website Dialog */}
      {isAdmin && (
        <Dialog open={siteModal} onOpenChange={setSiteModal}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t('web.addSite')}</DialogTitle>
            </DialogHeader>
            <div className="space-y-3">
              <div>
                <Label
                  htmlFor={`${fieldId}-domain`}
                  className="mb-1 text-xs font-normal text-muted-foreground"
                >
                  {t('web.domain')}
                </Label>
                <Input
                  id={`${fieldId}-domain`}
                  value={domain}
                  onChange={(e) => setDomain(e.target.value)}
                  placeholder="example.com"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label
                    htmlFor={`${fieldId}-provider`}
                    className="mb-1 text-xs font-normal text-muted-foreground"
                  >
                    {t('web.engine')}
                  </Label>
                  {/* Pointer events stay on while disabled so the title tooltip still shows. */}
                  <NativeSelect
                    id={`${fieldId}-provider`}
                    value={provider}
                    onChange={(e) => setProvider(e.target.value)}
                    disabled
                    title={t('web.nginxOnly')}
                    className="disabled:pointer-events-auto"
                  >
                    <NativeSelectOption value="nginx">Nginx</NativeSelectOption>
                  </NativeSelect>
                  <p className="mt-1 text-2xs text-muted-foreground">{t('web.nginxOnly')}</p>
                </div>
                <div>
                  <Label
                    htmlFor={`${fieldId}-type`}
                    className="mb-1 text-xs font-normal text-muted-foreground"
                  >
                    {t('web.type')}
                  </Label>
                  <NativeSelect
                    id={`${fieldId}-type`}
                    value={siteType}
                    onChange={(e) => setSiteType(e.target.value)}
                  >
                    <NativeSelectOption value="static">{t('web.typeStatic')}</NativeSelectOption>
                    <NativeSelectOption value="proxy">{t('web.typeProxy')}</NativeSelectOption>
                  </NativeSelect>
                </div>
              </div>
              {siteType === 'proxy' && (
                <div>
                  <Label
                    htmlFor={`${fieldId}-upstream`}
                    className="mb-1 text-xs font-normal text-muted-foreground"
                  >
                    {t('web.upstream')}
                  </Label>
                  <Input
                    id={`${fieldId}-upstream`}
                    value={proxyPass}
                    onChange={(e) => setProxyPass(e.target.value)}
                  />
                </div>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setSiteModal(false)} disabled={creatingSite}>
                {t('common.cancel')}
              </Button>
              <AsyncButton onClick={handleCreateSite}>
                {creatingSite ? t('web.applying') : t('common.create')}
              </AsyncButton>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Preview Dialog */}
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

      {/* Create Certificate Dialog */}
      {isAdmin && (
        <Dialog open={certModal} onOpenChange={setCertModal}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t('web.addCert')}</DialogTitle>
            </DialogHeader>
            <div className="space-y-3">
              <Tabs
                value={certSource}
                onValueChange={(value) => setCertSource(value as CertSource)}
              >
                <TabsList className="w-full">
                  <TabsTrigger value="self_signed">{t('web.certSelfSigned')}</TabsTrigger>
                  <TabsTrigger value="manual">{t('web.certManual')}</TabsTrigger>
                </TabsList>
              </Tabs>
              <div>
                <Label
                  htmlFor={`${fieldId}-cert-name`}
                  className="mb-1 text-xs font-normal text-muted-foreground"
                >
                  {t('common.name')}
                </Label>
                <Input
                  id={`${fieldId}-cert-name`}
                  value={certName}
                  onChange={(e) => setCertName(e.target.value)}
                  placeholder="panel-self-signed"
                />
              </div>
              <div>
                <Label
                  htmlFor={`${fieldId}-cert-domains`}
                  className="mb-1 text-xs font-normal text-muted-foreground"
                >
                  {t('web.certDomains')}
                </Label>
                <Input
                  id={`${fieldId}-cert-domains`}
                  value={certDomains}
                  onChange={(e) => setCertDomains(e.target.value)}
                  placeholder="127.0.0.1, panel.local"
                />
              </div>
              {certSource === 'manual' && (
                <>
                  <div>
                    <Label
                      htmlFor={`${fieldId}-cert-pem`}
                      className="mb-1 text-xs font-normal text-muted-foreground"
                    >
                      {t('web.certPem')}
                    </Label>
                    <Textarea
                      id={`${fieldId}-cert-pem`}
                      value={certPem}
                      onChange={(e) => setCertPem(e.target.value)}
                      placeholder="-----BEGIN CERTIFICATE-----"
                      className="font-mono text-xs tabular-nums"
                    />
                  </div>
                  <div>
                    <Label
                      htmlFor={`${fieldId}-key-pem`}
                      className="mb-1 text-xs font-normal text-muted-foreground"
                    >
                      {t('web.keyPem')}
                    </Label>
                    <Textarea
                      id={`${fieldId}-key-pem`}
                      value={keyPem}
                      onChange={(e) => setKeyPem(e.target.value)}
                      placeholder="-----BEGIN PRIVATE KEY-----"
                      className="font-mono text-xs tabular-nums"
                    />
                  </div>
                </>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setCertModal(false)}>
                {t('common.cancel')}
              </Button>
              <AsyncButton onClick={handleCreateCert}>{t('common.create')}</AsyncButton>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
