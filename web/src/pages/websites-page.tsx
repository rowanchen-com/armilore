import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Archive,
  ArrowSquareOut,
  Code as Code2,
  Copy,
  Plus,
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
import { StatusBadge } from '@/components/common/status-badge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { SiteToolbar } from '@/components/websites/batch/site-toolbar';
import { matchesCategory } from '@/components/websites/batch/operations';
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
import { SiteGroups } from '@/components/websites/site-groups';
import { SiteExpiry } from '@/components/websites/site-expiry';
import { SiteLogsDialog } from '@/components/websites/site-logs-dialog';
import { SiteWorkbenchDialog } from '@/components/websites/site-workbench-dialog';
import type {
  ApplyResponse,
  CertItem,
  SiteBusy,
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
  if (dates.status === 'expired' || dates.status === 'future' || dates.status === 'unknown')
    return <Badge variant="destructive">{t(certificateLabels[dates.status])}</Badge>;
  if (isStaging(cert)) return <Badge variant="secondary">{t('cert.staging')}</Badge>;
  if (
    site.custom_config ||
    !site.enabled ||
    site.apply_status !== 'applied' ||
    !site.certificate_fingerprint ||
    site.certificate_fingerprint !== cert.fingerprint
  )
    return (
      <Badge variant="outline" title={t('cert.reapply')}>
        {t('cert.unverified')}
      </Badge>
    );
  if (cert.source === 'self_signed')
    return <Badge variant="secondary">{t('cert.selfSigned')}</Badge>;
  if (dates.status === 'expiring') return <Badge variant="outline">{t('cert.expiring')}</Badge>;
  return (
    <span title={cert.name + ' · ' + formatTimestamp(cert.not_after)}>
      <ShieldCheck
        className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
        aria-label={t('web.cert') + ' · ' + t('web.applySuccess')}
      />
    </span>
  );
}

