import { parseBinding, siteEndpoints } from '@/components/websites/site-bindings';
import { siteName } from '@/components/websites/domain-values';
import { SiteAddresses, SiteFavorite } from '@/components/websites/site-addresses';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Archive,
  Code as Code2,
  Copy,
  PencilSimple,
  ArrowsClockwise as RefreshCw,
  Scroll,
  ShieldCheck,
  SlidersHorizontal,
  Trash as Trash2,
} from '@phosphor-icons/react';
import { Link, useSearchParams } from 'react-router';
import { toast } from 'sonner';

import { ActionMenu } from '@/components/common/action-menu';
import { CopyButton } from '@/components/common/copy-button';
import { TablePagination } from '@/components/common/table-pagination';
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu';
import { usePageRefresh } from '@/hooks/use-page-refresh';
import { useTablePage } from '@/hooks/use-table-page';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { SiteToolbar } from '@/components/websites/batch/site-toolbar';
import { matchesCategory } from '@/components/websites/batch/operations';
import { Spinner } from '@/components/ui/spinner';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  certificateLabels,
  describeCertificate,
  isStaging,
  useCertificateElapsed,
} from '@/components/websites/certificate';
import { AcmeTab } from '@/components/websites/acme-tab';
import { useSiteBatches } from '@/components/websites/batch/use-site-batches';
import { SiteBatchDialog } from '@/components/websites/batch/batch-dialog';
import { SiteBatchHistory } from '@/components/websites/batch/batch-history';
import { CertificatesTab } from '@/components/websites/certificates-tab';
import { SiteCloneRow } from '@/components/websites/site-clone-row';
import { useSiteClones } from '@/components/websites/use-site-clones';
import { SiteCloneDialog } from '@/components/websites/site-clone-dialog';
import { TaskLogDialog } from '@/components/tasks/task-log-dialog';
import { SiteFormDialog } from '@/components/websites/site-form-dialog';
import { SiteDetailDialog, type SiteDetail } from '@/components/websites/site-detail-dialog';
import { SiteGroups } from '@/components/websites/site-groups';
import { SiteExpiry } from '@/components/websites/site-expiry';
import { SiteLogsDialog } from '@/components/websites/site-logs-dialog';
import { SiteWorkbenchDialog } from '@/components/websites/site-workbench-dialog';
import { WebEngineControl } from '@/components/websites/web-engine-control';
import type {
  ApplyResponse,
  CertItem,
  SiteAction,
  SiteGroup,
  ToggleResponse,
  Website,
  WebsitesTab,
} from '@/components/websites/types';
import { useAuth } from '@/hooks/use-auth';
import { useConfirm } from '@/hooks/use-confirm';
import { instanceLink } from '@/lib/apps/instances';
import { profileDatabaseLink } from '@/lib/databases/profiles';
import { runtimeLabel } from '@/lib/apps/fastcgi';
import { useI18n } from '@/hooks/use-i18n';
import { api, apiRequest, errorMessage } from '@/lib/api';
import { getCachedResponse, setCachedResponse } from '@/lib/query-cache';
import { formatTimestamp } from '@/lib/format';

function SiteCertificate({
  site,
  cert,
  elapsed,
}: {
  site: Website;
  cert?: CertItem;
  elapsed: number;
}) {
  const { t } = useI18n();
  const dates = cert && describeCertificate(cert, elapsed);
  if (!cert || !dates) return <Badge variant="outline">{t('cert.unknown')}</Badge>;
  const unverified =
    site.custom_config ||
    !site.enabled ||
    site.apply_status !== 'applied' ||
    !site.certificate_fingerprint ||
    site.certificate_fingerprint !== cert.fingerprint;
  const failed = ['expired', 'future', 'unknown'].includes(dates.status);
  const variant = failed
    ? 'destructive'
    : dates.status === 'expiring'
      ? 'warning'
      : unverified || isStaging(cert) || cert.source === 'self_signed'
        ? 'secondary'
        : 'success';
  const title = [
    cert.name,
    formatTimestamp(cert.not_after),
    t(certificateLabels[dates.status]),
    unverified && t('cert.reapply'),
    isStaging(cert) && t('cert.staging'),
    cert.source === 'self_signed' && t('cert.selfSigned'),
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <Badge variant={variant} title={title}>
      {cert.not_after ? formatTimestamp(cert.not_after).slice(0, 10) : t('cert.unknown')}
    </Badge>
  );
}

