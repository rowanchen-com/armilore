import { useId, useState } from 'react';
import { domainValues } from '../domain-values';
import { pageCache } from '../page-cache';
import { trafficLimits } from '../site-traffic';
import { boundNames, redirectErrors } from '../redirects';
import { useSiteAddress } from '../use-site-address';
import type { CustomHeader, ProxyRule, RealIpConfig, SiteSpec } from '../types';
import type { WorkbenchProps } from './types';

// All drafts live for the lifetime of the dialog, even when their tab is unmounted.
export function useWorkbenchForm({ site, certs, elapsed, initialDefault }: WorkbenchProps) {
  const spec: SiteSpec = site.spec ?? { provider_install_id: 0 };
  const stream = site.site_type === 'stream';
  const address = useSiteAddress(certs, elapsed, site);
  const [ipv6, setIpv6] = useState(!!spec.ipv6);
  const [root, setRoot] = useState(site.document_root);
  const [runDir, setRunDir] = useState(spec.run_dir ?? '');
  const [indexes, setIndexes] = useState((spec.indexes ?? '').split(/\s+/).join('\n'));
  const [advanced, setAdvanced] = useState({
    autoindex: !!spec.autoindex,
    open_basedir: !!spec.open_basedir,
    disable_access_log: !!spec.disable_access_log,
    disable_error_log: !!spec.disable_error_log,
    log_retention_days: spec.log_retention_days ?? 0,
    expose: spec.cors?.expose_headers ?? '',
    maxAge: spec.cors?.max_age ?? 1728000,
    reject: spec.hotlink?.reject_code || 403,
    skip: !!spec.hotlink?.skip_log,
    ciphers: spec.ssl_policy?.ciphers ?? '',
    preload: !!spec.ssl_policy?.preload,
    ocsp: !!spec.ssl_policy?.ocsp,
    disableHttp: !!spec.ssl_policy?.disable_http,
  });
  const options = {
    advanced,
    change: (patch: Partial<typeof advanced>) => setAdvanced((prev) => ({ ...prev, ...patch })),
  };
  const [groups, setGroups] = useState(spec.upstreams ?? []);
  const [upstream, setUpstream] = useState(spec.proxy_pass ?? '');
  const [rewriteContent, setRewriteContent] = useState(spec.rewrite_content ?? '');
  const addressFields = JSON.stringify([
    address.names.rows,
    address.tls.certificate,
    address.tls.https,
    address.tls.redirect,
    address.tls.source,
  ]);
  const [savedAddress, setSavedAddress] = useState(addressFields);
  const [activeDomain, setActiveDomain] = useState(site.primary_domain);
  const [savedBindings, setSavedBindings] = useState<Partial<SiteSpec>>({});
  const addressChanged = addressFields !== savedAddress;
  const [rewrite, setRewrite] = useState(
    spec.rewrite || (site.site_type === 'static' ? 'spa' : 'none'),
  );
  const [defaultServer, setDefaultServer] = useState(
    initialDefault ?? Boolean(spec.default_server),
  );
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
  const bound = boundNames(address.primary, address.spec.aliases);
  const redirectIssues = redirectErrors(redirects, bound);
  const [limits, setLimits] = useState(() => trafficLimits(spec.rate_limit));
  const php = site.site_type === 'php';
  const [cache, setCache] = useState(() => pageCache(spec.page_cache));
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
  const securityId = useId();
  const [corsOn, setCorsOn] = useState(Boolean(spec.cors?.enabled));
  const [corsOrigins, setCorsOrigins] = useState(spec.cors?.allow_origins || '');
  const [corsMethods, setCorsMethods] = useState(spec.cors?.allow_methods || '');
  const [corsHeaders, setCorsHeaders] = useState(spec.cors?.allow_headers || '');
  const [corsCredentials, setCorsCredentials] = useState(Boolean(spec.cors?.allow_credentials));
  const [corsPreflight, setCorsPreflight] = useState(spec.cors?.preflight ?? true);
  const [realIpOn, setRealIpOn] = useState(Boolean(spec.real_ip?.enabled));
  const [realIpTrusted, setRealIpTrusted] = useState((spec.real_ip?.trusted ?? []).join('\n'));
  const [realIpHeader, setRealIpHeader] = useState<RealIpConfig['header']>(
    spec.real_ip?.header || 'X-Real-IP',
  );
  const [realIpCustomHeader, setRealIpCustomHeader] = useState(spec.real_ip?.custom_header ?? '');
  const [realIpRecursive, setRealIpRecursive] = useState(spec.real_ip?.recursive ?? true);

  const [http3, setHttp3] = useState(!!spec.ssl_policy?.http3);
  const [http2, setHttp2] = useState(spec.ssl_policy?.http2 ?? true);
  const [hsts, setHsts] = useState(Boolean(spec.ssl_policy?.hsts));
  const [hstsSub, setHstsSub] = useState(spec.ssl_policy?.hsts_subdomains ?? false);
  const [tlsProfile, setTlsProfile] = useState(spec.ssl_policy?.tls_profile ?? 'intermediate');

  const snapshot = (defaultSite: boolean) =>
    JSON.stringify([
      advanced,
      groups,
      addressFields,
      ipv6,
      root,
      runDir,
      indexes,
      upstream,
      rewriteContent,
      rewrite,
      defaultSite,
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
      http2,
      http3,
      hsts,
      hstsSub,
      tlsProfile,
    ]);
  const fields = snapshot(defaultServer);
  const [savedFields, setSavedFields] = useState(() => snapshot(Boolean(spec.default_server)));
  const settingsDirty = fields !== savedFields || !!authPass;

  function markSaved() {
    if (addressChanged) {
      setSavedAddress(addressFields);
      setActiveDomain(address.primary);
      setSavedBindings(address.spec);
    }
    setSavedFields(fields);
    setSavedMaintenance(maintenance);
    setAuthPass('');
    setAuthConfigured(authOn);
    setSavedPath(authPath.trim() || '/');
  }

  return {
    site,
    spec,
    stream,
    php,
    address,
    addressChanged,
    activeDomain,
    savedBindings,
    settingsDirty,
    maintenanceActive,
    maintenanceDirty,
    setSavedMaintenance,
    markSaved,
    savedPath,
    bound,
    redirects,
    redirectIssues,
    setRedirects,
    cache,
    setCache,
    domains: { address, ipv6, setIpv6 },
    options,
    tls: {
      ...options,
      address,
      http2,
      setHttp2,
      http3,
      setHttp3,
      hsts,
      setHsts,
      hstsSub,
      setHstsSub,
      tlsProfile,
      setTlsProfile,
    },
    general: {
      ...options,
      site,
      spec,
      maintenance,
      setMaintenance,
      root,
      setRoot,
      runDir,
      setRunDir,
      indexes,
      setIndexes,
      rewrite,
      setRewrite,
      rewriteContent,
      setRewriteContent,
      maxBody,
      setMaxBody,
      defaultServer,
      setDefaultServer,
    },
    proxy: { groups, setGroups, site, spec, upstream, setUpstream, proxyRules, setProxyRules },
    security: {
      ...options,
      securityId,
      corsOn,
      setCorsOn,
      corsOrigins,
      setCorsOrigins,
      corsMethods,
      setCorsMethods,
      corsHeaders,
      setCorsHeaders,
      corsCredentials,
      setCorsCredentials,
      corsPreflight,
      setCorsPreflight,
      realIpOn,
      setRealIpOn,
      realIpTrusted,
      setRealIpTrusted,
      realIpHeader,
      setRealIpHeader,
      realIpCustomHeader,
      setRealIpCustomHeader,
      realIpRecursive,
      setRealIpRecursive,
      hotlinkOn,
      setHotlinkOn,
      extensions,
      setExtensions,
      hotlinkAllowEmpty,
      setHotlinkAllowEmpty,
      hotlinkDomains,
      setHotlinkDomains,
      referers,
      authOn,
      setAuthOn,
      authPath,
      setAuthPath,
      authRealm,
      setAuthRealm,
      authUser,
      setAuthUser,
      authPass,
      setAuthPass,
      authConfigured,
      ipMode,
      setIpMode,
      ipEntries,
      setIpEntries,
      limits,
      setLimits,
      headers,
      setHeaders,
    },
  };
}

export type WorkbenchForm = ReturnType<typeof useWorkbenchForm>;