export function WebsitesPage() {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const confirm = useConfirm();
  const [params, setParams] = useSearchParams();
  const port = Number(params.get('proxyPort'));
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

  const [expirySite, setExpirySite] = useState<Website>();
  const [logSite, setLogSite] = useState<Website>();
  const [workbenchSite, setWorkbenchSite] = useState<Website>();
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [siteBusy, setSiteBusy] = useState<SiteBusy | null>(null);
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
    next.delete('batch');
    setParams(next, { replace: true });
  }

  const clones = useSiteClones(isAdmin && tab === 'sites', load);
  const running = isAdmin ? clones.running : [];
  const activity = isAdmin ? [...running, ...clones.issues] : [];
  const pending = new Set(running.map((task) => task.target));
  const search = filter.trim().toLowerCase();
  const filtering = !!search || category !== 'all' || groupFilter >= 0;
  const filtered = sites.filter(
    (site) =>
      !pending.has(site.primary_domain) &&
      (groupFilter < 0 || (site.group_id ?? 0) === groupFilter) &&
      matchesCategory(site, category) &&
      (!search ||
        [
          groupNames.get(site.group_id ?? 0) ?? '',
          site.primary_domain,
          site.name,
          site.spec?.project?.name || '',
          site.remark,
          site.spec?.database?.name || '',
          site.spec?.database?.profile || '',
          ...(site.spec?.aliases || []),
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
  const locked = siteBusy !== null || !!batches.running;

  function openSite(site?: Website) {
    setEditing(site);
    setSiteModalOpen(true);
  }

  async function handleApplySite({ id, revision }: Website) {
    if (!isAdmin || siteBusy) return;
    setSiteBusy({ id, action: 'apply' });
    try {
      const res = await api.post<ApplyResponse>(`/websites/${id}/apply?revision=${revision}`, {});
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

  async function handleToggleSite(
    { id, revision, primary_domain, spec }: Website,
    enabled: boolean,
  ) {
    if (!isAdmin || siteBusy) return;
    if (
      !enabled &&
      !(await confirm({
        title: t('maint.disable', { domain: primary_domain }),
        description: t('maint.disableHint'),
        destructive: true,
      }))
    )
      return;
    if (
      enabled &&
      spec?.maintenance?.enabled &&
      !(await confirm({
        title: t('maint.enter', { domain: primary_domain }),
        description: t('maint.summary'),
      }))
    )
      return;
    setSiteBusy({ id, action: 'toggle' });
    try {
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
    } catch (err) {
      toast.error(t('web.toggleFailed') + errorMessage(err));
    } finally {
      await load();
      setSiteBusy(null);
    }
  }

  async function handleDeleteSite(site: Website) {
    if (!isAdmin || siteBusy) return;
    if (
      !(await confirm({
        title: t('web.deleteTitle', { domain: site.primary_domain }),
        description: [t('web.deleteDesc'), t('bk.afterDeletion')].join(' '),
        confirmText: t('common.delete'),
        destructive: true,
        typeToConfirm: site.primary_domain,
      }))
    )
      return;
    setSiteBusy({ id: site.id, action: 'delete' });
    try {
      await api.delete(`/websites/${site.id}?revision=${site.revision}`);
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
          {isAdmin &&
            (tab === 'sites' ? (
              <Button disabled={locked} onClick={() => openSite()}>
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
              manageGroups={() => setManagingGroups(true)}
              reload={load}
              isAdmin={isAdmin}
              locked={locked}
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
                        disabled={locked || !page.rows.length || (selected >= 100 && !selectedHere)}
                        onChange={(e) => batches.selectPage(page.rows, e.currentTarget.checked)}
                      />
                    </TableHead>
                  )}
                  <TableHead>{t('web.domain')}</TableHead>
                  <TableHead>{t('web.engine')}</TableHead>
                  <TableHead>{t('web.type')}</TableHead>
                  <TableHead>{t('web.configStatus')}</TableHead>
                  <TableHead>{t('common.status')}</TableHead>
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
                      colSpan={isAdmin ? 7 : 6}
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
                    const busyHere = siteBusy !== null && siteBusy.id === s.id;
                    const applyingThis = busyHere && siteBusy.action === 'apply';
                    const togglingThis = busyHere && siteBusy.action === 'toggle';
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
                              disabled={locked || (!picked && selected >= 100)}
                              onChange={(e) => batches.select(s.id, e.currentTarget.checked)}
                            />
                          </TableCell>
                        )}
                        <TableCell className="font-medium tabular-nums">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <a
                              className="inline-flex max-w-64 items-center gap-1 font-medium text-foreground hover:text-primary hover:underline focus-visible:underline"
                              href={
                                (s.spec?.certificate_id ? 'https://' : 'http://') +
                                s.primary_domain +
                                '/'
                              }
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              <span className="min-w-0 wrap-anywhere">{s.primary_domain}</span>
                              <ArrowSquareOut className="size-3.5 shrink-0 text-muted-foreground" />
                            </a>
                            <CopyButton
                              variant="ghost"
                              size="icon-xs"
                              text={s.primary_domain}
                              label={t('common.copy') + ' · ' + s.primary_domain}
                            />
                            {isAdmin && s.site_type !== 'proxy' && (
                              <Button
                                size="xs"
                                variant="ghost"
                                className="gap-1 px-1.5 text-muted-foreground hover:text-foreground"
                                asChild
                              >
                                <Link
                                  to={
                                    '/backups?' +
                                    new URLSearchParams({ site: String(s.id), scope: 'website' })
                                  }
                                  aria-label={t('bk.backupSite', { domain: s.primary_domain })}
                                  title={t('bk.backupSite', { domain: s.primary_domain })}
                                >
                                  <Archive className="size-3.5" />
                                  {t('jobs.backup')} {s.backup_count ?? 0}
                                </Link>
                              </Button>
                            )}
                            {s.custom_config && (
                              <Badge variant="outline">{t('siteLink.manual')}</Badge>
                            )}
                            {s.spec?.certificate_id && (
                              <SiteCertificate
                                site={s}
                                cert={certById.get(s.spec.certificate_id)}
                                elapsed={elapsed ?? 0}
                              />
                            )}
                          </div>
                          {isAdmin && s.site_type !== 'proxy' && (
                            <Link
                              className="mt-1 block max-w-64 truncate text-xs font-normal text-primary hover:underline"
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
                            {t('web.managedEngine', { name: s.provider_name || s.provider })}
                          </Badge>
                          {s.site_type === 'php' && s.php_pool && (
                            <div className="mt-1 text-xs text-muted-foreground">
                              {t('web.phpPool')}: <code>{s.php_pool}</code>
                            </div>
                          )}
                        </TableCell>
                        <TableCell>
                          <Badge variant="secondary">
                            {s.site_type === 'php'
                              ? runtimeLabel(s.spec?.php, s.php_label)
                              : s.site_type === 'static'
                                ? t('web.typeStatic')
                                : t('web.typeProxy')}
                          </Badge>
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
                          <div className="flex max-w-[260px] flex-col items-start gap-1">
                            <StatusBadge
                              status={s.apply_status}
                              title={
                                s.apply_status === 'error'
                                  ? s.apply_error || undefined
                                  : s.config_path || undefined
                              }
                            />
                            {(isAdmin || s.expires_at > 0) && (
                              <button
                                type="button"
                                className="max-w-full break-all text-left text-xs text-muted-foreground enabled:hover:text-primary enabled:hover:underline data-[expired=true]:text-destructive"
                                disabled={!isAdmin || locked}
                                data-expired={expired}
                                onClick={() => setExpirySite(s)}
                              >
                                {s.expires_at > 0
                                  ? t('mon.siteDeadline', { date: formatTimestamp(s.expires_at) })
                                  : t('mon.setDeadline')}
                                {expired && ' · ' + t('status.expired')}
                              </button>
                            )}
                            {s.spec?.maintenance?.enabled && (
                              <Badge variant="warning">{t('maint.title')}</Badge>
                            )}
                            {s.apply_status === 'error' && s.apply_error && (
                              <span
                                className="max-h-16 max-w-[260px] overflow-hidden text-xs leading-snug break-all whitespace-pre-wrap text-destructive"
                                title={s.apply_error}
                              >
                                {s.apply_error}
                              </span>
                            )}
                            {s.apply_status === 'applied' && s.applied_at > 0 && (
                              <span className="text-xs leading-snug text-muted-foreground">
                                {t('web.appliedAt')} {formatTimestamp(s.applied_at)}
                              </span>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            <Switch
                              checked={s.enabled}
                              disabled={!isAdmin || locked}
                              aria-busy={togglingThis || undefined}
                              title={!isAdmin ? t('auth.adminRequired') : undefined}
                              aria-label={s.primary_domain}
                              onCheckedChange={(enabled) => void handleToggleSite(s, enabled)}
                            />
                            {togglingThis && <Spinner className="size-3.5 text-muted-foreground" />}
                          </div>
                        </TableCell>
                        <TableCell className="text-right">
                          {isAdmin ? (
                            <div className="inline-flex items-center justify-end gap-1">
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={locked}
                                onClick={() => openSite(s)}
                              >
                                {t('common.edit')}
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={locked}
                                onClick={() => setWorkbenchSite(s)}
                              >
                                <SlidersHorizontal />
                                {t('wb.btn')}
                              </Button>
                              <ActionMenu subject={s.primary_domain}>
                                <DropdownMenuItem onSelect={() => setLogSite(s)}>
                                  <Scroll />
                                  {t('web.logs')}
                                </DropdownMenuItem>
                                <DropdownMenuItem onSelect={() => void handlePreview(s.id)}>
                                  <Code2 />
                                  {t('web.preview')}
                                </DropdownMenuItem>
                                <DropdownMenuItem disabled={locked} onSelect={() => setCloning(s)}>
                                  <Copy />
                                  {t('clone.action')}
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  title={t('web.applyHint')}
                                  disabled={locked}
                                  onSelect={() => void handleApplySite(s)}
                                >
                                  <RefreshCw />
                                  {t('web.apply')}
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  disabled={locked}
                                  variant="destructive"
                                  onSelect={() => void handleDeleteSite(s)}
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
          editing={fromContainer ? undefined : editing}
          elapsed={elapsed ?? 0}
          initialProxyPort={fromContainer ? port : undefined}
          certs={certs}
          onClose={closeSite}
          onSaved={load}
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