export function WebsitesPage() {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const confirm = useConfirm();
  const [params, setParams] = useSearchParams();
  const port = Number(params.get('proxyPort'));
  const scheme = params.get('proxyScheme') === 'https' ? 'https' : 'http';
  const fromContainer = Number.isInteger(port) && port > 0 && port <= 65535;

  const requestedTab = params.get('tab');
  const tab: WebsitesTab =
    fromContainer || (isAdmin && params.has('batch'))
      ? 'sites'
      : requestedTab === 'certs' || (requestedTab === 'acme' && isAdmin)
        ? requestedTab
        : 'sites';
  const cachedSites = getCachedResponse<Website[]>('/websites');
  const cachedCerts = getCachedResponse<CertItem[]>('/certificates');
  const cachedGroups = getCachedResponse<SiteGroup[]>('/websites/groups');
  const hasWarmCache =
    cachedSites !== undefined && cachedCerts !== undefined && cachedGroups !== undefined;
  const [sites, setSites] = useState<Website[]>(() => cachedSites ?? []);
  const [certs, setCerts] = useState<CertItem[]>(() => cachedCerts ?? []);
  const [certsLoadedAt, setCertsLoadedAt] = useState(() => (hasWarmCache ? Date.now() : 0));
  const elapsed = useCertificateElapsed(certsLoadedAt);
  const certById = new Map(certs.map((c) => [c.id, c]));
  const domainQuery = params.get('domain') ?? '';
  const [searchDraft, setSearchDraft] = useState({ domainQuery, value: domainQuery });
  const filter = searchDraft.domainQuery === domainQuery ? searchDraft.value : domainQuery;
  const setFilter = (value: string) => setSearchDraft({ domainQuery, value });
  const [category, setCategory] = useState('all');
  const [groups, setGroups] = useState<SiteGroup[]>(() => cachedGroups ?? []);
  const [groupFilter, setGroupFilter] = useState(-1);
  const [managingGroups, setManagingGroups] = useState(false);
  const groupNames = new Map(groups.map((g) => [g.id, g.name]));
  const newGroup = groupFilter >= 0 ? groupFilter : (groups.find((g) => g.is_default)?.id ?? 0);

  const [siteModalOpen, setSiteModalOpen] = useState(false);
  const [cloning, setCloning] = useState<Website>();
  const [editing, setEditing] = useState<Website>();
  const [certModalOpen, setCertModalOpen] = useState(false);

  const [detail, setDetail] = useState<SiteDetail>();
  const [focusCertificate, setFocusCertificate] = useState(false);
  const [expirySite, setExpirySite] = useState<Website>();
  const [logSite, setLogSite] = useState<Website>();
  const [workbenchSite, setWorkbenchSite] = useState<Website>();
  const [previewText, setPreviewText] = useState<string | null>(null);
  const pendingActions = useRef(new Map<number, SiteAction>());
  const [busySites, setBusySites] = useState<ReadonlyMap<number, SiteAction>>(() => new Map());
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(() => !hasWarmCache);

  // A task may finish while an earlier list refresh is still in flight.
  const request = useRef<AbortController | null>(null);
  const cancelLoad = useCallback(() => request.current?.abort(), []);
  const load = useCallback(
    (silent = false) => {
      cancelLoad();
      if (!silent) setLoading(true);
      const controller = new AbortController();
      request.current = controller;
      const { signal } = controller;
      return Promise.all([
        apiRequest<Website[]>('/websites', { signal, silent }),
        apiRequest<CertItem[]>('/certificates', { signal, silent }),
        apiRequest<SiteGroup[]>('/websites/groups', { signal, silent }),
      ])
        .then(([sites, certs, groups]) => {
          if (signal.aborted) return;
          setCachedResponse('/websites', sites);
          setCachedResponse('/certificates', certs);
          setCachedResponse('/websites/groups', groups);
          setGroups(groups);
          setGroupFilter((prev) => (prev > 0 && !groups.some((g) => g.id === prev) ? -1 : prev));
          setSites(sites);
          setCerts(certs);
          setCertsLoadedAt(Date.now());
          setLoadError('');
        })
        .catch((error: unknown) => {
          if (!signal.aborted) {
            const message = errorMessage(error);
            setLoadError(message);
            if (!silent) toast.error(message);
          }
        })
        .finally(() => {
          if (!signal.aborted) setLoading(false);
        });
    },
    [cancelLoad],
  );
  useEffect(() => {
    let active = true;
    const warm =
      getCachedResponse<Website[]>('/websites') !== undefined &&
      getCachedResponse<CertItem[]>('/certificates') !== undefined &&
      getCachedResponse<SiteGroup[]>('/websites/groups') !== undefined;
    queueMicrotask(() => {
      if (active) void load(warm);
    });
    return () => {
      active = false;
      cancelLoad();
    };
  }, [load, cancelLoad]);

  const reloadSites = useCallback(() => load(false), [load]);
  usePageRefresh(reloadSites);
  function closeSite() {
    setSiteModalOpen(false);
    setEditing(undefined);
    if (!fromContainer) return;
    const next = new URLSearchParams(params);
    next.delete('proxyPort');
    next.delete('proxyScheme');
    next.delete('batch');
    setParams(next, { replace: true });
  }

  const clones = useSiteClones(isAdmin && tab === 'sites', load);
  const running = isAdmin ? clones.running : [];
  const activity = isAdmin ? [...running, ...clones.issues] : [];
  const pending = new Set(running.map((task) => task.target));
  const search = filter.trim().toLowerCase();
  const lookup = search && parseBinding(search);
  const hostname = lookup && siteName(lookup.domain);
  const searchPort =
    lookup && (/:\d+\/?$/.test(search) || /^https?:\/\//.test(search))
      ? Number(lookup.port)
      : undefined;
  const filtering = !!search || category !== 'all' || groupFilter >= 0;
  const filtered = sites.filter(
    (site) =>
      !pending.has(site.primary_domain) &&
      (groupFilter < 0 || (site.group_id ?? 0) === groupFilter) &&
      matchesCategory(site, category) &&
      (!search ||
        (hostname &&
          [site.primary_domain, ...(site.spec?.aliases ?? [])].includes(hostname) &&
          (searchPort === undefined ||
            siteEndpoints(site).targets.some((target) => target.port === searchPort))) ||
        [
          groupNames.get(site.group_id ?? 0) ?? '',
          site.primary_domain,
          site.name,
          site.spec?.project?.name || '',
          site.remark,
          site.spec?.database?.name || '',
          site.spec?.database?.profile || '',
          ...(site.spec?.stream_ports ?? []),
          ...(site.spec?.aliases || []),
          ...(site.spec?.bindings ?? []).map((binding) => binding.domain),
          ...(site.spec?.bindings ?? []).map((binding) => binding.port),
        ]
          .join(' ')
          .toLowerCase()
          .includes(search)),
  );

  const batches = useSiteBatches(isAdmin && tab === 'sites' && !fromContainer, filtered, load);
  const selected = batches.selected.length;
  const page = useTablePage(filtered);
  const selectedHere = page.rows.filter((site) => batches.picked.has(site.id)).length;
  function resetFilters() {
    batches.selectAll(false);
    setGroupFilter(-1);
    setCategory('all');
    setFilter('');
    page.first();
  }
  const selectionBusy = batches.selected.some((site) => busySites.has(site.id));

  function openSite(site?: Website) {
    setEditing(site);
    setSiteModalOpen(true);
  }

  async function runSiteAction(id: number, action: SiteAction, execute: () => Promise<void>) {
    const pending = pendingActions.current;
    if (!isAdmin || pending.has(id) || batches.busyIds.has(id)) return;
    pending.set(id, action);
    setBusySites(new Map(pending));
    try {
      await execute();
    } catch (err) {
      const failures = {
        apply: 'web.applyFailed',
        toggle: 'web.toggleFailed',
      } as const;
      toast.error(t(failures[action]) + errorMessage(err));
    } finally {
      await load(true);
      pending.delete(id);
      setBusySites(new Map(pending));
    }
  }

  function handleApplySite({ id, revision }: Website) {
    return runSiteAction(id, 'apply', async () => {
      const res = await api.post<ApplyResponse>(`/websites/${id}/apply?revision=${revision}`, {});
      if (res.applied) {
        toast.success(t('web.applySuccess'));
      } else {
        toast.error(t('web.applyFailed') + (res.apply_error || t('web.applyError')));
      }
    });
  }

  async function handleToggleSite(
    { id, revision, primary_domain, spec }: Website,
    enabled: boolean,
  ) {
    if (!isAdmin || busySites.has(id)) return;
    if (
      enabled &&
      spec?.maintenance?.enabled &&
      !(await confirm({
        title: t('maint.enter', { domain: primary_domain }),
        description: t('maint.summary'),
      }))
    )
      return;
    return runSiteAction(id, 'toggle', async () => {
      const res = await api.post<ToggleResponse>(`/websites/${id}/toggle?revision=${revision}`, {
        enabled,
      });
      if (res.apply_error) {
        toast.error(t('web.toggleApplyFailed') + res.apply_error);
      } else if (res.applied) {
        toast.success(t('web.applySuccess'));
      } else {
        toast.error(t('web.toggleApplyFailed') + t('web.applyError'));
      }
    });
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
        <CardHeader className="flex-wrap">
          <Tabs
            className="min-w-0"
            value={tab}
            onValueChange={(value) => {
              const next = new URLSearchParams(params);
              if (value === 'sites') next.delete('tab');
              else next.set('tab', value);
              next.delete('batch');
              setParams(next, { replace: true });
              if (tab === 'acme') void load();
            }}
          >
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
          {isAdmin && tab === 'certs' && (
            <Button onClick={() => setCertModalOpen(true)}>
              <ShieldCheck />
              {t('web.addCert')}
            </Button>
          )}
        </CardHeader>

        {loadError && tab !== 'sites' && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-xs text-destructive"
          >
            <span className="min-w-0 flex-1 break-words">{loadError}</span>
            <Button size="sm" variant="outline" onClick={() => void load()}>
              {t('common.refresh')}
            </Button>
          </div>
        )}

        {tab === 'sites' ? (
          <CardContent className="p-0">
            {isAdmin && <WebEngineControl />}
            <SiteToolbar
              onFilterChange={page.first}
              batches={batches}
              filter={filter}
              setFilter={setFilter}
              category={category}
              setCategory={setCategory}
              groups={groups}
              groupFilter={groupFilter}
              setGroupFilter={setGroupFilter}
              create={() => openSite()}
              manageGroups={() => setManagingGroups(true)}
              reload={load}
              isAdmin={isAdmin}
              locked={selectionBusy || !!batches.running}
            />
            {loadError && (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-xs text-destructive"
              >
                <span className="min-w-0 flex-1 break-words">{loadError}</span>
                <Button size="sm" variant="outline" onClick={() => void load()}>
                  {t('common.refresh')}
                </Button>
              </div>
            )}
            {clones.loadError && isAdmin && (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 px-3.5 py-2 text-xs text-destructive"
              >
                {clones.loadError}
                <Button size="sm" variant="outline" onClick={clones.refresh}>
                  {t('common.refresh')}
                </Button>
              </div>
            )}
            <Table>
              <TableHeader>
                <TableRow>
                  {isAdmin && (
                    <TableHead className="w-10">
                      <input
                        type="checkbox"
                        className="size-4 align-middle accent-primary"
                        aria-label={t('common.selectPage')}
                        title={t('common.selectPage')}
                        ref={(element) => {
                          if (element)
                            element.indeterminate =
                              selectedHere > 0 && selectedHere < page.rows.length;
                        }}
                        checked={selectedHere > 0 && selectedHere === page.rows.length}
                        disabled={!page.rows.length || (selected >= 100 && !selectedHere)}
                        onChange={(e) => batches.selectPage(page.rows, e.currentTarget.checked)}
                      />
                    </TableHead>
                  )}
                  <TableHead>{t('web.domain')}</TableHead>
                  <TableHead>{t('web.type')}</TableHead>
                  <TableHead>{t('web.directory')}</TableHead>
                  <TableHead>{t('common.status')}</TableHead>
                  <TableHead>{t('common.protocol')}</TableHead>
                  <TableHead>{t('web.siteExpiry')}</TableHead>
                  <TableHead>{t('web.certExpiry')}</TableHead>
                  <TableHead>{t('web.remark')}</TableHead>
                  <TableHead className="text-right">{t('common.actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {activity.map((task) => (
                  <SiteCloneRow
                    key={'clone-' + task.id}
                    task={task}
                    showLog={clones.showLog}
                    dismiss={clones.dismiss}
                  />
                ))}
                {filtered.length === 0 && !activity.length && !loadError ? (
                  <TableRow>
                    <TableCell
                      colSpan={isAdmin ? 10 : 9}
                      className="py-10 text-center text-muted-foreground"
                    >
                      {t(
                        loading
                          ? 'common.loading'
                          : filtering
                            ? 'common.noResults'
                            : 'common.empty',
                      )}
                      {!loading && filtering && (
                        <Button variant="link" onClick={resetFilters}>
                          {t('common.clearFilters')}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ) : (
                  page.rows.map((s) => {
                    const expired =
                      s.expires_at > 0 && s.expires_at <= s.server_time + (elapsed ?? 0);
                    const endpoint = siteEndpoints(s);
                    const stream = s.site_type === 'stream';
                    const directory =
                      ['static', 'php'].includes(s.site_type) ||
                      (s.site_type === 'proxy' && !!s.spec?.root);
                    const protocol = stream
                      ? s.spec?.stream_udp
                        ? 'UDP'
                        : 'TCP'
                      : s.spec?.certificate_id
                        ? 'HTTPS'
                        : 'HTTP';
                    const action = busySites.get(s.id);
                    const locked = !!action || batches.busyIds.has(s.id);
                    const applyingThis = action === 'apply';
                    const togglingThis = action === 'toggle';
                    const picked = batches.picked.has(s.id);
                    return (
                      <TableRow key={s.id} data-state={picked ? 'selected' : undefined}>
                        {isAdmin && (
                          <TableCell>
                            <input
                              type="checkbox"
                              className="size-4 align-middle accent-primary"
                              aria-label={s.primary_domain}
                              checked={picked}
                              disabled={!picked && selected >= 100}
                              onChange={(e) => batches.select(s.id, e.currentTarget.checked)}
                            />
                          </TableCell>
                        )}
                        <TableCell className="font-medium tabular-nums">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {isAdmin && <SiteFavorite site={s} reload={() => load(true)} />}
                            {stream || s.primary_domain.includes('*') ? (
                              <span className="max-w-64 wrap-anywhere">{s.primary_domain}</span>
                            ) : (
                              <a
                                className="max-w-64 truncate text-(--link) hover:underline"
                                href={endpoint.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                title={endpoint.url}
                              >
                                {s.primary_domain}
                              </a>
                            )}
                            <CopyButton
                              variant="ghost"
                              size="icon-xs"
                              text={s.primary_domain}
                              label={t('common.copy') + ' · ' + s.primary_domain}
                            />
                            {isAdmin && (
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                disabled={locked}
                                title={t('web.remark')}
                                aria-label={t('web.remark') + ' · ' + s.primary_domain}
                                onClick={() => setDetail({ site: s, action: 'remark' })}
                              >
                                <PencilSimple />
                              </Button>
                            )}
                            {!stream && <SiteAddresses site={s} endpoint={endpoint} />}
                            {s.custom_config && (
                              <Badge variant="outline">{t('siteLink.manual')}</Badge>
                            )}
                          </div>
                          {stream && (
                            <div
                              className="max-w-56 truncate text-xs text-muted-foreground"
                              title={s.spec?.stream_ports?.join(', ')}
                            >
                              {s.spec?.stream_ports?.join(', ')}
                            </div>
                          )}
                          {(s.group_id || s.name !== s.primary_domain) && (
                            <div className="mt-1 flex max-w-64 items-center gap-1.5 text-xs text-muted-foreground">
                              {s.group_id && (
                                <button
                                  type="button"
                                  className="max-w-36 cursor-pointer truncate rounded bg-muted px-1.5 py-0.5 hover:text-foreground"
                                  title={groupNames.get(s.group_id)}
                                  onClick={() => {
                                    batches.selectAll(false);
                                    page.first();
                                    setGroupFilter(s.group_id!);
                                  }}
                                >
                                  {groupNames.get(s.group_id) ?? '#' + s.group_id}
                                </button>
                              )}
                              {s.name !== s.primary_domain && (
                                <span className="truncate" title={s.name}>
                                  {s.name}
                                </span>
                              )}
                            </div>
                          )}
                        </TableCell>
                        <TableCell>
                          <Badge variant="secondary" title={s.provider_name || s.provider}>
                            {s.spec?.deployment_target_key
                              ? t('web.typeDeployment')
                              : s.spec?.subsite_parent_id
                                ? t('web.typeSubsite')
                                : s.spec?.project
                                  ? t('web.typeRuntime')
                                  : s.site_type === 'php'
                                    ? t('web.typeRuntime') +
                                      ' [' +
                                      runtimeLabel(s.spec?.php, s.php_label) +
                                      ']'
                                    : s.site_type === 'static'
                                      ? t('web.typeStatic')
                                      : s.site_type === 'stream'
                                        ? t('web.typeStream')
                                        : t('web.typeProxy')}
                          </Badge>
                          {s.php_pool && (
                            <div className="text-xs text-muted-foreground">
                              {t('web.phpPool')} · {s.php_pool}
                            </div>
                          )}
                          {isAdmin &&
                            s.site_type === 'php' &&
                            s.php_install_id &&
                            s.php_package && (
                              <Link
                                className="mt-1 block text-xs text-primary hover:underline"
                                to={instanceLink(s.php_package, s.php_install_id)}
                              >
                                {t('containers.openApp')}
                              </Link>
                            )}
                          {isAdmin && s.php_socket_ready === false && (
                            <Badge variant="warning">{t('siteLink.phpUnavailable')}</Badge>
                          )}
                          {isAdmin && s.spec?.project && (
                            <Link
                              className="mt-1 block max-w-52 truncate text-xs text-primary hover:underline"
                              to={
                                '/system?' +
                                new URLSearchParams({ tab: 'projects', project: s.spec.project.id })
                              }
                            >
                              {s.spec.project.name} · {s.spec.project.port}
                            </Link>
                          )}
                          {isAdmin && s.spec?.database && (
                            <div className="mt-1 flex items-center gap-1">
                              <Link
                                className="max-w-52 truncate text-xs text-primary hover:underline"
                                title={s.spec.database.profile + ' / ' + s.spec.database.name}
                                to={profileDatabaseLink(
                                  s.spec.database.profile,
                                  s.spec.database.name,
                                )}
                              >
                                {s.spec.database.profile} / {s.spec.database.name}
                              </Link>
                              <Button asChild size="icon-xs" variant="ghost">
                                <Link
                                  title={t('siteLink.backup')}
                                  aria-label={t('siteLink.backup') + ' · ' + s.spec.database.name}
                                  to={
                                    '/backups?' +
                                    new URLSearchParams({ site: String(s.id), scope: 'database' })
                                  }
                                >
                                  <Archive className="size-4" />
                                </Link>
                              </Button>
                            </div>
                          )}
                        </TableCell>
                        <TableCell>
                          {!directory ? (
                            '—'
                          ) : isAdmin ? (
                            <Link
                              className="block max-w-48 truncate font-mono text-xs text-(--link) hover:underline"
                              title={s.document_root}
                              to={'/files?path=' + encodeURIComponent(s.document_root)}
                            >
                              {s.document_root}
                            </Link>
                          ) : (
                            <span className="block max-w-48 truncate" title={s.document_root}>
                              {s.document_root}
                            </span>
                          )}
                        </TableCell>
                        <TableCell>
                          <button
                            type="button"
                            className="rounded-full enabled:cursor-pointer enabled:hover:ring-2 enabled:hover:ring-primary/30"
                            role="switch"
                            aria-checked={s.enabled}
                            aria-label={s.primary_domain}
                            title={
                              s.apply_error ||
                              (s.applied_at
                                ? t('web.appliedAt') + ' ' + formatTimestamp(s.applied_at)
                                : s.config_path)
                            }
                            disabled={!isAdmin || locked}
                            aria-busy={togglingThis}
                            onClick={() => void handleToggleSite(s, !s.enabled)}
                          >
                            <Badge
                              variant={
                                s.apply_status === 'error'
                                  ? 'destructive'
                                  : !s.enabled
                                    ? 'secondary'
                                    : s.spec?.maintenance?.enabled
                                      ? 'warning'
                                      : 'success'
                              }
                              dot={!togglingThis}
                            >
                              {togglingThis && <Spinner className="size-3.5" />}
                              {t(
                                s.apply_status === 'error'
                                  ? 'web.applyError'
                                  : !s.enabled
                                    ? 'common.disabled'
                                    : s.spec?.maintenance?.enabled
                                      ? 'maint.title'
                                      : 'common.enabled',
                              )}
                            </Badge>
                          </button>
                          {s.apply_status === 'error' && s.apply_error && (
                            <p
                              className="mt-1 max-w-48 truncate text-xs text-destructive"
                              title={s.apply_error}
                            >
                              {s.apply_error}
                            </p>
                          )}
                        </TableCell>
                        <TableCell>
                          <span title={stream ? s.spec?.stream_ports?.join(', ') : endpoint.ports}>
                            {protocol}
                          </span>
                        </TableCell>
                        <TableCell>
                          <button
                            type="button"
                            className="text-left text-sm tabular-nums enabled:cursor-pointer enabled:hover:text-primary enabled:hover:underline data-[expired=true]:text-destructive"
                            disabled={!isAdmin || locked}
                            data-expired={expired}
                            title={
                              s.expires_at ? formatTimestamp(s.expires_at) : t('mon.setDeadline')
                            }
                            onClick={() => setExpirySite(s)}
                          >
                            {s.expires_at > 0
                              ? formatTimestamp(s.expires_at).slice(0, 10)
                              : t('set.noExpiry')}
                          </button>
                        </TableCell>
                        <TableCell>
                          {stream ? (
                            '—'
                          ) : (
                            <button
                              type="button"
                              disabled={!isAdmin || locked}
                              className="rounded-full enabled:cursor-pointer enabled:hover:ring-2 enabled:hover:ring-primary/25"
                              aria-label={t('web.cert') + ' · ' + s.primary_domain}
                              onClick={() => {
                                setFocusCertificate(true);
                                setWorkbenchSite(s);
                              }}
                            >
                              {s.spec?.certificate_id ? (
                                <SiteCertificate
                                  site={s}
                                  cert={certById.get(s.spec.certificate_id)}
                                  elapsed={elapsed ?? 0}
                                />
                              ) : (
                                <Badge variant="outline">{t('web.noCert')}</Badge>
                              )}
                            </button>
                          )}
                        </TableCell>
                        <TableCell>
                          <button
                            type="button"
                            disabled={!isAdmin || locked}
                            title={s.remark}
                            aria-label={t('web.remark') + ' · ' + s.primary_domain}
                            className="block max-w-44 truncate text-left enabled:cursor-pointer enabled:hover:text-primary enabled:hover:underline"
                            onClick={() => setDetail({ site: s, action: 'remark' })}
                          >
                            {s.remark || '—'}
                          </button>
                        </TableCell>
                        <TableCell className="text-right">
                          {isAdmin ? (
                            <div className="inline-flex items-center justify-end gap-1">
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={locked}
                                onClick={() => {
                                  setFocusCertificate(false);
                                  setWorkbenchSite(s);
                                }}
                              >
                                <SlidersHorizontal />
                                {t('web.engineConfigure')}
                              </Button>
                              <ActionMenu subject={s.primary_domain}>
                                <DropdownMenuItem disabled={locked} onSelect={() => openSite(s)}>
                                  <PencilSimple />
                                  {t('web.editSite')}
                                </DropdownMenuItem>
                                {['static', 'php'].includes(s.site_type) && (
                                  <DropdownMenuItem asChild>
                                    <Link
                                      to={
                                        '/backups?' +
                                        new URLSearchParams({
                                          site: String(s.id),
                                          scope: 'website',
                                        })
                                      }
                                    >
                                      <Archive />
                                      {t('jobs.backup')} ({s.backup_count ?? 0})
                                    </Link>
                                  </DropdownMenuItem>
                                )}
                                <DropdownMenuItem onSelect={() => setLogSite(s)}>
                                  <Scroll />
                                  {t('web.logs')}
                                </DropdownMenuItem>
                                <DropdownMenuItem onSelect={() => void handlePreview(s.id)}>
                                  <Code2 />
                                  {t('web.preview')}
                                </DropdownMenuItem>
                                {!stream && (
                                  <DropdownMenuItem
                                    disabled={locked}
                                    onSelect={() => setCloning(s)}
                                  >
                                    <Copy />
                                    {t('clone.action')}
                                  </DropdownMenuItem>
                                )}
                                <DropdownMenuItem
                                  title={t('web.applyHint')}
                                  disabled={locked}
                                  onSelect={() => void handleApplySite(s)}
                                >
                                  <RefreshCw />
                                  {t('sysx.serviceReload')}
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  disabled={locked}
                                  variant="destructive"
                                  onSelect={() => setDetail({ site: s, action: 'delete' })}
                                >
                                  <Trash2 />
                                  {t('common.delete')}
                                </DropdownMenuItem>
                              </ActionMenu>
                              {applyingThis && (
                                <Spinner aria-label={t('web.applying')} className="size-4" />
                              )}
                            </div>
                          ) : !s.custom_config ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => void handlePreview(s.id)}
                            >
                              {t('web.preview')}
                            </Button>
                          ) : (
                            '—'
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
            {page.pagination && !loadError && <TablePagination {...page.pagination} />}
          </CardContent>
        ) : tab === 'certs' ? (
          <CertificatesTab
            certs={certs}
            elapsed={elapsed}
            isAdmin={isAdmin}
            certModalOpen={certModalOpen}
            onCertModalChange={setCertModalOpen}
            onReload={load}
          />
        ) : (
          <AcmeTab sites={sites} isAdmin={isAdmin} onCertificatesChanged={load} />
        )}
      </Card>

      {isAdmin && (
        <SiteFormDialog
          open={siteModalOpen || fromContainer}
          groups={groups}
          newGroup={newGroup}
          editing={editing}
          sites={sites}
          onEditSaved={openSite}
          elapsed={elapsed ?? 0}
          initialProxyPort={fromContainer && !editing ? port : undefined}
          initialProxyScheme={fromContainer && !editing ? scheme : undefined}
          certs={certs}
          onClose={closeSite}
          onSaved={load}
        />
      )}

      {isAdmin && detail && (
        <SiteDetailDialog
          detail={detail}
          close={() => setDetail(undefined)}
          reload={() => load(true)}
        />
      )}
      {isAdmin && managingGroups && (
        <SiteGroups groups={groups} reload={load} onClose={() => setManagingGroups(false)} />
      )}
      {isAdmin && batches.draft && (
        <SiteBatchDialog
          sites={batches.draft}
          groups={groups}
          newGroup={newGroup}
          onSelect={batches.setDraft}
          certs={certs}
          elapsed={elapsed ?? 0}
          onClose={() => batches.setDraft(undefined)}
          onSubmitted={batches.submitted}
        />
      )}
      {isAdmin && expirySite && (
        <SiteExpiry site={expirySite} close={() => setExpirySite(undefined)} reload={load} />
      )}
      {isAdmin && batches.history && <SiteBatchHistory batches={batches} groupNames={groupNames} />}
      {cloning && isAdmin && (
        <SiteCloneDialog
          source={cloning}
          certs={certs}
          refresh={reloadSites}
          elapsed={elapsed ?? 0}
          onClose={() => setCloning(undefined)}
          onQueued={(task) => {
            setCloning(undefined);
            clones.onQueued(task);
          }}
        />
      )}
      {isAdmin && (
        <TaskLogDialog
          taskId={clones.log}
          title={t('clone.title')}
          onClose={() => clones.showLog(null)}
          onCompleted={clones.onCompleted}
        />
      )}
      {logSite && isAdmin && (
        <SiteLogsDialog site={logSite} onClose={() => setLogSite(undefined)} />
      )}

      {workbenchSite && isAdmin && (
        <SiteWorkbenchDialog
          site={workbenchSite}
          certs={certs}
          elapsed={elapsed ?? 0}
          initialTls={focusCertificate}
          edit={() => {
            setWorkbenchSite(undefined);
            openSite(workbenchSite);
          }}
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
