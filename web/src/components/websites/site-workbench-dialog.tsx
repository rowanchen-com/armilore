import { useCallback, useEffect, useState } from 'react';
import { ArrowCounterClockwise, Plus, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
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
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import type { CustomHeader, ProxyRule, Website } from '@/components/websites/types';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';

interface PresetItem {
  id: string;
  name: string;
  description: string;
}

interface Props {
  site: Website;
  onClose: () => void;
  onSaved: () => Promise<void>;
}

type WbTab = 'general' | 'proxy' | 'security' | 'raw';

export function SiteWorkbenchDialog({ site, onClose, onSaved }: Props) {
  const { t } = useI18n();
  const spec = site.spec ?? {};
  const [tab, setTab] = useState<WbTab>('general');
  const [presets, setPresets] = useState<PresetItem[]>([]);

  const [rewrite, setRewrite] = useState(spec.rewrite || 'none');
  const [defaultServer, setDefaultServer] = useState(Boolean(spec.default_server));
  const [maxBody, setMaxBody] = useState(spec.client_max_body_size || '64m');

  const [proxyRules, setProxyRules] = useState<ProxyRule[]>(spec.proxy_rules || []);

  const [hotlinkOn, setHotlinkOn] = useState(Boolean(spec.hotlink?.enabled));
  const [hotlinkAllowEmpty, setHotlinkAllowEmpty] = useState(spec.hotlink?.allow_empty ?? true);
  const [hotlinkDomains, setHotlinkDomains] = useState((spec.hotlink?.domains || []).join(' '));

  const [authOn, setAuthOn] = useState(Boolean(spec.basic_auth?.enabled));
  const [authPath, setAuthPath] = useState(spec.basic_auth?.path || '/');
  const [savedPath, setSavedPath] = useState(spec.basic_auth?.path || '/');
  const [authRealm, setAuthRealm] = useState(spec.basic_auth?.realm || 'Restricted');
  const [authUser, setAuthUser] = useState(spec.basic_auth?.username || '');
  const [authPass, setAuthPass] = useState('');
  const [authConfigured, setAuthConfigured] = useState(Boolean(spec.basic_auth?.configured));

  const [ipMode, setIpMode] = useState<'off' | 'allow' | 'deny'>(spec.ip_filter?.mode || 'off');
  const [ipEntries, setIpEntries] = useState((spec.ip_filter?.entries || []).join('\n'));

  const [headers, setHeaders] = useState<CustomHeader[]>(spec.custom_headers || []);

  const [http2, setHttp2] = useState(spec.ssl_policy?.http2 ?? true);
  const [hsts, setHsts] = useState(Boolean(spec.ssl_policy?.hsts));
  const [hstsSub, setHstsSub] = useState(Boolean(spec.ssl_policy?.hsts_subdomains));
  const [tlsProfile, setTlsProfile] = useState<'modern' | 'intermediate'>(
    spec.ssl_policy?.tls_profile === 'modern' ? 'modern' : 'intermediate',
  );

  const [siteRevision, setSiteRevision] = useState(site.revision);
  const [custom, setCustom] = useState(site.custom_config);
  const [revision, setRevision] = useState('');
  const [rawContent, setRawContent] = useState('');
  const [rawPath, setRawPath] = useState('');
  const [hasRollback, setHasRollback] = useState(false);

  const loadRaw = useCallback(
    async (expected = site.revision) => {
      try {
        const res = await api.get<{
          content: string;
          path: string;
          has_rollback: boolean;
          site_revision: number;
          custom_config: boolean;
          revision: string;
        }>(`/websites/${site.id}/raw-config`);
        if (res.site_revision !== expected) {
          setRevision('');
          toast.error(t('siteLink.changed'));
          return;
        }
        setSiteRevision(res.site_revision);
        setCustom(res.custom_config);
        setRevision(res.revision);
        setRawContent(res.content);
        setRawPath(res.path);
        setHasRollback(res.has_rollback);
      } catch (e) {
        toast.error(errorMessage(e));
      }
    },
    [site.id, site.revision, t],
  );

  useEffect(() => {
    void api
      .get<PresetItem[]>('/websites/presets', true)
      .then((list) => setPresets(list || []))
      .catch(() => {});
    queueMicrotask(() => {
      void loadRaw();
    });
  }, [loadRaw]);

  async function saveStructured() {
    try {
      const nextSpec = {
        ...spec,
        rewrite,
        default_server: defaultServer,
        client_max_body_size: maxBody.trim() || '64m',
        proxy_rules: proxyRules.filter((r) => r.path.trim() && r.upstream.trim()),
        hotlink: {
          enabled: hotlinkOn,
          allow_empty: hotlinkAllowEmpty,
          domains: hotlinkDomains
            .split(/[\s,]+/)
            .map((s) => s.trim())
            .filter(Boolean),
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
            .split(/[\r\n,]+/)
            .map((s) => s.trim())
            .filter(Boolean),
        },
        custom_headers: headers.filter((h) => h.name.trim() && h.value.trim()),
        ssl_policy: {
          http2,
          hsts,
          hsts_subdomains: hstsSub,
          tls_profile: tlsProfile,
        },
      };
      await api.post('/websites', {
        id: site.id,
        revision: siteRevision,
        regenerate: custom,
        name: site.name,
        primary_domain: site.primary_domain,
        provider: site.provider,
        site_type: site.site_type,
        enabled: site.enabled,
        remark: site.remark,
        spec: nextSpec,
      });
      setAuthPass('');
      setAuthConfigured(authOn);
      setSavedPath(authPath.trim() || '/');
      toast.success(t('wb.savedWorkbench'));
      await onSaved();
      setRevision('');
      await loadRaw(siteRevision + 1);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  async function saveRaw() {
    try {
      await api.put(`/websites/${site.id}/raw-config`, {
        content: rawContent,
        revision,
        site_revision: siteRevision,
      });
      toast.success(t('wb.savedWorkbench'));
      await onSaved();
      setRevision('');
      await loadRaw(siteRevision + 1);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  async function rollbackRaw() {
    try {
      await api.post(`/websites/${site.id}/rollback`, { revision, site_revision: siteRevision });
      toast.success(t('wb.rolledBack'));
      await onSaved();
      setRevision('');
      await loadRaw(siteRevision + 1);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[88vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('wb.title', { domain: site.primary_domain })}</DialogTitle>
        </DialogHeader>
        {rawContent &&
          ((authConfigured &&
            (!rawContent.includes('auth_basic_user_file') ||
              (savedPath !== '/' && !rawContent.includes('$armilore_auth_orig_')))) ||
            (rawContent.includes('fastcgi_pass ') &&
              !rawContent.includes('fastcgi_param PATH_INFO'))) && (
            <Alert>
              <AlertDescription>{t('sysx.authResave')}</AlertDescription>
            </Alert>
          )}

        <Tabs value={tab} onValueChange={(v) => setTab(v as WbTab)}>
          <TabsList className="w-full justify-start">
            <TabsTrigger value="general">{t('wb.tabGeneral')}</TabsTrigger>
            <TabsTrigger value="proxy">
              {t('wb.tabProxy')} ({proxyRules.length})
            </TabsTrigger>
            <TabsTrigger value="security">{t('wb.tabSecurity')}</TabsTrigger>
            <TabsTrigger value="raw">{t('wb.tabRaw')}</TabsTrigger>
          </TabsList>
        </Tabs>

        {tab === 'general' && (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label className="text-xs font-medium">{t('wb.rewritePreset')}</Label>
              <NativeSelect value={rewrite} onChange={(e) => setRewrite(e.target.value)}>
                {presets.length > 0 ? (
                  presets.map((p) => (
                    <NativeSelectOption key={p.id} value={p.id}>
                      {p.name} — {p.description}
                    </NativeSelectOption>
                  ))
                ) : (
                  <>
                    <NativeSelectOption value="none">Default (404)</NativeSelectOption>
                    <NativeSelectOption value="spa">SPA (index.html)</NativeSelectOption>
                    <NativeSelectOption value="wordpress">WordPress</NativeSelectOption>
                    <NativeSelectOption value="laravel">Laravel</NativeSelectOption>
                    <NativeSelectOption value="thinkphp">ThinkPHP</NativeSelectOption>
                    <NativeSelectOption value="typecho">Typecho</NativeSelectOption>
                    <NativeSelectOption value="drupal">Drupal</NativeSelectOption>
                  </>
                )}
              </NativeSelect>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label className="text-xs font-medium">{t('wb.maxBodySize')}</Label>
                <Input
                  value={maxBody}
                  onChange={(e) => setMaxBody(e.target.value)}
                  placeholder="64m"
                  className="font-mono"
                />
              </div>
              <div className="flex items-center justify-between rounded-md border border-border px-3 py-2">
                <Label className="text-xs font-medium">{t('wb.defaultServer')}</Label>
                <Switch checked={defaultServer} onCheckedChange={setDefaultServer} />
              </div>
            </div>
          </div>
        )}

        {tab === 'proxy' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-muted-foreground">
                {t('wb.proxyRules')}
              </span>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  setProxyRules((prev) => [
                    ...prev,
                    {
                      path: '/api/',
                      upstream: 'http://127.0.0.1:8080',
                      host: '$host',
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
              <p className="rounded-md border border-dashed py-8 text-center text-xs text-muted-foreground">
                {t('wb.noProxyRules')}
              </p>
            ) : (
              proxyRules.map((rule, idx) => (
                <div
                  key={idx}
                  className="space-y-2 rounded-md border border-border bg-muted/20 p-3"
                >
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                    <Input
                      className="font-mono sm:col-span-3"
                      placeholder="/api/"
                      value={rule.path}
                      onChange={(e) =>
                        setProxyRules((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, path: e.target.value } : r)),
                        )
                      }
                    />
                    <Input
                      className="font-mono sm:col-span-5"
                      placeholder="http://127.0.0.1:8080"
                      value={rule.upstream}
                      onChange={(e) =>
                        setProxyRules((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, upstream: e.target.value } : r)),
                        )
                      }
                    />
                    <Input
                      className="font-mono sm:col-span-3"
                      placeholder={t('wb.hostHeader')}
                      value={rule.host || ''}
                      onChange={(e) =>
                        setProxyRules((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, host: e.target.value } : r)),
                        )
                      }
                    />
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="sm:col-span-1"
                      onClick={() => setProxyRules((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      <Trash className="text-destructive" />
                    </Button>
                  </div>
                  <div className="flex flex-wrap items-center gap-4 text-xs">
                    <label className="flex items-center gap-2">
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
                    <div className="flex items-center gap-1.5">
                      <span className="text-muted-foreground">{t('wb.cacheSeconds')}</span>
                      <Input
                        type="number"
                        min={0}
                        max={86400}
                        className="h-7 w-24 font-mono"
                        value={rule.cache_seconds ?? 0}
                        onChange={(e) =>
                          setProxyRules((prev) =>
                            prev.map((r, i) =>
                              i === idx ? { ...r, cache_seconds: Number(e.target.value) || 0 } : r,
                            ),
                          )
                        }
                      />
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {tab === 'security' && (
          <div className="space-y-4">
            <div className="space-y-2 rounded-md border border-border p-3">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold">{t('wb.hotlink')}</Label>
                <Switch checked={hotlinkOn} onCheckedChange={setHotlinkOn} />
              </div>
              {hotlinkOn && (
                <div className="space-y-2 pt-1">
                  <Input
                    value={hotlinkDomains}
                    onChange={(e) => setHotlinkDomains(e.target.value)}
                    placeholder="example.com *.example.com"
                    className="font-mono"
                  />
                  <label className="flex items-center gap-2 text-xs">
                    <Switch checked={hotlinkAllowEmpty} onCheckedChange={setHotlinkAllowEmpty} />
                    {t('wb.hotlinkAllowEmpty')}
                  </label>
                </div>
              )}
            </div>

            <div className="space-y-2 rounded-md border border-border p-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Label className="text-xs font-semibold">{t('wb.basicAuth')}</Label>
                  {authConfigured && <Badge variant="secondary">{t('wb.authConfigured')}</Badge>}
                </div>
                <Switch checked={authOn} onCheckedChange={setAuthOn} />
              </div>
              {authOn && (
                <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-3">
                  <label className="space-y-1 text-xs sm:col-span-3">
                    {t('sysx.authPath')}
                    <Input
                      className="font-mono"
                      placeholder="/"
                      value={authPath}
                      onChange={(e) => setAuthPath(e.target.value)}
                    />
                  </label>
                  <Input
                    value={authRealm}
                    onChange={(e) => setAuthRealm(e.target.value)}
                    placeholder={t('wb.authRealm')}
                  />
                  <Input
                    value={authUser}
                    onChange={(e) => setAuthUser(e.target.value)}
                    placeholder={t('wb.authUser')}
                    className="font-mono"
                  />
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={authPass}
                    onChange={(e) => setAuthPass(e.target.value)}
                    placeholder={t('wb.authPassword')}
                  />
                </div>
              )}
            </div>

            <div className="space-y-2 rounded-md border border-border p-3">
              <div className="flex items-center justify-between gap-2">
                <Label className="text-xs font-semibold">{t('wb.ipFilter')}</Label>
                <NativeSelect
                  wrapperClassName="w-48"
                  value={ipMode}
                  onChange={(e) => setIpMode(e.target.value as 'off' | 'allow' | 'deny')}
                >
                  <NativeSelectOption value="off">{t('wb.ipFilterOff')}</NativeSelectOption>
                  <NativeSelectOption value="allow">{t('wb.ipFilterAllow')}</NativeSelectOption>
                  <NativeSelectOption value="deny">{t('wb.ipFilterDeny')}</NativeSelectOption>
                </NativeSelect>
              </div>
              {ipMode !== 'off' && (
                <Textarea
                  rows={3}
                  className="font-mono text-xs"
                  value={ipEntries}
                  onChange={(e) => setIpEntries(e.target.value)}
                  placeholder="10.0.0.0/8&#10;192.168.1.5"
                />
              )}
            </div>

            <div className="space-y-2 rounded-md border border-border p-3">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold">{t('wb.customHeaders')}</Label>
                <Button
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
              </div>
              {headers.map((h, idx) => (
                <div key={idx} className="grid grid-cols-12 gap-2">
                  <Input
                    className="col-span-5 font-mono"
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
                    placeholder={t('wb.headerValue')}
                    value={h.value}
                    onChange={(e) =>
                      setHeaders((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)),
                      )
                    }
                  />
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="col-span-1"
                    onClick={() => setHeaders((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    <Trash className="text-destructive" />
                  </Button>
                </div>
              ))}
            </div>

            <div className="space-y-2 rounded-md border border-border p-3">
              <Label className="text-xs font-semibold">{t('wb.sslPolicy')}</Label>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="flex items-center justify-between rounded border px-2.5 py-1.5 text-xs">
                  {t('wb.http2')}
                  <Switch checked={http2} onCheckedChange={setHttp2} />
                </label>
                <label className="flex items-center justify-between rounded border px-2.5 py-1.5 text-xs">
                  {t('wb.hsts')}
                  <Switch checked={hsts} onCheckedChange={setHsts} />
                </label>
                {hsts && (
                  <label className="flex items-center justify-between rounded border px-2.5 py-1.5 text-xs">
                    {t('wb.hstsSubdomains')}
                    <Switch checked={hstsSub} onCheckedChange={setHstsSub} />
                  </label>
                )}
                <NativeSelect
                  value={tlsProfile}
                  onChange={(e) => setTlsProfile(e.target.value as 'modern' | 'intermediate')}
                >
                  <NativeSelectOption value="intermediate">
                    {t('wb.tlsIntermediate')}
                  </NativeSelectOption>
                  <NativeSelectOption value="modern">{t('wb.tlsModern')}</NativeSelectOption>
                </NativeSelect>
              </div>
            </div>
          </div>
        )}

        {tab === 'raw' && (
          <div className="space-y-3">
            <Alert variant="warning" className="text-xs">
              <AlertDescription>{t('wb.rawWarning')}</AlertDescription>
            </Alert>
            {rawPath && <div className="font-mono text-2xs text-muted-foreground">{rawPath}</div>}
            <Textarea
              rows={16}
              className="font-mono text-xs leading-relaxed"
              value={rawContent}
              onChange={(e) => setRawContent(e.target.value)}
            />
          </div>
        )}

        <DialogFooter className="flex-wrap justify-between gap-2">
          <div>
            {tab === 'raw' && hasRollback && (
              <AsyncButton
                variant="outline"
                confirm={{
                  title: t('wb.rollbackTitle', { domain: site.primary_domain }),
                  description: t('wb.rollbackDesc'),
                  destructive: true,
                }}
                disabled={!revision}
                onClick={rollbackRaw}
              >
                <ArrowCounterClockwise className="size-3.5" />
                {t('wb.rollback')}
              </AsyncButton>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={onClose}>
              {t('common.close')}
            </Button>
            {tab === 'raw' ? (
              <AsyncButton disabled={!revision} onClick={saveRaw}>
                {t('wb.saveRaw')}
              </AsyncButton>
            ) : (
              <AsyncButton
                disabled={!revision}
                confirm={
                  custom
                    ? {
                        title: t('siteLink.regenerate'),
                        description: t('siteLink.manualHint'),
                        destructive: true,
                      }
                    : undefined
                }
                onClick={saveStructured}
              >
                {t('wb.saveAndApply')}
              </AsyncButton>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
