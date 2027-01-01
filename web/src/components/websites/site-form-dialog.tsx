import { useId, useRef, useState } from 'react';
import { toast } from 'sonner';

import { CollapsibleSection, FormField, FormSection } from '@/components/common/form-section';
import { SiteChangeReview } from './site-change-review';
import { SiteRewriteSelect } from './site-rewrite-select';
import { boundNames } from './redirects';
import { SiteSaveResult } from './site-save-result';
import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import {
  DialogPresence,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { SiteTypeField, type SiteType } from './site-type-field';
import { SiteProxyField } from './site-proxy-field';
import { SiteStreamField } from './site-stream-field';
import { newStreamUpstream, streamNumberFields, validStreamNumber } from './site-stream';
import type { ProxyTarget } from './proxy-targets';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { SiteDeploymentField } from './site-deployment-field';
import { useProxyTargets } from './use-proxy-targets';
import { SiteSubsiteField } from './site-subsite-field';
import { useSiteDirectories } from './use-site-directories';
import { validIndexes, validRunDir, validUpstream } from './site-validation';
import { SiteCertificateFields } from './site-certificate-fields';
import { certificateLabels } from './certificate';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, ApiRequestError, errorMessage } from '@/lib/api';
import { useSiteAddress } from './use-site-address';
import { SiteDomainFields } from './site-domain-fields';
import { databaseRequest, type SiteDatabase } from './site-database';
import { SiteDatabaseFields } from './site-database-fields';
import { SiteDirectoryField, SiteEngineField, SiteRuntimeField } from './site-environment-fields';
import { useSiteEnvironment } from './use-site-environment';
import { GroupSelect } from './site-groups';
import type {
  ApplyResponse,
  CertItem,
  SiteGroup,
  SiteReview,
  StreamAlgorithm,
  StreamUpstream,
  Website,
} from './types';

interface SiteFormDialogProps {
  groups: SiteGroup[];
  newGroup: number;
  open: boolean;
  editing?: Website;
  sites: Website[];
  onEditSaved: (site: Website) => void;
  initialProxyPort?: number;
  initialProxyScheme?: 'http' | 'https';
  certs: CertItem[];
  elapsed: number;
  onClose: () => void;
  onSaved: () => Promise<void>;
}

export function SiteFormDialog(props: SiteFormDialogProps) {
  const formKey = props.editing
    ? `edit-${props.editing.id}`
    : props.initialProxyPort
      ? `proxy-${props.initialProxyScheme}-${props.initialProxyPort}`
      : 'new';
  return (
    <DialogPresence>
      {props.open && (
        <SiteFormDialogBody key={formKey} {...props} />
      )}
    </DialogPresence>
  );
}

