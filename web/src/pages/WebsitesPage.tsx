import { useCallback, useEffect, useState } from 'react';
import { Code2, Loader2, Plus, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';
import { useTheme } from '@/contexts/ThemeContext';
import { useAuth } from '@/contexts/AuthContext';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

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

function applyStatusMeta(status: Website['apply_status']): {
  variant: 'success' | 'danger' | 'secondary';
  labelKey: string;
} {
  if (status === 'applied') return { variant: 'success', labelKey: 'web.applied' };
  if (status === 'error') return { variant: 'danger', labelKey: 'web.applyError' };
  return { variant: 'secondary', labelKey: 'web.draft' };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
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
  const { t } = useTheme();
  const { session } = useAuth();
  const isAdmin = session?.user.role === 'admin';
  const [tab, setTab] = useState<'sites' | 'certs'>('sites');
  const [sites, setSites] = useState<Website[]>([]);
  const [certs, setCerts] = useState<CertItem[]>([]);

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

  // Create cert dialog (self_signed 20y or manual PEM — NO ACME per user decision)
  const [certModal, setCertModal] = useState(false);
  const [certName, setCertName] = useState('');
  const [certSource, setCertSource] = useState<'self_signed' | 'manual'>('self_signed');
  const [certDomains, setCertDomains] = useState('');
  const [certPem, setCertPem] = useState('');
  const [keyPem, setKeyPem] = useState('');

  const load = useCallback(async () => {
    try {
      const [s, c] = await Promise.all([
        api.get<Website[]>('/websites'),
        api.get<CertItem[]>('/certificates'),
      ]);
      setSites(s || []);
      setCerts(c || []);
    } catch (err) {
      toast.error(String(err));
    }
  }, []);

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

  async function handleDeleteSite(id: number) {
    if (!isAdmin || siteBusy) return;
    setSiteBusy({ id, action: 'delete' });
    try {
      await api.delete(`/websites/${id}`);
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
      toast.error(String(err));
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
      void load();
    } catch (err) {
      toast.error(String(err));
    }
  }

  return (
    <div className="space-y-[var(--ar-grid-gap)]">
      {!isAdmin && (
        <div className="rounded-[var(--ar-radius-sm)] border border-[var(--ar-warn)]/30 bg-[var(--ar-warn-soft)] px-3 py-2 text-[var(--ar-fs-xs)] text-[var(--ar-text-secondary)]">
          {t('web.readOnly')}
        </div>
      )}
      <Card>
        <CardHeader>
          <div className="ar-segmented">
            <button
              type="button"
              data-active={tab === 'sites'}
              onClick={() => setTab('sites')}
              className="ar-segmented-btn"
            >
              {t('web.sites')} ({sites.length})
            </button>
            <button
              type="button"
              data-active={tab === 'certs'}
              onClick={() => setTab('certs')}
              className="ar-segmented-btn"
            >
              {t('web.certs')} ({certs.length})
            </button>
          </div>
          {isAdmin &&
            (tab === 'sites' ? (
              <Button onClick={() => setSiteModal(true)}>
                <Plus className="h-4 w-4" />
                {t('web.addSite')}
              </Button>
            ) : (
              <Button onClick={() => setCertModal(true)}>
                <ShieldCheck className="h-4 w-4" />
                {t('web.addCert')}
              </Button>
            ))}
        </CardHeader>

        {tab === 'sites' ? (
          <CardContent className="p-0">
            {isAdmin && (
              <div className="border-b border-[var(--ar-border)] px-3.5 py-2 text-[11px] text-[var(--ar-text-muted)]">
                {t('web.applyHint')}
              </div>
            )}
            <div className="ar-table-wrap">
              <table className="ar-table">
                <thead>
                  <tr>
                    <th>{t('web.domain')}</th>
                    <th>{t('web.engine')}</th>
                    <th>{t('web.type')}</th>
                    <th>{t('web.configStatus')}</th>
                    <th>{t('common.status')}</th>
                    <th className="text-right">{t('common.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {sites.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-[var(--ar-text-muted)]">
                        {t('common.empty')}
                      </td>
                    </tr>
                  ) : (
                    sites.map((s) => {
                      const statusMeta = applyStatusMeta(s.apply_status);
                      const applyingThis =
                        siteBusy !== null && siteBusy.id === s.id && siteBusy.action === 'apply';
                      const deletingThis =
                        siteBusy !== null && siteBusy.id === s.id && siteBusy.action === 'delete';
                      return (
                        <tr key={s.id}>
                          <td className="font-mono-num font-medium">{s.primary_domain}</td>
                          <td>
                            <Badge>{s.provider}</Badge>
                          </td>
                          <td>
                            <Badge variant="secondary">{s.site_type}</Badge>
                          </td>
                          <td>
                            <div className="flex max-w-[260px] flex-col items-start gap-1">
                              <Badge
                                variant={statusMeta.variant}
                                title={
                                  s.apply_status === 'error'
                                    ? s.apply_error || undefined
                                    : s.config_path || undefined
                                }
                              >
                                {t(statusMeta.labelKey)}
                              </Badge>
                              {s.apply_status === 'error' && s.apply_error && (
                                <span
                                  className="max-h-16 max-w-[260px] overflow-hidden break-all whitespace-pre-wrap text-[11px] leading-snug text-[var(--ar-danger)]"
                                  title={s.apply_error}
                                >
                                  {s.apply_error}
                                </span>
                              )}
                              {s.apply_status === 'applied' && s.applied_at > 0 && (
                                <span className="text-[11px] leading-snug text-[var(--ar-text-muted)]">
                                  {t('web.appliedAt')} {formatTimestamp(s.applied_at)}
                                </span>
                              )}
                            </div>
                          </td>
                          <td>
                            <Switch
                              checked={s.enabled}
                              disabled={!isAdmin || siteBusy !== null}
                              title={!isAdmin ? t('auth.adminRequired') : undefined}
                              onCheckedChange={() => void handleToggleSite(s.id)}
                            />
                          </td>
                          <td className="text-right">
                            <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => void handlePreview(s.id)}
                              >
                                <Code2 className="h-3.5 w-3.5" />
                                {t('web.preview')}
                              </Button>
                              {isAdmin && (
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  disabled={siteBusy !== null}
                                  aria-busy={applyingThis}
                                  onClick={() => void handleApplySite(s.id)}
                                >
                                  {applyingThis ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <RefreshCw className="h-3.5 w-3.5" />
                                  )}
                                  {applyingThis ? t('web.applying') : t('web.apply')}
                                </Button>
                              )}
                              {isAdmin && (
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  disabled={siteBusy !== null}
                                  aria-label={t('common.delete')}
                                  title={t('common.delete')}
                                  onClick={() => void handleDeleteSite(s.id)}
                                >
                                  {deletingThis ? (
                                    <Loader2 className="h-4 w-4 animate-spin" />
                                  ) : (
                                    <Trash2 className="h-4 w-4 text-[var(--ar-danger)]" />
                                  )}
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </CardContent>
        ) : (
          <CardContent className="space-y-4">
            <div className="rounded-[var(--ar-radius-sm)] border border-[var(--ar-border)] bg-[var(--ar-surface-subtle)] px-3.5 py-2.5 text-[var(--ar-fs-xs)] text-[var(--ar-text-secondary)]">
              {t('web.certNote')}
            </div>
            <div className="ar-table-wrap rounded-[var(--ar-radius-sm)] border border-[var(--ar-border)]">
              <table className="ar-table">
                <thead>
                  <tr>
                    <th>{t('common.name')}</th>
                    <th>来源</th>
                    <th>域名 / SAN</th>
                    <th>有效期至</th>
                    <th className="text-right">{t('common.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {certs.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-[var(--ar-text-muted)]">
                        {t('common.empty')}
                      </td>
                    </tr>
                  ) : (
                    certs.map((c) => (
                      <tr key={c.id}>
                        <td className="font-medium">{c.name}</td>
                        <td>
                          <Badge variant={c.source === 'self_signed' ? 'default' : 'secondary'}>
                            {c.issuer}
                          </Badge>
                        </td>
                        <td className="font-mono-num text-[12px]">
                          {(c.domains || []).join(', ') || '—'}
                        </td>
                        <td className="font-mono-num">{formatTimestamp(c.not_after)}</td>
                        <td className="text-right">
                          {isAdmin && (
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              disabled={c.bound_panel}
                              onClick={async () => {
                                await api.delete(`/certificates/${c.id}`);
                                void load();
                              }}
                            >
                              <Trash2 className="h-4 w-4 text-[var(--ar-danger)]" />
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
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
                <label className="mb-1 block text-[var(--ar-fs-xs)] text-[var(--ar-text-muted)]">
                  {t('web.domain')}
                </label>
                <Input
                  value={domain}
                  onChange={(e) => setDomain(e.target.value)}
                  placeholder="example.com"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-[var(--ar-fs-xs)] text-[var(--ar-text-muted)]">
                    {t('web.engine')}
                  </label>
                  <select
                    value={provider}
                    onChange={(e) => setProvider(e.target.value)}
                    disabled
                    title={t('web.nginxOnly')}
                    className="h-[var(--ar-ctrl-h)] w-full rounded-[var(--ar-radius-sm)] border border-[var(--ar-border)] bg-[var(--ar-surface)] px-3 text-[var(--ar-fs-sm)] disabled:cursor-not-allowed disabled:opacity-70"
                  >
                    <option value="nginx">Nginx</option>
                  </select>
                  <p className="mt-1 text-[11px] text-[var(--ar-text-muted)]">
                    {t('web.nginxOnly')}
                  </p>
                </div>
                <div>
                  <label className="mb-1 block text-[var(--ar-fs-xs)] text-[var(--ar-text-muted)]">
                    {t('web.type')}
                  </label>
                  <select
                    value={siteType}
                    onChange={(e) => setSiteType(e.target.value)}
                    className="h-[var(--ar-ctrl-h)] w-full rounded-[var(--ar-radius-sm)] border border-[var(--ar-border)] bg-[var(--ar-surface)] px-3 text-[var(--ar-fs-sm)]"
                  >
                    <option value="static">Static</option>
                    <option value="proxy">Reverse Proxy</option>
                  </select>
                </div>
              </div>
              {siteType === 'proxy' && (
                <div>
                  <label className="mb-1 block text-[var(--ar-fs-xs)] text-[var(--ar-text-muted)]">
                    Upstream URL
                  </label>
                  <Input value={proxyPass} onChange={(e) => setProxyPass(e.target.value)} />
                </div>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setSiteModal(false)} disabled={creatingSite}>
                {t('common.cancel')}
              </Button>
              <Button onClick={() => void handleCreateSite()} disabled={creatingSite}>
                {creatingSite && <Loader2 className="h-4 w-4 animate-spin" />}
                {creatingSite ? t('web.applying') : t('common.create')}
              </Button>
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
          <pre className="font-mono-num max-h-[380px] overflow-auto rounded-[var(--ar-radius-sm)] border border-[var(--ar-border)] bg-[var(--ar-surface-subtle)] p-4 text-[12px]">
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
              <div className="ar-segmented w-full">
                <button
                  type="button"
                  data-active={certSource === 'self_signed'}
                  onClick={() => setCertSource('self_signed')}
                  className="ar-segmented-btn flex-1"
                >
                  {t('web.certSelfSigned')}
                </button>
                <button
                  type="button"
                  data-active={certSource === 'manual'}
                  onClick={() => setCertSource('manual')}
                  className="ar-segmented-btn flex-1"
                >
                  {t('web.certManual')}
                </button>
              </div>
              <div>
                <label className="mb-1 block text-[var(--ar-fs-xs)] text-[var(--ar-text-muted)]">
                  {t('common.name')}
                </label>
                <Input
                  value={certName}
                  onChange={(e) => setCertName(e.target.value)}
                  placeholder="panel-self-signed"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--ar-fs-xs)] text-[var(--ar-text-muted)]">
                  Domains / IPs (comma separated)
                </label>
                <Input
                  value={certDomains}
                  onChange={(e) => setCertDomains(e.target.value)}
                  placeholder="127.0.0.1, panel.local"
                />
              </div>
              {certSource === 'manual' && (
                <>
                  <div>
                    <label className="mb-1 block text-[var(--ar-fs-xs)] text-[var(--ar-text-muted)]">
                      Certificate PEM
                    </label>
                    <Textarea
                      value={certPem}
                      onChange={(e) => setCertPem(e.target.value)}
                      placeholder="-----BEGIN CERTIFICATE-----"
                      className="font-mono-num text-[12px]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[var(--ar-fs-xs)] text-[var(--ar-text-muted)]">
                      Private Key PEM
                    </label>
                    <Textarea
                      value={keyPem}
                      onChange={(e) => setKeyPem(e.target.value)}
                      placeholder="-----BEGIN PRIVATE KEY-----"
                      className="font-mono-num text-[12px]"
                    />
                  </div>
                </>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setCertModal(false)}>
                {t('common.cancel')}
              </Button>
              <Button onClick={handleCreateCert}>{t('common.create')}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
