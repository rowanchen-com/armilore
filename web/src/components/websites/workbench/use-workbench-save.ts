import { toast } from 'sonner';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api } from '@/lib/api';
import type { ApplyResponse } from '../types';
import { cacheError, publicPaths } from '../page-cache';
import { limitError } from '../site-traffic';
import { validIndexes, validRunDir, validUpstream } from '../site-validation';
import type { WorkbenchTab } from './types';
import type { WorkbenchConfig } from './use-workbench-config';
import type { WorkbenchForm } from './use-workbench-form';

export function useWorkbenchSave(
  form: WorkbenchForm,
  config: WorkbenchConfig,
  setTab: (tab: WorkbenchTab) => void,
) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const {
    site,
    spec,
    stream,
    php,
    address,
    addressChanged,
    activeDomain,
    savedBindings,
    redirects,
    redirectIssues,
    cache,
    settingsDirty,
    maintenanceActive,
    maintenanceDirty,
    setSavedMaintenance,
    markSaved,
  } = form;
  const { root, runDir, indexes, rewriteContent, rewrite, defaultServer, maxBody, maintenance } =
    form.general;
  const { ipv6 } = form.domains;
  const { http2, http3, hsts, hstsSub, tlsProfile } = form.tls;
  const { advanced } = form.options;
  const { upstream, proxyRules, groups } = form.proxy;
  const {
    corsOn,
    corsOrigins,
    corsMethods,
    corsHeaders,
    corsCredentials,
    corsPreflight,
    realIpOn,
    realIpTrusted,
    realIpHeader,
    realIpCustomHeader,
    realIpRecursive,
    hotlinkOn,
    extensions,
    hotlinkAllowEmpty,
    referers,
    authOn,
    authPath,
    authRealm,
    authUser,
    authPass,
    ipMode,
    ipEntries,
    limits,
    headers,
  } = form.security;
  const {
    rawDirty,
    revision,
    siteRevision,
    custom,
    maintenanceReady,
    review,
    requestReview,
    mutate,
  } = config;

  async function discard() {
    return confirm({
      title: t('fs.discard'),
      confirmText: t('fs.discardConfirm'),
      destructive: true,
    });
  }

  async function saveStructured(reviewOnly = false) {
    if (stream) return;
    if (addressChanged && !address.valid) {
      const tls = address.tls.selection.certificateBlocked;
      setTab(tls ? 'tls' : 'domains');
      toast.error(
        t(
          tls ? 'web.noMatchingCertificate' : (address.names.issues.find(Boolean) ?? 'web.domain'),
          address.names.ports,
        ),
      );
      return;
    }
    if (
      site.site_type !== 'proxy' &&
      (!root.trim() || !validRunDir(runDir.trim()) || !validIndexes(indexes.trim()))
    ) {
      setTab('general');
      toast.error(
        t(
          !root.trim()
            ? 'siteLink.rootRule'
            : !validRunDir(runDir.trim())
              ? 'web.invalidRunDir'
              : 'web.invalidIndexes',
        ),
      );
      return;
    }
    if (site.site_type === 'proxy' && !validUpstream(upstream.trim())) {
      setTab('proxy');
      toast.error(t('web.invalidUpstream'));
      return;
    }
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
    if (corsOn && !corsOrigins.trim()) {
      setTab('security');
      toast.error(t('wb.corsOriginRequired'));
      return;
    }
    if (corsOn && corsCredentials && corsOrigins.trim() === '*') {
      setTab('security');
      toast.error(t('wb.corsHint'));
      return;
    }
    const trustedRealIp = realIpTrusted
      .split(/[\s,]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    if (realIpOn && !trustedRealIp.length) {
      setTab('security');
      toast.error(t('wb.realIpTrustedRequired'));
      return;
    }
    if (realIpOn && realIpHeader === 'custom' && !realIpCustomHeader.trim()) {
      setTab('security');
      toast.error(t('wb.realIpHeaderRequired'));
      return;
    }
    const nextSpec = {
      ...spec,
      ...savedBindings,
      ...(addressChanged ? address.spec : {}),
      ipv6: address.ipv6(ipv6),
      root: site.site_type === 'proxy' ? spec.root : root.trim(),
      run_dir: runDir.trim(),
      indexes: indexes.trim().split(/\s+/).join(' '),
      autoindex: advanced.autoindex,
      open_basedir: php && advanced.open_basedir,
      disable_access_log: advanced.disable_access_log,
      disable_error_log: advanced.disable_error_log,
      log_retention_days: advanced.log_retention_days,
      upstreams: groups,
      proxy_pass: site.site_type === 'proxy' ? upstream.trim() : undefined,
      deployment_target_key:
        upstream.trim() === spec.proxy_pass ? spec.deployment_target_key : undefined,
      rewrite_content: rewriteContent || undefined,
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
        skip_log: advanced.skip,
        reject_code: advanced.reject,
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
      cors: {
        expose_headers: advanced.expose.trim(),
        max_age: advanced.maxAge,
        enabled: corsOn,
        allow_origins: corsOrigins.trim(),
        allow_methods: corsMethods.trim(),
        allow_headers: corsHeaders.trim(),
        allow_credentials: corsCredentials,
        preflight: corsPreflight,
      },
      real_ip: {
        enabled: realIpOn,
        trusted: trustedRealIp,
        header: realIpHeader,
        custom_header: realIpHeader === 'custom' ? realIpCustomHeader.trim() : '',
        recursive: realIpRecursive,
      },
      ssl_policy: {
        ciphers: advanced.ciphers.trim(),
        ocsp: advanced.ocsp,
        preload: advanced.preload && hsts && hstsSub && address.spec.force_https,
        disable_http: advanced.disableHttp && address.tls.https && !address.spec.force_https,
        http2,
        http3,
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
      primary_domain: addressChanged ? address.primary : activeDomain,
      provider: site.provider,
      site_type: site.site_type,
      enabled: site.enabled,
      remark: site.remark,
      spec: nextSpec,
    };
    if (!review && (reviewOnly || settingsDirty || custom || !maintenanceReady)) {
      await requestReview(payload);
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
    await mutate(
      async () => {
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
        markSaved();
        toast.success(t('wb.savedWorkbench'));
      },
      upstream.trim() !== (spec.proxy_pass ?? '') ||
        (addressChanged && address.primary !== activeDomain),
    );
  }

  return { saveStructured, discard };
}
