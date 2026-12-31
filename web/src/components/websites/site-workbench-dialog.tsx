import { DomainRows } from './domain-rows';
import { domainValues } from './domain-values';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowCounterClockwise, Plus, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { useConfirm } from '@/hooks/use-confirm';
import { FormField, FormSection } from '@/components/common/form-section';
import { PasswordInput } from '@/components/common/password-input';
import { TextDiff } from '@/components/common/text-diff';
import { CopyButton } from '@/components/common/copy-button';
import { AsyncButton } from '@/components/common/async-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { boundNames, redirectErrors } from './redirects';
import { SiteRedirects } from './site-redirects';
import { SiteChangeReview } from './site-change-review';
import { SiteMaintenance } from './site-maintenance';
import { SitePageCache } from './site-page-cache';
import { cacheError, pageCache, publicPaths } from './page-cache';
import { SiteRewriteSelect } from './site-rewrite-select';
import { SiteTrafficLimits } from './site-traffic-limits';
import { limitError, trafficLimits } from './site-traffic';
import type {
  ApplyResponse,
  CustomHeader,
  ProxyRule,
  SiteReview,
  SiteSpec,
  Website,
} from '@/components/websites/types';
import { useI18n } from '@/hooks/use-i18n';
import { api, apiRequest, errorMessage } from '@/lib/api';

const ConfigEditor = lazy(() => import('@/components/common/config-editor'));

interface Snapshot {
  project: { name: string; port: number } | null;
  content: string;
  revision: string;
  previous_revision: string;
  site_revision: number;
}

interface Props {
  site: Website;
  onClose: () => void;
  onSaved: () => Promise<void>;
}

type WbTab = 'general' | 'proxy' | 'redirects' | 'cache' | 'security' | 'raw';

