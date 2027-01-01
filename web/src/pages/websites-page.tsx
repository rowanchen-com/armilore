import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import {
  DialogPresence,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { SiteToolbar } from '@/components/websites/batch/site-toolbar';
import { matchesCategory } from '@/components/websites/batch/operations';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useCertificateElapsed } from '@/components/websites/certificate';
import { useSiteBatches } from '@/components/websites/batch/use-site-batches';
import { SiteBatchDialog } from '@/components/websites/batch/batch-dialog';
import { SiteBatchHistory } from '@/components/websites/batch/batch-history';
import { CertificatesTab } from '@/components/websites/certificates-tab';
import { useSiteClones } from '@/components/websites/use-site-clones';
import { SiteCloneDialog } from '@/components/websites/site-clone-dialog';
import { TaskLogDialog } from '@/components/tasks/task-log-dialog';
import { SiteFormDialog } from '@/components/websites/site-form-dialog';
import { SiteDetailDialog, type SiteDetail } from '@/components/websites/site-detail-dialog';
import { SiteGroups } from '@/components/websites/site-groups';
import { SiteExpiry } from '@/components/websites/site-expiry';
import { SiteLogsDialog } from '@/components/websites/site-logs-dialog';
import { SiteWorkbenchDialog } from '@/components/websites/workbench';
import { SiteTable } from '@/components/websites/site-table';
import { useSiteActions } from '@/components/websites/use-site-actions';
import { parseBinding, siteEndpoints } from '@/components/websites/site-bindings';
import { siteName } from '@/components/websites/domain-values';
import { WebEngineControl } from '@/components/websites/web-engine-control';
import type { CertItem, SiteGroup, Website, WebsitesTab } from '@/components/websites/types';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { usePanelCacheState, usePanelTab } from '@/hooks/use-panel-cache-state';
import { useTablePage } from '@/hooks/use-table-page';
import { apiRequest, errorMessage } from '@/lib/api';
import { cacheWriter, getCachedResponse } from '@/lib/query-cache';