function SiteFormDialogBody({
  groups,
  newGroup,
  editing,
  sites,
  onEditSaved,
  initialProxyPort,
  initialProxyScheme = 'http',
  certs,
  elapsed,
  onClose,
  onSaved,
}: SiteFormDialogProps) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const fieldId = useId();
  const submitButton = useRef<HTMLButtonElement>(null);
  // Rendering during input capture can restore a controlled input's old value
  // before its own onChange receives the first edit.
  const dirty = useRef(false);
  const spec = editing?.spec;

  const address = useSiteAddress(certs, elapsed, editing);
  const domain = address.primary;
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
  const db = databaseRequest(database, domain);
  const [result, setResult] = useState<ApplyResponse>();
  const [review, setReview] = useState<SiteReview>();
  const [saveError, setSaveError] = useState('');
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
  const environment = useSiteEnvironment(
    storedType === 'php',
    spec?.php,
    true,
    editing,
    spec?.fastcgi_pool,
    domain,
  );
  const { engines, php, pool } = environment;
  const [saving, setSaving] = useState(false);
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
    if (domainIssue) return t(domainIssue);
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
  const blocked = blockingReason();
  async function handleSubmit(reviewOnly = false) {
    if (saving || blocked || result) return;
    setSaveError('');
    setSaving(true);
    try {
      const primary = siteType === 'stream' ? streamName.trim() : domain;
      const payload = {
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
                : environment.newRoot,
          database: siteType === 'stream' ? undefined : db.database,
          ...(siteType === 'stream' ? {} : address.spec),
          ipv6: siteType === 'stream' ? undefined : ipv6 || address.requiresIpv6,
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
      if (editing && !review && (reviewOnly || editing.custom_config)) {
        setReview(await api.post<SiteReview>('/websites/review', payload));
        return;
      }
      const res = await api.post<ApplyResponse>('/websites', payload);
      // A failed first apply can still leave a persisted site. Never submit it as new again.
      if (!res.applied || res.database_created || res.firewall_errors?.length) {
        if (!res.applied)
          toast.error(res.apply_error ? errorMessage(res.apply_error) : t('web.applyError'));
        setResult(res);
        await onSaved();
        return;
      }
      toast.success(t('web.applySuccess'));
      onClose();
      await onSaved();
    } catch (err) {
      setReview(undefined);
      const message =
        editing && err instanceof ApiRequestError && err.status === 409
          ? t('siteReview.conflict')
          : t(reviewOnly ? 'siteReview.failed' : 'web.saveFailed') + ' · ' + errorMessage(err);
      setSaveError(message);
      toast.error(message);
      if (!reviewOnly) await onSaved();
    } finally {
      setSaving(false);
    }
  }

  if (result) {
    const saved = sites.find((site) => site.id === result.id);
    return (
      <SiteSaveResult
        domain={siteType === 'stream' ? streamName : domain}
        result={result}
        request={result.database_created ? db.create_database : undefined}
        onClose={onClose}
        loading={saving}
        reload={onSaved}
        edit={saved ? () => onEditSaved(saved) : undefined}
      />
    );
  }

  async function requestClose() {
    if (saving) return;
    if (review) {
      setReview(undefined);
      return;
    }
    if (dirty.current) {
      const ok = await confirm({
        title: t('fs.discard'),
        confirmText: t('common.confirm'),
        destructive: true,
      });
      if (!ok) return;
    }
    onClose();
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) void requestClose();
      }}
    >
      <DialogContent
        drawer
        className="sm:max-w-4xl"
        showCloseButton={!saving}
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle>{editing ? t('web.editSite') : t('web.addSite')}</DialogTitle>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-1 flex-col"
          onChangeCapture={() => {
            dirty.current = true;
          }}
          onSubmit={(event) => {
            event.preventDefault();
            submitButton.current?.click();
          }}
        >
          {review && (
            <DialogBody className="flex flex-col">
              <SiteChangeReview review={review} />
            </DialogBody>
          )}
          <DialogBody hidden={!!review}>
            <fieldset disabled={saving} className="min-w-0 space-y-4">
              <div className="space-y-3">
                {!editing && <SiteTypeField value={siteType} onChange={setSiteType} />}
                <SiteEngineField environment={environment} />
              </div>

              <FormSection>
                {siteType === 'stream' ? (
                  <SiteStreamField
                    name={streamName}
                    onNameChange={setStreamName}
                    ports={streamPorts}
                    onPortsChange={setStreamPorts}
                    udp={streamUdp}
                    onUdpChange={setStreamUdp}
                    ipv6={streamIpv6}
                    onIpv6Change={setStreamIpv6}
                    algorithm={streamAlgorithm}
                    onAlgorithmChange={setStreamAlgorithm}
                    upstreams={streamUpstreams}
                    onUpstreamsChange={setStreamUpstreams}
                    invalidPorts={badStreamPorts}
                    invalidUpstreams={badStreamUpstreams}
                  />
                ) : (
                  <SiteDomainFields
                    {...address.names}
                    showFirewall={!editing}
                    autoFocus
                    onBatchApply={() => {
                      dirty.current = true;
                    }}
                  />
                )}
                {siteType !== 'stream' && removedSource && (
                  <p role="alert" className="text-xs text-destructive">
                    {t('redir.removeSource')}
                  </p>
                )}
                {siteType === 'runtime' && !editing && (
                  <FormField label={t('web.typeRuntime')}>
                    <NativeSelect
                      aria-label={t('web.typeRuntime')}
                      value={projectMode ? 'project' : 'php'}
                      onChange={(event) => setProjectMode(event.target.value === 'project')}
                    >
                      <NativeSelectOption value="php">PHP-FPM</NativeSelectOption>
                      <NativeSelectOption value="project">
                        {t('runtime.projectHosting')}
                      </NativeSelectOption>
                    </NativeSelect>
                  </FormField>
                )}
                {siteType === 'runtime' && !projectSite && (
                  <SiteRuntimeField environment={environment} editing={editing} />
                )}
                {projectSite ? (
                  <SiteDeploymentField
                    options={targetOptions}
                    unavailable={targetUnavailable}
                    source="projects"
                    value={selectedProject?.key ?? ''}
                    onChange={setSelectedProject}
                  />
                ) : siteType === 'deployment' ? (
                  <SiteDeploymentField
                    options={targetOptions}
                    unavailable={targetUnavailable}
                    savedAddress={unchangedApp ? deploymentUrl : undefined}
                    value={deploymentTargetKey}
                    onChange={(target) => {
                      dirty.current = true;
                      setDeploymentTargetKey(target?.key ?? '');
                      setDeploymentUrl(target ? `${target.scheme}://127.0.0.1:${target.port}` : '');
                    }}
                  />
                ) : siteType === 'subsite' ? (
                  <SiteSubsiteField
                    directories={directories}
                    sites={sites}
                    parentId={subsiteParentId}
                    directory={subsiteDirectory}
                    onParentChange={setSubsiteParentId}
                    onDirectoryChange={setSubsiteDirectory}
                  />
                ) : siteType === 'proxy' ? (
                  <SiteProxyField
                    value={proxyPass}
                    fromContainer={!!initialProxyPort}
                    editing={editing}
                    onChange={(next) => {
                      dirty.current = true;
                      setProxyPass(next);
                    }}
                    invalid={badProxy}
                  />
                ) : siteType === 'stream' ? null : !editing ? (
                  <SiteDirectoryField environment={environment} domain={domain} />
                ) : (
                  <FormField label={t('siteLink.root')}>
                    <code className="block rounded-md border border-border/70 bg-card px-3 py-2 font-mono text-xs wrap-anywhere text-foreground">
                      {editing.spec?.root ||
                        editing.document_root ||
                        (environment.prefix ?? '') + domain}
                    </code>
                  </FormField>
                )}
                {!editing && siteType === 'proxy' && (
                  <SiteDirectoryField environment={environment} domain={domain} />
                )}
                {!editing && hasDocuments && (
                  <label className="flex items-center gap-2 text-sm">
                    <Switch checked={initializePages} onCheckedChange={setInitializePages} />
                    {t('web.initializePages')}
                  </label>
                )}
                {detaching && spec?.project && (
                  <p className="text-xs text-muted-foreground" role="status">
                    {t('project.detach', { name: spec.project.name })}
                  </p>
                )}
                <div
                  className={
                    !editing && groups.length > 0
                      ? 'grid items-start gap-4 sm:grid-cols-2'
                      : undefined
                  }
                >
                  {siteType !== 'stream' && (
                    <FormField
                      label={t('web.siteName')}
                      htmlFor={fieldId + '-name'}
                      error={longName ? t('web.siteNameLength') : undefined}
                      errorId={fieldId + '-name-error'}
                      extra={
                        name !== undefined ? (
                          <Button
                            type="button"
                            variant="link"
                            className="h-auto px-0 text-xs"
                            onClick={() => setName(undefined)}
                          >
                            {t('web.followDomain')}
                          </Button>
                        ) : undefined
                      }
                    >
                      <Input
                        id={fieldId + '-name'}
                        value={name ?? domain}
                        placeholder="example.com"
                        aria-invalid={longName}
                        aria-describedby={longName ? fieldId + '-name-error' : undefined}
                        onChange={(e) => setName(e.target.value)}
                        onBlur={() => {
                          if (!name?.trim()) setName(undefined);
                        }}
                      />
                    </FormField>
                  )}
                  {!editing && groups.length > 0 && (
                    <FormField label={t('siteGroup.title')}>
                      <GroupSelect groups={groups} value={group ?? newGroup} onChange={setGroup} />
                    </FormField>
                  )}
                </div>
                <FormField label={t('web.remark')} htmlFor={fieldId + '-remark'}>
                  <Textarea
                    rows={2}
                    className="min-h-16 resize-y"
                    id={fieldId + '-remark'}
                    value={remark}
                    maxLength={2000}
                    onChange={(e) => setRemark(e.target.value)}
                  />
                </FormField>
              </FormSection>

              {siteType !== 'stream' && (
                <FormSection>
                  <SiteDatabaseFields
                    draft={database}
                    domain={domain}
                    allowCreate={!editing && !!engines}
                    onChange={setDatabase}
                  />
                </FormSection>
              )}

              {siteType !== 'stream' && (
                <FormSection>
                  <div className="min-w-0 space-y-3">
                    <SiteCertificateFields {...address.tls} refresh={onSaved} />
                  </div>
                </FormSection>
              )}

              {siteType !== 'stream' && (
                <FormSection>
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0 space-y-1">
                      <p className="font-medium text-foreground">{t('web.ipv6')}</p>
                      <p className="text-xs text-muted-foreground wrap-anywhere">
                        {t('web.ipv6Hint')}
                      </p>
                    </div>
                    <Switch
                      aria-label={t('web.ipv6')}
                      checked={ipv6 || address.requiresIpv6}
                      disabled={address.requiresIpv6}
                      onCheckedChange={setIpv6}
                    />
                  </div>
                </FormSection>
              )}

              {hasDocuments && (
                <CollapsibleSection
                  title={t('apps.advanced')}
                  summary={
                    badRunDir || badIndexes ? (
                      <span className="text-destructive">
                        {t(badRunDir ? 'web.invalidRunDir' : 'web.invalidIndexes')}
                      </span>
                    ) : undefined
                  }
                  open={advanced}
                  onToggle={setAdvanced}
                >
                  <div className="grid min-w-0 items-start gap-4 sm:grid-cols-2">
                    <FormField
                      label={t('web.runDir')}
                      htmlFor={fieldId + '-rundir'}
                      error={badRunDir ? t('web.invalidRunDir') : undefined}
                      errorId={fieldId + '-dir-error'}
                    >
                      <Input
                        id={fieldId + '-rundir'}
                        placeholder={t('siteLink.root')}
                        value={runDir}
                        spellCheck={false}
                        aria-invalid={badRunDir}
                        aria-describedby={badRunDir ? fieldId + '-dir-error' : undefined}
                        onChange={(e) => setRunDir(e.target.value)}
                      />
                    </FormField>
                    <FormField
                      label={t('web.indexes')}
                      htmlFor={fieldId + '-indexes'}
                      error={badIndexes ? t('web.invalidIndexes') : undefined}
                      errorId={fieldId + '-index-error'}
                    >
                      <Input
                        id={fieldId + '-indexes'}
                        placeholder={
                          storedType === 'php' ? 'index.php index.html' : 'index.html index.htm'
                        }
                        value={indexes}
                        spellCheck={false}
                        aria-invalid={badIndexes}
                        aria-describedby={badIndexes ? fieldId + '-index-error' : undefined}
                        onChange={(e) => setDocumentOptions({ indexes: e.target.value })}
                      />
                    </FormField>
                  </div>
                  <SiteRewriteSelect
                    kind={storedType}
                    value={rewrite}
                    label={t('web.rewrite')}
                    onChange={(rewrite) => setDocumentOptions({ rewrite })}
                  />
                </CollapsibleSection>
              )}
            </fieldset>
          </DialogBody>
          <DialogFooter className="bg-muted/20">
            {blocked && !saving && (
              <p
                role="status"
                className="mr-auto min-w-0 flex-[1_1_12rem] text-xs text-muted-foreground wrap-anywhere"
              >
                {blocked}
              </p>
            )}
            {saveError && !blocked && (
              <p
                role="alert"
                className="max-h-24 w-full overflow-auto text-sm text-destructive wrap-anywhere"
              >
                {saveError}
              </p>
            )}
            <Button
              type="button"
              variant="outline"
              onClick={() => void requestClose()}
              disabled={saving}
            >
              {t(review ? 'siteReview.back' : 'common.cancel')}
            </Button>
            {editing && !review && !editing.custom_config && (
              <AsyncButton
                variant="outline"
                disabled={saving || !!blocked}
                onClick={() => handleSubmit(true)}
              >
                {t('siteReview.open')}
              </AsyncButton>
            )}
            <AsyncButton
              ref={submitButton}
              variant={review?.manual ? 'destructive' : 'default'}
              disabled={saving || !!blocked}
              confirm={
                (!editing?.custom_config || review) && siteType !== 'stream'
                  ? address.confirmStaging
                  : undefined
              }
              onClick={() => handleSubmit()}
            >
              {review
                ? t(review.manual ? 'siteReview.overwrite' : 'wb.saveAndApply')
                : editing?.custom_config
                  ? t('siteReview.open')
                  : editing
                    ? t('common.save')
                    : t('web.addSite')}
            </AsyncButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