export function SiteWorkbenchDialog({ site, onClose, onSaved }: Props) {
  const { t } = useI18n();
  const spec: SiteSpec = site.spec ?? { provider_install_id: 0 };
  const [tab, setTab] = useState<WbTab>('general');
  const scrollArea = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    scrollArea.current?.scrollTo({ top: 0 });
  }, [tab]);

  const [rewrite, setRewrite] = useState(
    spec.rewrite || (site.site_type === 'static' ? 'spa' : 'none'),
  );
  const [defaultServer, setDefaultServer] = useState(Boolean(spec.default_server));
  const [maxBody, setMaxBody] = useState(spec.client_max_body_size || '64m');

  const [proxyRules, setProxyRules] = useState<ProxyRule[]>(spec.proxy_rules || []);

  const [redirects, setRedirects] = useState(spec.redirects ?? []);
  const [maintenance, setMaintenance] = useState(
    spec.maintenance ?? { enabled: false, message: '', retry_minutes: 15 },
  );
  const [savedMaintenance, setSavedMaintenance] = useState(maintenance);
  const maintenanceActive = savedMaintenance.enabled;
  const maintenanceDirty =
    maintenance.enabled !== maintenanceActive ||
    maintenance.message !== savedMaintenance.message ||
    maintenance.retry_minutes !== savedMaintenance.retry_minutes;
  const bound = boundNames(site.primary_domain, spec.aliases ?? []);
  const redirectIssues = redirectErrors(redirects, bound);
  const [limits, setLimits] = useState(() => trafficLimits(spec.rate_limit));
  const php = site.site_type === 'php';
  const [cache, setCache] = useState(() => pageCache(spec.page_cache));
  const [cacheRefreshable, setCacheRefreshable] = useState(false);
  const [extensions, setExtensions] = useState(
    (spec.hotlink?.extensions ?? '').split('|').join(', '),
  );
  const [hotlinkOn, setHotlinkOn] = useState(Boolean(spec.hotlink?.enabled));
  const [hotlinkAllowEmpty, setHotlinkAllowEmpty] = useState(
    spec.hotlink?.allow_empty_referer ?? true,
  );
  const [hotlinkDomains, setHotlinkDomains] = useState(
    spec.hotlink?.domains?.length ? spec.hotlink.domains : [''],
  );
  const referers = domainValues(hotlinkDomains, 'hotlink');

  const [authOn, setAuthOn] = useState(Boolean(spec.basic_auth?.enabled));
  const [authPath, setAuthPath] = useState(spec.basic_auth?.path || '/');
  const [savedPath, setSavedPath] = useState(spec.basic_auth?.path || '/');
  const [authRealm, setAuthRealm] = useState(spec.basic_auth?.realm || 'Restricted');
  const [authUser, setAuthUser] = useState(spec.basic_auth?.username || '');
  const [authPass, setAuthPass] = useState('');
  const [authConfigured, setAuthConfigured] = useState(Boolean(spec.basic_auth?.configured));

  const [ipMode, setIpMode] = useState<'none' | 'allow' | 'deny'>(spec.ip_filter?.mode || 'none');
  const [ipEntries, setIpEntries] = useState((spec.ip_filter?.entries || []).join('\n'));

  const [headers, setHeaders] = useState<CustomHeader[]>(spec.custom_headers || []);

  const [http2, setHttp2] = useState(spec.ssl_policy?.http2 ?? true);
  const [hsts, setHsts] = useState(Boolean(spec.ssl_policy?.hsts));
  const [hstsSub, setHstsSub] = useState(spec.ssl_policy?.hsts_subdomains ?? false);
  const [tlsProfile, setTlsProfile] = useState<'modern' | 'intermediate'>(
    spec.ssl_policy?.tls_profile === 'modern' ? 'modern' : 'intermediate',
  );

  const [siteRevision, setSiteRevision] = useState(site.revision);
  const [custom, setCustom] = useState(site.custom_config);
  const [maintenanceReady, setMaintenanceReady] = useState(!site.custom_config);
  const [revision, setRevision] = useState('');
  const [rawContent, setRawContent] = useState('');
  const [rawPath, setRawPath] = useState('');
  const [hasRollback, setHasRollback] = useState(false);

  const [baseline, setBaseline] = useState('');
  const [previous, setPrevious] = useState<Snapshot>();
  const [review, setReview] = useState<SiteReview>();
  const [compare, setCompare] = useState(false);
  const [reset, setReset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const [stale, setStale] = useState(false);
  const confirm = useConfirm();
  const rawDirty = rawContent !== baseline;
  const fields = JSON.stringify([
    rewrite,
    defaultServer,
    maxBody,
    proxyRules,
    redirects,
    hotlinkOn,
    extensions,
    limits,
    cache,
    hotlinkAllowEmpty,
    hotlinkDomains,
    authOn,
    authPath,
    authRealm,
    authUser,
    ipMode,
    ipEntries,
    headers,
    http2,
    hsts,
    hstsSub,
    tlsProfile,
  ]);
  const [savedFields, setSavedFields] = useState(fields);
  const settingsDirty = fields !== savedFields || !!authPass;
  const dirty = rawDirty || settingsDirty || maintenanceDirty;
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  async function discard() {
    return confirm({
      title: t('fs.discard'),
      confirmText: t('fs.discardConfirm'),
      destructive: true,
    });
  }
  async function close() {
    if (busy) return;
    if (review) {
      setReview(undefined);
      return;
    }
    if (!dirty || (await discard())) onClose();
  }
  const loadRaw = useCallback(
    async (expected: number, signal?: AbortSignal) => {
      try {
        const res = await apiRequest<{
          content: string;
          path: string;
          has_rollback: boolean;
          site_revision: number;
          custom_config: boolean;
          maintenance_ready: boolean;
          cache_refreshable: boolean;
          revision: string;
        }>(`/websites/${site.id}/raw-config`, { signal });
        if (signal?.aborted) return;
        setIssue('');
        if (res.site_revision !== expected) {
          setRevision('');
          setStale(true);
          return;
        }
        setSiteRevision(res.site_revision);
        setCustom(res.custom_config);
        setMaintenanceReady(res.maintenance_ready);
        setCacheRefreshable(res.cache_refreshable);
        setRevision(res.revision);
        setRawContent(res.content);
        setBaseline(res.content);
        setRawPath(res.path);
        setHasRollback(res.has_rollback);
      } catch (e) {
        if (!signal?.aborted) setIssue(errorMessage(e));
      }
    },
    [site.id],
  );

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    queueMicrotask(() => {
      if (signal.aborted) return;
      void loadRaw(site.revision, signal);
    });
    return () => controller.abort();
  }, [loadRaw, site.revision]);

  async function mutate(action: () => Promise<void>, closeAfterSave = false) {
    if (busy || !revision) return;
    setBusy(true);
    setIssue('');
    try {
      await action();
      if (closeAfterSave) {
        onClose();
        await onSaved();
        return;
      }
      setSiteRevision(siteRevision + 1);
      setRevision('');
      setPrevious(undefined);
      setCompare(false);
      setBaseline(rawContent);
      await Promise.all([onSaved(), loadRaw(siteRevision + 1)]);
    } catch (e) {
      setIssue(errorMessage(e));
      await onSaved();
    } finally {
      setReview(undefined);
      setBusy(false);
    }
  }

  async function refreshPageCache() {
    if (dirty || stale || !cacheRefreshable) return;
    await mutate(async () => {
      const result = await api.post<ApplyResponse>('/websites/' + site.id + '/page-cache/refresh', {
        revision: siteRevision,
        config_revision: revision,
      });
      if (!result.applied) throw new Error(result.apply_error || t('web.applyError'));
      toast.success(t('pageCache.refreshed'));
    });
  }

  async function previewPrevious() {
    setBusy(true);
    setIssue('');
    try {
      const result = await api.get<Snapshot>('/websites/' + site.id + '/raw-config?previous=true');
      if (result.site_revision !== siteRevision || result.revision !== revision) {
        setStale(true);
        return;
      }
      setPrevious(result);
    } finally {
      setBusy(false);
    }
  }

  async function saveStructured(reviewOnly = false) {
    if (
      maintenance.enabled &&
      (!maintenanceReady ||
        !maintenance.message.trim() ||
        !Number.isInteger(maintenance.retry_minutes) ||
        maintenance.retry_minutes < 1 ||
        maintenance.retry_minutes > 1440)
    ) {
      setTab('general');
      toast.error(t(!maintenanceReady ? 'maint.manual' : 'maint.invalid'));
      return;
    }
    if (proxyRules.some((r) => !r.path.trim() || !r.upstream.trim())) {
      setTab('proxy');
      toast.error(t('web.incompleteProxy'));
      return;
    }
    if (
      proxyRules.some(
        (rule) =>
          rule.path.trim() === '/' || rule.path.trim().startsWith('/.well-known/acme-challenge/'),
      )
    ) {
      setTab('proxy');
      toast.error(t('wb.proxyReserved'));
      return;
    }
    const invalidRedirect = redirectIssues.findIndex(Boolean);
    if (invalidRedirect !== -1) {
      setTab('redirects');
      toast.error('#' + (invalidRedirect + 1) + ' · ' + t(redirectIssues[invalidRedirect]!));
      return;
    }
    const invalidCache = php && cache.enabled && cacheError(cache);
    if (invalidCache) {
      setTab('cache');
      toast.error(t(invalidCache));
      return;
    }
    if (
      php &&
      cache.enabled &&
      headers.some((h) => h.name.trim().toLowerCase() === 'x-armilore-cache')
    ) {
      setTab('security');
      toast.error(t('pageCache.reserved'));
      return;
    }
    if (hotlinkOn && !referers.valid) {
      setTab('security');
      toast.error(t(referers.issues.find(Boolean) ?? 'siteBatch.domain'));
      return;
    }
    const problem = limitError(limits);
    if (problem || (ipMode !== 'none' && !ipEntries.split(/[\s,]+/).some(Boolean))) {
      setTab('security');
      toast.error(t(problem ?? 'wb.ipRequired'));
      return;
    }
    if (headers.some((h) => !h.name.trim() || !h.value.trim())) {
      setTab('security');
      toast.error(t('web.incompleteHeader'));
      return;
    }
    const nextSpec = {
      ...spec,
      rewrite,
      default_server: defaultServer,
      client_max_body_size: maxBody.trim() || '64m',
      proxy_rules: proxyRules,
      redirects,
      maintenance,
      rate_limit: limits,
      page_cache:
        php && (cache.enabled || spec.page_cache)
          ? { ...cache, paths: publicPaths(cache) }
          : undefined,
      hotlink: {
        extensions,
        enabled: hotlinkOn,
        allow_empty_referer: hotlinkAllowEmpty,
        domains: referers.names.filter(Boolean),
      },
      basic_auth: {
        enabled: authOn,
        realm: authRealm.trim() || 'Restricted',
        username: authUser.trim(),
        password: authPass,
        path: authPath.trim() || '/',
      },
      ip_filter: {
        mode: ipMode,
        entries: ipEntries
          .split(/[\s,]+/)
          .map((s) => s.trim())
          .filter(Boolean),
      },
      custom_headers: headers,
      ssl_policy: {
        http2,
        hsts,
        hsts_subdomains: hstsSub,
        tls_profile: tlsProfile,
      },
    };
    const payload = {
      id: site.id,
      revision: siteRevision,
      config_revision: revision,
      regenerate: review?.manual ?? false,
      plan_revision: review?.plan.revision,
      name: site.name,
      primary_domain: site.primary_domain,
      provider: site.provider,
      site_type: site.site_type,
      enabled: site.enabled,
      remark: site.remark,
      spec: nextSpec,
    };
    if (!review && (reviewOnly || custom || !maintenanceReady)) {
      setBusy(true);
      setIssue('');
      try {
        const data = await api.post<SiteReview>('/websites/review', payload);
        if (data.config_revision !== revision) {
          setStale(true);
          return;
        }
        setReview(data);
      } catch (err) {
        setIssue(t('siteReview.failed') + ' · ' + errorMessage(err));
      } finally {
        setBusy(false);
      }
      return;
    }
    if (rawDirty && !(await discard())) return;
    if (
      maintenanceActive !== maintenance.enabled &&
      !(await confirm({
        title: t(maintenance.enabled ? 'maint.enter' : 'maint.leave', {
          domain: site.primary_domain,
        }),
        description: t(maintenance.enabled ? 'maint.summary' : 'maint.restore'),
        destructive: maintenance.enabled,
      }))
    )
      return;
    await mutate(async () => {
      if (maintenanceDirty && !settingsDirty && !review?.manual) {
        const result = await api.put<ApplyResponse>('/websites/' + site.id + '/maintenance', {
          revision: siteRevision,
          config_revision: revision,
          plan_revision: review?.plan.revision,
          maintenance,
        });
        if (!result.applied) throw new Error(result.apply_error || t('web.applyError'));
        setSavedMaintenance(maintenance);
        toast.success(t('wb.savedWorkbench'));
        return;
      }
      const result = await api.post<ApplyResponse>('/websites', payload);
      if (!result.applied) throw new Error(result.apply_error || t('web.applyError'));
      setSavedFields(fields);
      setSavedMaintenance(maintenance);
      setAuthPass('');
      setAuthConfigured(authOn);
      setSavedPath(authPath.trim() || '/');
      toast.success(t('wb.savedWorkbench'));
    });
  }

  async function saveRaw() {
    await mutate(async () => {
      await api.put('/websites/' + site.id + '/raw-config', {
        content: rawContent,
        revision,
        site_revision: siteRevision,
      });
      toast.success(t('wb.savedWorkbench'));
    }, site.site_type === 'proxy');
  }

  async function rollbackRaw() {
    if (!previous) return;
    await mutate(async () => {
      await api.post('/websites/' + site.id + '/rollback', {
        revision,
        site_revision: siteRevision,
        previous_revision: previous.previous_revision,
      });
      toast.success(t('wb.rolledBack'));
    }, site.site_type === 'proxy');
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) void close();
      }}
    >
      <DialogContent
        drawer
        showCloseButton={!busy}
        aria-describedby={undefined}
        className="max-w-4xl"
      >
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-2">
            <DialogTitle>{t('wb.title', { domain: site.primary_domain })}</DialogTitle>
            {maintenanceActive && <Badge variant="warning">{t('maint.title')}</Badge>}
          </div>
        </DialogHeader>
        {!review && (
          <div className="shrink-0 border-b bg-muted/20 px-5 py-2.5 sm:px-6">
            <Tabs
              value={tab}
              onValueChange={(v) => {
                setPrevious(undefined);
                setCompare(false);
                setTab(v as WbTab);
              }}
            >
              <TabsList className="w-fit max-w-full">
                <TabsTrigger value="general">{t('wb.tabGeneral')}</TabsTrigger>
                <TabsTrigger value="proxy">
                  {t('wb.tabProxy')} ({proxyRules.length})
                </TabsTrigger>
                <TabsTrigger value="redirects">
                  {t('redir.title')} ({redirects.length})
                </TabsTrigger>
                <TabsTrigger value="security">{t('wb.tabSecurity')}</TabsTrigger>
                {php && <TabsTrigger value="cache">{t('pageCache.tab')}</TabsTrigger>}
                <TabsTrigger value="raw">{t('wb.tabRaw')}</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
        )}
        {review && (
          <DialogBody className="flex flex-col">
            <SiteChangeReview review={review} />
          </DialogBody>
        )}
        <DialogBody hidden={!!review} ref={scrollArea} inert={busy} aria-busy={busy}>
          {!maintenanceActive &&
            baseline &&
            ((authConfigured &&
              (!baseline.includes('auth_basic_user_file') ||
                (savedPath !== '/' && !baseline.includes('$armilore_auth_orig_')))) ||
              (baseline.includes('fastcgi_pass ') &&
                !baseline.includes('fastcgi_param PATH_INFO'))) && (
              <Alert className="mb-4">
                <AlertDescription>{t('sysx.authResave')}</AlertDescription>
              </Alert>
            )}

          {maintenance.enabled && tab !== 'general' && tab !== 'raw' && (
            <Alert className="mb-3" variant="info">
              <AlertDescription>{t('maint.deferred')}</AlertDescription>
            </Alert>
          )}
          {tab === 'cache' && php && (
            <SitePageCache
              domain={site.primary_domain}
              value={cache}
              onChange={setCache}
              paused={authOn || !site.enabled}
              manual={custom || !maintenanceReady}
              dirty={dirty}
              canRefresh={cacheRefreshable && !stale && !busy && !!revision}
              onRefresh={refreshPageCache}
            />
          )}
          {tab === 'redirects' && (
            <SiteRedirects
              site={site.id}
              revision={siteRevision}
              domains={bound}
              rules={redirects}
              errors={redirectIssues}
              onChange={setRedirects}
            />
          )}
          <div hidden={tab !== 'general'} className="space-y-4">
            <SiteMaintenance
              value={maintenance}
              manual={!maintenanceReady}
              onChange={setMaintenance}
            />
            <FormSection>
              {site.site_type !== 'proxy' && (
                <SiteRewriteSelect
                  kind={site.site_type}
                  label={t('wb.rewritePreset')}
                  value={rewrite}
                  onChange={setRewrite}
                />
              )}
              <div className="grid grid-cols-1 items-end gap-4 sm:grid-cols-2">
                <FormField label={t('wb.maxBodySize')}>
                  <Input
                    value={maxBody}
                    onChange={(e) => setMaxBody(e.target.value)}
                    placeholder="64m"
                    className="font-mono"
                  />
                </FormField>
                <label className="flex h-control cursor-pointer items-center justify-between gap-3 rounded-md border border-border/80 bg-card px-3.5 text-sm font-medium select-none">
                  <span>{t('wb.defaultServer')}</span>
                  <Switch checked={defaultServer} onCheckedChange={setDefaultServer} />
                </label>
              </div>
            </FormSection>
          </div>

          {tab === 'proxy' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-foreground">{t('wb.proxyRules')}</h3>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setProxyRules((prev) => [
                      ...prev,
                      {
                        path: '/api/',
                        upstream: 'http://127.0.0.1:8080',
                        host_header: '$host',
                        websocket: true,
                        cache_seconds: 0,
                      },
                    ])
                  }
                >
                  <Plus weight="bold" className="size-3.5" />
                  {t('wb.addProxyRule')}
                </Button>
              </div>
              {proxyRules.length === 0 ? (
                <p className="rounded-lg border border-dashed py-8 text-center text-sm text-muted-foreground">
                  {t('wb.noProxyRules')}
                </p>
              ) : (
                proxyRules.map((rule, idx) => (
                  <FormSection key={idx} className="space-y-3">
                    <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-12">
                      <FormField label={t('sysx.authPath')} className="sm:col-span-3">
                        <Input
                          className="font-mono"
                          placeholder="/api/"
                          value={rule.path}
                          onChange={(e) =>
                            setProxyRules((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, path: e.target.value } : r)),
                            )
                          }
                        />
                      </FormField>
                      <FormField label={t('web.upstream')} className="sm:col-span-5">
                        <Input
                          className="font-mono"
                          placeholder="http://127.0.0.1:8080"
                          value={rule.upstream}
                          onChange={(e) =>
                            setProxyRules((prev) =>
                              prev.map((r, i) =>
                                i === idx ? { ...r, upstream: e.target.value } : r,
                              ),
                            )
                          }
                        />
                      </FormField>
                      <FormField label={t('wb.hostHeader')} className="sm:col-span-3">
                        <Input
                          className="font-mono"
                          placeholder="$host"
                          value={rule.host_header || ''}
                          onChange={(e) =>
                            setProxyRules((prev) =>
                              prev.map((r, i) =>
                                i === idx ? { ...r, host_header: e.target.value } : r,
                              ),
                            )
                          }
                        />
                      </FormField>
                      <div className="flex justify-end sm:col-span-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={t('common.delete')}
                          title={t('common.delete')}
                          onClick={() => setProxyRules((prev) => prev.filter((_, i) => i !== idx))}
                        >
                          <Trash className="text-destructive" />
                        </Button>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-5 border-t border-border/70 pt-3 text-sm">
                      <label className="flex cursor-pointer items-center gap-2 font-medium select-none">
                        <Switch
                          checked={Boolean(rule.websocket)}
                          onCheckedChange={(v) =>
                            setProxyRules((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, websocket: v } : r)),
                            )
                          }
                        />
                        {t('wb.websocket')}
                      </label>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-medium text-muted-foreground">
                          {t('wb.cacheSeconds')}
                        </span>
                        <Input
                          type="number"
                          min={0}
                          max={2592000}
                          className="h-8 w-24 font-mono tabular-nums"
                          value={rule.cache_seconds ?? 0}
                          onChange={(e) =>
                            setProxyRules((prev) =>
                              prev.map((r, i) =>
                                i === idx
                                  ? { ...r, cache_seconds: Number(e.target.value) || 0 }
                                  : r,
                              ),
                            )
                          }
                        />
                      </div>
                    </div>
                  </FormSection>
                ))
              )}
            </div>
          )}

          {tab === 'security' && (
            <div className="space-y-4">
              <FormSection
                title={t('wb.hotlink')}
                extra={
                  <Switch
                    aria-label={t('wb.hotlink')}
                    checked={hotlinkOn}
                    onCheckedChange={setHotlinkOn}
                  />
                }
              >
                {hotlinkOn && (
                  <div className="space-y-3 border-t border-border/70 pt-3">
                    <DomainRows
                      label={t('redir.domain')}
                      values={hotlinkDomains}
                      issues={referers.issues}
                      onChange={setHotlinkDomains}
                      limit={64}
                    />
                    <FormField label={t('wb.extensions')}>
                      <Input
                        value={extensions}
                        onChange={(e) => setExtensions(e.target.value)}
                        placeholder="gif, jpg, jpeg, png, bmp, webp, svg, ico, mp4, flv"
                        className="font-mono"
                      />
                    </FormField>
                    <label className="flex cursor-pointer items-center gap-2 text-sm font-medium select-none">
                      <Switch checked={hotlinkAllowEmpty} onCheckedChange={setHotlinkAllowEmpty} />
                      {t('wb.hotlinkAllowEmpty')}
                    </label>
                  </div>
                )}
              </FormSection>

              <FormSection
                title={
                  <span className="inline-flex items-center gap-2">
                    {t('wb.basicAuth')}
                    {authConfigured && <Badge variant="secondary">{t('wb.authConfigured')}</Badge>}
                  </span>
                }
                extra={
                  <Switch
                    aria-label={t('wb.basicAuth')}
                    checked={authOn}
                    onCheckedChange={setAuthOn}
                  />
                }
              >
                {authOn && (
                  <div className="grid grid-cols-1 gap-3 border-t border-border/70 pt-3 sm:grid-cols-2">
                    <FormField label={t('sysx.authPath')}>
                      <Input
                        className="font-mono"
                        placeholder="/"
                        value={authPath}
                        onChange={(e) => setAuthPath(e.target.value)}
                      />
                    </FormField>
                    <FormField label={t('wb.authRealm')}>
                      <Input
                        value={authRealm}
                        onChange={(e) => setAuthRealm(e.target.value)}
                        placeholder="Restricted"
                      />
                    </FormField>
                    <FormField label={t('wb.authUser')}>
                      <Input
                        value={authUser}
                        onChange={(e) => setAuthUser(e.target.value)}
                        placeholder="admin"
                        className="font-mono"
                      />
                    </FormField>
                    <FormField label={t('wb.authPassword')}>
                      <PasswordInput
                        autoComplete="new-password"
                        value={authPass}
                        onChange={(e) => setAuthPass(e.target.value)}
                        placeholder={t('wb.authPassword')}
                      />
                    </FormField>
                  </div>
                )}
              </FormSection>

              <FormSection
                title={t('wb.ipFilter')}
                extra={
                  <NativeSelect
                    aria-label={t('wb.ipFilter')}
                    wrapperClassName="w-48"
                    value={ipMode}
                    onChange={(e) => setIpMode(e.target.value as 'none' | 'allow' | 'deny')}
                  >
                    <NativeSelectOption value="none">{t('wb.ipFilterOff')}</NativeSelectOption>
                    <NativeSelectOption value="allow">{t('wb.ipFilterAllow')}</NativeSelectOption>
                    <NativeSelectOption value="deny">{t('wb.ipFilterDeny')}</NativeSelectOption>
                  </NativeSelect>
                }
              >
                {ipMode !== 'none' && (
                  <Textarea
                    rows={3}
                    className="font-mono text-xs"
                    value={ipEntries}
                    onChange={(e) => setIpEntries(e.target.value)}
                    placeholder="10.0.0.0/8&#10;192.168.1.5"
                  />
                )}
              </FormSection>

              <SiteTrafficLimits value={limits} onChange={setLimits} />

              <FormSection
                title={t('wb.customHeaders')}
                extra={
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      setHeaders((prev) => [
                        ...prev,
                        { name: 'X-Frame-Options', value: 'SAMEORIGIN' },
                      ])
                    }
                  >
                    <Plus weight="bold" className="size-3.5" />
                    {t('wb.addHeader')}
                  </Button>
                }
              >
                {headers.length > 0 && (
                  <div className="space-y-2">
                    {headers.map((h, idx) => (
                      <div key={idx} className="grid grid-cols-12 items-center gap-2">
                        <Input
                          className="col-span-5 font-mono"
                          aria-label={t('wb.headerName')}
                          placeholder={t('wb.headerName')}
                          value={h.name}
                          onChange={(e) =>
                            setHeaders((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, name: e.target.value } : r)),
                            )
                          }
                        />
                        <Input
                          className="col-span-6 font-mono"
                          aria-label={t('wb.headerValue')}
                          placeholder={t('wb.headerValue')}
                          value={h.value}
                          onChange={(e) =>
                            setHeaders((prev) =>
                              prev.map((r, i) =>
                                i === idx ? { ...r, value: e.target.value } : r,
                              ),
                            )
                          }
                        />
                        <div className="col-span-1 flex justify-end">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label={t('common.delete')}
                            title={t('common.delete')}
                            onClick={() => setHeaders((prev) => prev.filter((_, i) => i !== idx))}
                          >
                            <Trash className="text-destructive" />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </FormSection>

              <FormSection title={t('wb.sslPolicy')}>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="flex h-control cursor-pointer items-center justify-between rounded-md border border-border/80 bg-card px-3 text-sm font-medium select-none">
                    {t('wb.http2')}
                    <Switch checked={http2} onCheckedChange={setHttp2} />
                  </label>
                  <label className="flex h-control cursor-pointer items-center justify-between rounded-md border border-border/80 bg-card px-3 text-sm font-medium select-none">
                    {t('wb.hsts')}
                    <Switch checked={hsts} onCheckedChange={setHsts} />
                  </label>
                  {hsts && (
                    <label className="flex h-control cursor-pointer items-center justify-between rounded-md border border-border/80 bg-card px-3 text-sm font-medium select-none">
                      {t('wb.hstsSubdomains')}
                      <Switch checked={hstsSub} onCheckedChange={setHstsSub} />
                    </label>
                  )}
                  <NativeSelect
                    aria-label={t('wb.sslPolicy')}
                    value={tlsProfile}
                    onChange={(e) => setTlsProfile(e.target.value as 'modern' | 'intermediate')}
                  >
                    <NativeSelectOption value="intermediate">
                      {t('wb.tlsIntermediate')}
                    </NativeSelectOption>
                    <NativeSelectOption value="modern">{t('wb.tlsModern')}</NativeSelectOption>
                  </NativeSelect>
                </div>
              </FormSection>
            </div>
          )}

          {tab === 'raw' && maintenanceActive && (
            <div className="grid grid-cols-1 gap-3">
              <Alert>
                <AlertDescription>{t('maint.readOnly')}</AlertDescription>
              </Alert>
              <pre className="max-h-[42dvh] overflow-auto rounded-md border bg-muted p-3 text-xs">
                {baseline}
              </pre>
            </div>
          )}
          {tab === 'raw' && !maintenanceActive && (
            <div className="space-y-3">
              <Alert variant="warning" className="text-xs">
                <AlertDescription>
                  {t('wb.rawWarning')}
                  {previous?.project ? (
                    <span className="block">
                      {t('project.return')} · {previous.project.name} · 127.0.0.1:
                      {previous.project.port}
                    </span>
                  ) : (
                    spec.project && (
                      <span className="block">
                        {t('project.detach', { name: spec.project.name })}
                      </span>
                    )
                  )}
                </AlertDescription>
              </Alert>
              {revision && (
                <>
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="min-w-0 flex-1 break-all font-mono text-xs text-muted-foreground">
                      {rawPath}
                    </span>
                    <CopyButton text={rawPath} variant="ghost" size="icon-sm" />
                    {previous ? (
                      <span className="font-medium">{t('web.comparePrevious')}</span>
                    ) : (
                      rawDirty && (
                        <Button size="sm" variant="outline" onClick={() => setCompare(!compare)}>
                          {t(compare ? 'common.edit' : 'web.compareDraft')}
                        </Button>
                      )
                    )}
                  </div>
                  {(previous || compare) && (
                    <TextDiff original={baseline} modified={previous?.content ?? rawContent} />
                  )}
                  <div hidden={!!previous || compare}>
                    <Suspense fallback={<p>{t('common.loading')}</p>}>
                      <ConfigEditor
                        syntax="nginx"
                        key={siteRevision + '-' + reset}
                        initial={rawContent}
                        onChange={setRawContent}
                      />
                    </Suspense>
                  </div>
                </>
              )}
            </div>
          )}
        </DialogBody>
        {!revision && !issue && !stale && (
          <p role="status" className="shrink-0 border-t px-5 py-2.5 text-sm text-muted-foreground sm:px-6">
            {t('common.loading')}
          </p>
        )}
        {(issue || stale) && (
          <div
            role="alert"
            className="mx-5 mb-3 max-h-32 shrink-0 overflow-auto break-all whitespace-pre-wrap rounded-md border border-destructive/40 bg-destructive/5 p-2.5 text-sm text-destructive sm:mx-6"
          >
            {stale ? t('siteLink.changed') : issue}
            {!stale && !revision && (
              <AsyncButton variant="link" size="sm" onClick={() => loadRaw(siteRevision)}>
                {t('common.refresh')}
              </AsyncButton>
            )}
          </div>
        )}
        <DialogFooter className="justify-between">
          <div>
            {tab !== 'raw' && !review && !custom && maintenanceReady && (
              <AsyncButton
                variant="outline"
                disabled={stale || !revision || busy}
                onClick={() => saveStructured(true)}
              >
                {t('siteReview.open')}
              </AsyncButton>
            )}
            {tab === 'raw' &&
              !maintenanceActive &&
              revision &&
              !stale &&
              (rawDirty ? (
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={async () => {
                    if (await discard()) {
                      setRawContent(baseline);
                      setCompare(false);
                      setIssue('');
                      setReset((n) => n + 1);
                    }
                  }}
                >
                  {t('fs.discardConfirm')}
                </Button>
              ) : previous ? (
                <Button variant="outline" disabled={busy} onClick={() => setPrevious(undefined)}>
                  {t('common.cancel')}
                </Button>
              ) : (
                hasRollback && (
                  <AsyncButton variant="outline" disabled={busy} onClick={previewPrevious}>
                    <ArrowCounterClockwise className="size-3.5" />
                    {t('web.comparePrevious')}
                  </AsyncButton>
                )
              ))}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" disabled={busy} onClick={() => void close()}>
              {t(review ? 'siteReview.back' : 'common.close')}
            </Button>
            {tab === 'raw' && maintenanceActive ? (
              <Button variant="outline" onClick={() => setTab('general')} disabled={busy}>
                {t('maint.title')}
              </Button>
            ) : tab === 'raw' ? (
              previous ? (
                <AsyncButton
                  variant="destructive"
                  disabled={stale || !revision || busy || previous.content === baseline}
                  confirm={{
                    title: t('wb.rollbackTitle', { domain: site.primary_domain }),
                    description: t('wb.rollbackDesc'),
                    destructive: true,
                  }}
                  onClick={rollbackRaw}
                >
                  {t('wb.rollback')}
                </AsyncButton>
              ) : (
                <AsyncButton
                  disabled={stale || !revision || busy || !rawDirty || !rawContent.trim()}
                  confirm={
                    spec.project
                      ? {
                          title: t('wb.saveRaw'),
                          description: t('project.detach', { name: spec.project.name }),
                        }
                      : undefined
                  }
                  onClick={saveRaw}
                >
                  {t('wb.saveRaw')}
                </AsyncButton>
              )
            ) : (
              <AsyncButton
                disabled={stale || !revision || busy}
                variant={review?.manual ? 'destructive' : 'default'}
                onClick={() => saveStructured()}
              >
                {t(
                  review?.manual
                    ? 'siteReview.overwrite'
                    : !review && (custom || !maintenanceReady)
                      ? 'siteReview.open'
                      : 'wb.saveAndApply',
                )}
              </AsyncButton>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