export function WebsitesPage() {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const [params, setParams] = useSearchParams();
  const port = Number(params.get('proxyPort'));
  const scheme = params.get('proxyScheme') === 'https' ? 'https' : 'http';
  const fromContainer = Number.isInteger(port) && port > 0 && port <= 65535;

  const requestedTab = params.get('tab');
  const linkedSite = fromContainer || params.has('domain') || (isAdmin && params.has('batch'));
  const tab = usePanelTab<WebsitesTab>(
    'websites',
    requestedTab === 'acme' ? 'certs' : (requestedTab ?? (linkedSite ? 'sites' : null)),
    ['sites', 'certs'],
    'sites',
  );
  const cachedSites = getCachedResponse<Website[]>('/websites');
  const cachedCerts = getCachedResponse<CertItem[]>('/certificates');
  const cachedGroups = getCachedResponse<SiteGroup[]>('/websites/groups');
  const hasWarmCache =
    cachedSites !== undefined && cachedCerts !== undefined && cachedGroups !== undefined;
  const [sites, setSites] = useState<Website[]>(() => cachedSites ?? []);
  const [certs, setCerts] = useState<CertItem[]>(() => cachedCerts ?? []);
  const [certsLoadedAt, setCertsLoadedAt] = useState(() => (hasWarmCache ? Date.now() : 0));
  const elapsed = useCertificateElapsed(certsLoadedAt);
  const domainQuery = params.get('domain');
  const [savedSearch, setSavedSearch] = usePanelCacheState('search', 'websites', '');
  const [searchDraft, setSearchDraft] = useState<{ params: URLSearchParams; value: string }>();
  const filter = searchDraft?.params === params ? searchDraft.value : (domainQuery ?? savedSearch);
  const setFilter = (value: string) => {
    setSearchDraft({ params, value });
    setSavedSearch(value);
  };
  const [category, setCategory] = useState('all');
  const [groups, setGroups] = useState<SiteGroup[]>(() => cachedGroups ?? []);
  const [groupFilter, setGroupFilter] = useState(-1);
  const [managingGroups, setManagingGroups] = useState(false);
  const groupNames = new Map(groups.map((g) => [g.id, g.name]));
  const newGroup = groupFilter >= 0 ? groupFilter : (groups.find((g) => g.is_default)?.id ?? 0);

  const [siteModalOpen, setSiteModalOpen] = useState(false);
  const [cloning, setCloning] = useState<Website>();
  const [editing, setEditing] = useState<Website>();

  const [detail, setDetail] = useState<SiteDetail>();
  const [focusCertificate, setFocusCertificate] = useState(false);
  const [expirySite, setExpirySite] = useState<Website>();
  const [logSite, setLogSite] = useState<Website>();
  const [workbenchSite, setWorkbenchSite] = useState<Website>();
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(() => !hasWarmCache);

  // A task may finish while an earlier list refresh is still in flight.
  const request = useRef<AbortController | null>(null);
  const cancelLoad = useCallback(() => request.current?.abort(), []);
  const load = useCallback(
    (silent = false, trackProgress = false) => {
      cancelLoad();
      if (!silent) setLoading(true);
      const controller = new AbortController();
      request.current = controller;
      const { signal } = controller;
      const options = { signal, silent, trackProgress };
      const siteCache = cacheWriter('/websites', signal);
      const certCache = cacheWriter('/certificates', signal);
      const groupCache = cacheWriter('/websites/groups', signal);
      return Promise.all([
        apiRequest<Website[]>('/websites', options),
        apiRequest<CertItem[]>('/certificates', options),
        apiRequest<SiteGroup[]>('/websites/groups', options),
      ])
        .then(([sites, certs, groups]) => {
          if (signal.aborted) return;
          siteCache.save(sites);
          certCache.save(certs);
          groupCache.save(groups);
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
          siteCache.dispose();
          certCache.dispose();
          groupCache.dispose();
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
      if (active) void load(warm, !warm);
    });
    return () => {
      active = false;
      cancelLoad();
    };
  }, [load, cancelLoad]);

  const reloadSites = useCallback(() => load(false), [load]);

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
  const actions = useSiteActions(isAdmin, batches.busyIds, load);
  const page = useTablePage(filtered, '', 'websites');
  function resetFilters() {
    batches.selectAll(false);
    setGroupFilter(-1);
    setCategory('all');
    setFilter('');
    page.first();
  }
  const selectionBusy = batches.selected.some((site) => actions.busySites.has(site.id));

  function openSite(site?: Website) {
    setEditing(site);
    setSiteModalOpen(true);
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
              next.set('tab', value);
              next.delete('batch');
              setParams(next, { replace: true });
            }}
          >
            <TabsList>
              <TabsTrigger value="sites">
                {t('web.sites')} ({sites.length})
              </TabsTrigger>
              <TabsTrigger value="certs">
                {t('web.certs')} ({certs.length})
              </TabsTrigger>
            </TabsList>
          </Tabs>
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
            <SiteTable
              page={page}
              batches={batches}
              clones={clones}
              actions={actions}
              groupNames={groupNames}
              certs={certs}
              elapsed={elapsed ?? 0}
              isAdmin={isAdmin}
              loading={loading}
              loadError={loadError}
              filtering={filtering}
              resetFilters={resetFilters}
              reload={() => load(true)}
              onGroup={setGroupFilter}
              onEdit={openSite}
              onDetail={setDetail}
              onExpiry={setExpirySite}
              onConfigure={(site, tls) => {
                setFocusCertificate(tls);
                setWorkbenchSite(site);
              }}
              onClone={setCloning}
              onLogs={setLogSite}
            />
          </CardContent>
        ) : (
          <CertificatesTab
            sites={sites}
            certs={certs}
            elapsed={elapsed}
            isAdmin={isAdmin}
            onReload={load}
          />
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

      <DialogPresence>
        {isAdmin && detail && (
          <SiteDetailDialog
            detail={detail}
            close={() => setDetail(undefined)}
            reload={() => load(true)}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {isAdmin && managingGroups && (
          <SiteGroups groups={groups} reload={load} onClose={() => setManagingGroups(false)} />
        )}
      </DialogPresence>
      <DialogPresence>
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
      </DialogPresence>
      <DialogPresence>
        {isAdmin && expirySite && (
          <SiteExpiry site={expirySite} close={() => setExpirySite(undefined)} reload={load} />
        )}
      </DialogPresence>
      <DialogPresence>
        {isAdmin && batches.history && (
          <SiteBatchHistory batches={batches} groupNames={groupNames} />
        )}
      </DialogPresence>
      <DialogPresence>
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
      </DialogPresence>
      {isAdmin && (
        <TaskLogDialog
          taskId={clones.log}
          title={t('clone.title')}
          onClose={() => clones.showLog(null)}
          onCompleted={clones.onCompleted}
        />
      )}
      <DialogPresence>
        {logSite && isAdmin && (
          <SiteLogsDialog site={logSite} onClose={() => setLogSite(undefined)} />
        )}
      </DialogPresence>

      <DialogPresence>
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
      </DialogPresence>

      <Dialog
        open={actions.previewText !== null}
        onOpenChange={(o) => !o && actions.closePreview()}
      >
        <DialogContent className="max-w-[640px]">
          <DialogHeader>
            <DialogTitle>{t('web.preview')}</DialogTitle>
          </DialogHeader>
          <pre className="max-h-[380px] overflow-auto rounded-md border bg-muted p-4 font-mono text-xs tabular-nums">
            {actions.previewText}
          </pre>
        </DialogContent>
      </Dialog>
    </div>
  );
}
