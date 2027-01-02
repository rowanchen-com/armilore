import { useState } from 'react';
import { useI18n } from '@/hooks/use-i18n';
import { certificateLabels } from '@/components/certificates/certificate';
import type { ProxyTarget } from './proxy-targets';
import { boundNames } from './redirects';
import { databaseRequest, type SiteDatabase } from './site-database';
import { newStreamUpstream, streamNumberFields, validStreamNumber } from './site-stream';
import type { SiteType } from './site-type-field';
import { validIndexes, validRunDir, validUpstream } from './site-validation';
import type { CertItem, SiteReview, StreamAlgorithm, StreamUpstream, Website } from './types';
import { useProxyTargets } from './use-proxy-targets';
import { useSiteAddress } from './use-site-address';
import { useSiteDirectories } from './use-site-directories';
import { useSiteEnvironment } from './use-site-environment';

export interface SiteFormOptions {
  newGroup: number;
  editing?: Website;
  sites: Website[];
  initialProxyPort?: number;
  initialProxyScheme?: 'http' | 'https';
  certs: CertItem[];
  elapsed: number;
}

export function useSiteForm({
  newGroup,
  editing,
  sites,
  initialProxyPort,
  initialProxyScheme = 'http',
  certs,
  elapsed,
}: SiteFormOptions) {
  const { t } = useI18n();
  const spec = editing?.spec;

  const [name, setName] = useState<string | undefined>(
    editing && editing.name !== editing.primary_domain ? editing.name : undefined,
  );
  const [group, setGroup] = useState<number>();
  const [remark, setRemark] = useState(editing?.remark || '');
  const [runDir, setRunDir] = useState(spec?.run_dir || '');
  const [advanced, setAdvanced] = useState(!!editing);
  const [ipv6, setIpv6] = useState(Boolean(spec?.ipv6));
  const [documents, setDocuments] = useState<Record<string, { indexes: string; rewrite: string }>>(
    () =>
      editing
        ? {
            [editing.site_type]: {
              indexes: spec?.indexes || '',
              rewrite: spec?.rewrite || (editing.site_type === 'static' ? 'spa' : 'none'),
            },
          }
        : {},
  );
  const [database, setDatabase] = useState<SiteDatabase>(
    spec?.database ? { mode: 'existing', ...spec.database } : null,
  );
  const [siteType, setSiteType] = useState<SiteType>(
    editing?.spec?.deployment_target_key
      ? 'deployment'
      : editing?.spec?.subsite_parent_id
        ? 'subsite'
        : editing?.site_type === 'php'
          ? 'runtime'
          : (editing?.site_type as SiteType) || (initialProxyPort ? 'proxy' : 'static'),
  );
  const [projectMode, setProjectMode] = useState(false);
  const [selectedProject, setSelectedProject] = useState<ProxyTarget>();
  const projectSite = siteType === 'runtime' && projectMode;
  const [initializePages, setInitializePages] = useState(true);
  const storedType =
    siteType === 'deployment' || projectSite
      ? 'proxy'
      : siteType === 'runtime'
        ? 'php'
        : siteType === 'subsite'
          ? (editing?.site_type ?? 'static')
          : siteType;
  const environment = useSiteEnvironment(
    storedType === 'php',
    spec?.php,
    true,
    editing,
    spec?.fastcgi_pool,
  );
  const address = useSiteAddress(certs, elapsed, editing, environment.selectedEngine);
  const domain = address.primary;
  const db = databaseRequest(database, domain);
  const [streamName, setStreamName] = useState(
    editing?.site_type === 'stream' ? editing.primary_domain : '',
  );
  const [streamPorts, setStreamPorts] = useState(editing?.spec?.stream_ports?.join(', ') || '');
  const [streamUdp, setStreamUdp] = useState(Boolean(editing?.spec?.stream_udp));
  const [streamIpv6, setStreamIpv6] = useState(Boolean(editing?.spec?.stream_ipv6));
  const [streamAlgorithm, setStreamAlgorithm] = useState<StreamAlgorithm>(
    editing?.spec?.stream_algorithm || 'default',
  );
  const [streamUpstreams, setStreamUpstreams] = useState<StreamUpstream[]>(() =>
    spec?.stream_upstreams?.length ? spec.stream_upstreams : [newStreamUpstream()],
  );
  const [deploymentTargetKey, setDeploymentTargetKey] = useState(
    editing?.spec?.deployment_target_key || '',
  );
  const [subsiteParentId, setSubsiteParentId] = useState<number | undefined>(
    editing?.spec?.subsite_parent_id,
  );
  const [subsiteDirectory, setSubsiteDirectory] = useState(editing?.spec?.subsite_directory || '');
  const directories = useSiteDirectories(
    siteType === 'subsite' ? subsiteParentId : undefined,
    subsiteDirectory,
  );
  const targetSource = projectSite ? 'projects' : siteType === 'deployment' ? 'apps' : false;
  const targetOptions = useProxyTargets(targetSource);
  const candidates = targetSource && targetOptions.groups[targetSource];
  const selectedKey = projectSite ? selectedProject?.key : deploymentTargetKey;
  const siteName = siteType === 'stream' ? streamName.trim() : name?.trim() || domain;
  const longName = Array.from(siteName).length > 100;
  const parsedStreamPorts = streamPorts
    .split(',')
    .map((value) => (/^\d+$/.test(value.trim()) ? Number(value) : Number.NaN));
  const badStreamPorts =
    siteType === 'stream' &&
    (parsedStreamPorts.length === 0 ||
      parsedStreamPorts.length > 64 ||
      parsedStreamPorts.some((port) => !Number.isInteger(port) || port < 1 || port > 65535) ||
      new Set(parsedStreamPorts).size !== parsedStreamPorts.length);
  const badStreamUpstreams =
    siteType === 'stream' &&
    (!streamUpstreams.some((node) => node.strategy === 'primary') ||
      (streamAlgorithm === 'ip_hash' &&
        streamUpstreams.some((node) => node.strategy === 'backup')) ||
      streamUpstreams.some(
        (item) =>
          !/^\[?[A-Za-z0-9_.:-]+\]?:\d+$/.test(item.server.trim()) ||
          streamNumberFields.some((field) => !validStreamNumber(item[field.key], field)),
      ));
  const { indexes, rewrite } = documents[storedType] ?? { indexes: '', rewrite: 'none' };
  function setDocumentOptions(patch: Partial<{ indexes: string; rewrite: string }>) {
    setDocuments((current) => ({ ...current, [storedType]: { indexes, rewrite, ...patch } }));
  }
  const [deploymentUrl, setDeploymentUrl] = useState(
    spec?.deployment_target_key ? (spec.proxy_pass ?? '') : '',
  );
  const [manualProxy, setProxyPass] = useState(
    spec?.proxy_pass ??
      (initialProxyPort ? `${initialProxyScheme}://127.0.0.1:${initialProxyPort}` : ''),
  );
  const proxyPass = siteType === 'deployment' ? deploymentUrl : manualProxy;
  const unchangedApp =
    !!spec?.deployment_target_key &&
    deploymentTargetKey === spec.deployment_target_key &&
    deploymentUrl === spec.proxy_pass;
  const targetUnavailable = !!(
    selectedKey &&
    candidates &&
    !candidates.error &&
    !candidates.targets.some(
      (item) =>
        item.key === selectedKey &&
        (projectSite
          ? item.revision === selectedProject?.revision
          : item.scheme + '://127.0.0.1:' + item.port === deploymentUrl),
    )
  );
  const detaching =
    spec?.project && (storedType !== 'proxy' || proxyPass.trim() !== spec.proxy_pass);
  const bound = boundNames(domain, address.spec.aliases);
  const removedSource = spec?.redirects?.some(
    (rule) =>
      rule.enabled && rule.kind === 'domain' && rule.domains.some((host) => !bound.includes(host)),
  );
  const { engines, php, pool } = environment;
  const missingPhp =
    siteType === 'runtime' &&
    !projectSite &&
    (!php ||
      (!(
        (editing?.enabled === false || spec?.maintenance?.enabled) &&
        php === spec?.php &&
        pool === (spec.fastcgi_pool ?? '')
      ) &&
        !environment.runtimeReady));
  const hasDocuments = siteType === 'static' || (siteType === 'runtime' && !projectSite);
  const badRunDir = hasDocuments && !validRunDir(runDir.trim());
  const badIndexes = hasDocuments && !validIndexes(indexes.trim());
  const emptyProxy =
    ['proxy', 'deployment'].includes(siteType) && !proxyPass.trim().replace(/^https?:\/\//, '');
  const badProxy =
    ['proxy', 'deployment'].includes(siteType) && !emptyProxy && !validUpstream(proxyPass.trim());
  const parent = subsiteParentId ? sites.find((site) => site.id === subsiteParentId) : undefined;
  const subsitePath = subsiteDirectory.trim().replace(/^\/+|\/+$/g, '');
  const subsiteRoot =
    parent &&
    subsitePath &&
    !subsitePath
      .split('/')
      .some((part) => !part || part === '.' || part === '..' || part.includes('\\'))
      ? parent.document_root.replace(/\/+$/, '') + '/' + subsitePath
      : undefined;

  function blockingReason() {
    if (!environment.engineReady()) {
      if (environment.error) return environment.error;
      if (environment.engineLoading || !engines) return t('common.loading');
      return t(environment.engineIssue());
    }
    if (siteType === 'stream') {
      if (!streamName.trim()) return t('apps.requiredFields', { fields: t('web.streamName') });
      if (streamName.trim().length > 100) return t('web.siteNameLength');
      if (badStreamPorts) return t('web.invalidStreamPorts');
      if (badStreamUpstreams) return t('web.invalidStreamUpstreams');
      return '';
    }
    if (
      (siteType === 'subsite' && directories.unavailable) ||
      (targetUnavailable && (projectSite || !unchangedApp))
    )
      return t('web.targetUnavailable');
    if (projectSite && !selectedProject?.revision)
      return t('apps.requiredFields', { fields: t('runtime.projectHosting') });
    if (siteType === 'deployment' && !deploymentTargetKey)
      return t('apps.requiredFields', { fields: t('web.deploymentApp') });
    if (siteType === 'subsite' && (!subsiteRoot || !subsiteParentId))
      return t('apps.requiredFields', { fields: t('web.subsiteDirectory') });
    const domainIssue = address.names.issues.find((issue) => !!issue);
    if (domainIssue) return t(domainIssue, address.names.ports);
    if (!domain) return t('apps.requiredFields', { fields: t('web.domain') });
    if (removedSource) return t('redir.removeSource');
    if (missingPhp) {
      if (environment.runtimeLoading) return t('common.loading');
      if (!environment.runtimeOptions.length) return t('web.noRuntime');
      return t('apps.requiredFields', { fields: t(pool || php ? 'web.phpPool' : 'web.runtime') });
    }
    if (emptyProxy) return t('apps.requiredFields', { fields: t('web.upstream') });
    if (badProxy) return t('web.invalidUpstream');
    if ((hasDocuments || siteType === 'proxy') && !editing && !environment.validDirectory)
      return t('siteLink.rootRule');
    if (longName) return t('web.siteNameLength');
    if (!db.valid) return t('apps.requiredFields', { fields: t('nav.databases') });
    const { certificateBlocked, current } = address.tls.selection;
    if (certificateBlocked) {
      if (!address.tls.certificate) return t('apps.requiredFields', { fields: t('web.cert') });
      if (!current && address.tls.certificate === 'auto') return t('web.noMatchingCertificate');
      const reason = current?.missing.length
        ? 'cert.mismatch'
        : certificateLabels[current?.status ?? 'unknown'];
      return t('web.cert') + ' · ' + t(reason);
    }
    if (!address.valid) return t('web.aliasLimit');
    if (badRunDir) return t('web.invalidRunDir');
    if (badIndexes) return t('web.invalidIndexes');
    return '';
  }

  function buildPayload(review?: SiteReview) {
    const primary = siteType === 'stream' ? streamName.trim() : domain;
    return {
      id: editing?.id,
      group_id: editing ? undefined : (group ?? newGroup),
      revision: editing?.revision,
      regenerate: review?.manual ?? false,
      plan_revision: review?.plan.revision,
      config_revision: review?.config_revision,
      name: siteName,
      remark,
      primary_domain: primary,
      provider: editing?.provider ?? environment.engine?.package,
      provider_install_id: environment.engine?.install_id,
      site_type: storedType,
      enabled: editing?.enabled ?? true,
      initialize_pages: hasDocuments && initializePages,
      project:
        projectSite && selectedProject
          ? { name: selectedProject.name, revision: selectedProject.revision }
          : undefined,
      create_database: siteType === 'stream' ? undefined : db.create_database,
      open_ports:
        siteType !== 'stream' && !editing && address.openPorts.length
          ? address.openPorts
          : undefined,
      spec: {
        ...editing?.spec,
        root: editing
          ? editing.spec?.root
          : siteType === 'deployment' || projectSite || siteType === 'stream'
            ? undefined
            : siteType === 'subsite'
              ? subsiteRoot
              : environment.siteDirectory(domain).newRoot,
        database: siteType === 'stream' ? undefined : db.database,
        ...(siteType === 'stream' ? {} : address.spec),
        ipv6: siteType === 'stream' ? undefined : address.ipv6(ipv6),
        proxy_pass: ['proxy', 'deployment'].includes(siteType) ? proxyPass.trim() : undefined,
        deployment_target_key: siteType === 'deployment' ? deploymentTargetKey : undefined,
        subsite_parent_id: siteType === 'subsite' ? subsiteParentId : undefined,
        subsite_directory: siteType === 'subsite' ? subsitePath : undefined,
        run_dir: hasDocuments || siteType === 'subsite' ? runDir.trim() : '',
        indexes: hasDocuments || siteType === 'subsite' ? indexes.trim() : '',
        rewrite_content: spec?.rewrite === rewrite ? spec.rewrite_content : undefined,
        rewrite: hasDocuments || siteType === 'subsite' ? rewrite : 'none',
        php: siteType === 'subsite' ? spec?.php : storedType === 'php' ? php : '',
        fastcgi_pool:
          siteType === 'subsite'
            ? spec?.fastcgi_pool
            : storedType === 'php'
              ? pool || undefined
              : undefined,
        stream_ports: siteType === 'stream' ? parsedStreamPorts : undefined,
        stream_udp: siteType === 'stream' ? streamUdp : undefined,
        stream_ipv6: siteType === 'stream' ? streamIpv6 : undefined,
        stream_algorithm: siteType === 'stream' ? streamAlgorithm : undefined,
        stream_upstreams: siteType === 'stream' ? streamUpstreams : undefined,
      },
    };
  }

  return {
    blocked: blockingReason(),
    buildPayload,
    domain: siteType === 'stream' ? streamName : domain,
    databaseRequest: db.create_database,
    fields: {
      editing,
      siteType,
      setSiteType,
      environment,
      address,
      domain,
      removedSource,
      stream: {
        name: streamName,
        onNameChange: setStreamName,
        ports: streamPorts,
        onPortsChange: setStreamPorts,
        udp: streamUdp,
        onUdpChange: setStreamUdp,
        ipv6: streamIpv6,
        onIpv6Change: setStreamIpv6,
        algorithm: streamAlgorithm,
        onAlgorithmChange: setStreamAlgorithm,
        upstreams: streamUpstreams,
        onUpstreamsChange: setStreamUpstreams,
        invalidPorts: badStreamPorts,
        invalidUpstreams: badStreamUpstreams,
      },
      runtime: { projectMode, setProjectMode, projectSite, selectedProject, setSelectedProject },
      deployment: {
        targetOptions,
        targetUnavailable,
        unchangedApp,
        deploymentUrl,
        deploymentTargetKey,
        setDeploymentTargetKey,
        setDeploymentUrl,
      },
      subsite: {
        directories,
        sites,
        parentId: subsiteParentId,
        directory: subsiteDirectory,
        onParentChange: setSubsiteParentId,
        onDirectoryChange: setSubsiteDirectory,
      },
      proxy: { proxyPass, fromContainer: !!initialProxyPort, setProxyPass, badProxy, detaching },
      identity: { name, setName, longName, group: group ?? newGroup, setGroup, remark, setRemark },
      database,
      setDatabase,
      ipv6,
      setIpv6,
      hasDocuments,
      initializePages,
      setInitializePages,
      documents: {
        advanced,
        setAdvanced,
        storedType,
        runDir,
        setRunDir,
        badRunDir,
        indexes,
        badIndexes,
        rewrite,
        setDocumentOptions,
      },
    },
  };
}
