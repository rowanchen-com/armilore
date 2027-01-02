import { useState, useRef, useLayoutEffect, useEffect } from 'react';
import { ArrowCounterClockwise } from '@phosphor-icons/react';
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
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/hooks/use-i18n';
import { SiteChangeReview } from '../site-change-review';
import { SiteResources } from '../site-resources';
import type { WorkbenchProps, WorkbenchTab } from './types';
import { useWorkbenchForm } from './use-workbench-form';
import { useWorkbenchConfig } from './use-workbench-config';
import { useWorkbenchSave } from './use-workbench-save';
import { DomainsTab } from './domains-tab';
import { GeneralTab } from './general-tab';
import { UpstreamsTab } from './upstreams-tab';
import { ProxyTab } from './proxy-tab';
import { TlsTab } from './tls-tab';
import { SecurityTab } from './security-tab';
import { RedirectsTab } from './redirects-tab';
import { CacheTab } from './cache-tab';
import { RawConfigTab } from './raw-config-tab';
import { LogsTab } from './logs-tab';

export function SiteWorkbenchDialog(props: WorkbenchProps) {
  const { site, onClose, onSaved, edit, initialTls } = props;
  const { t } = useI18n();
  const form = useWorkbenchForm(props);
  const {
    stream,
    php,
    spec,
    address,
    addressChanged,
    maintenanceActive,
    savedPath,
    cache,
    setCache,
    bound,
    redirects,
    redirectIssues,
    setRedirects,
  } = form;
  const { maintenance } = form.general;
  const { proxyRules } = form.proxy;
  const { authOn, authConfigured } = form.security;
  const [tab, setTab] = useState<WorkbenchTab>(stream ? 'raw' : initialTls ? 'tls' : 'general');

  const config = useWorkbenchConfig(props, form.settingsDirty || form.maintenanceDirty);
  const {
    busy,
    review,
    setReview,
    dirty,
    baseline,
    issue,
    stale,
    custom,
    siteRevision,
    revision,
    maintenanceReady,
    cacheRefreshable,
    refreshPageCache,
    previous,
    setPrevious,
    setCompare,
    rawDirty,
    rawContent,
    loadRaw,
    resetDraft,
    hasRollback,
    previewPrevious,
    saveRaw,
    rollbackRaw,
  } = config;
  const { discard, saveStructured } = useWorkbenchSave(form, config, setTab);

  const scrollArea = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    scrollArea.current?.scrollTo({ top: 0 });
  }, [tab]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  async function close() {
    if (busy) return;
    if (review) {
      setReview(undefined);
      return;
    }
    if (!dirty || (await discard())) onClose();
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
            {stream && (
              <Button
                size="sm"
                variant="outline"
                onClick={async () => {
                  if (!dirty || (await discard())) edit();
                }}
              >
                {t('web.editSite')}
              </Button>
            )}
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
                setTab(v as WorkbenchTab);
              }}
            >
              <TabsList className="w-fit max-w-full">
                {!stream && (
                  <>
                    <TabsTrigger value="general">{t('wb.tabGeneral')}</TabsTrigger>
                    <TabsTrigger value="domains">{t('web.domainBindings')}</TabsTrigger>
                    <TabsTrigger value="tls">HTTPS</TabsTrigger>
                    <TabsTrigger value="upstreams">{t('wb.upstreams')}</TabsTrigger>
                    <TabsTrigger value="proxy">
                      {t('wb.tabProxy')} ({proxyRules.length})
                    </TabsTrigger>
                    <TabsTrigger value="redirects">
                      {t('redir.title')} ({redirects.length})
                    </TabsTrigger>
                    <TabsTrigger value="security">{t('wb.tabSecurity')}</TabsTrigger>
                    {php && <TabsTrigger value="cache">{t('pageCache.tab')}</TabsTrigger>}
                  </>
                )}
                <TabsTrigger value="raw">{t('wb.tabRaw')}</TabsTrigger>
                <TabsTrigger value="logs">{t('web.logs')}</TabsTrigger>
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
            <CacheTab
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
            <RedirectsTab
              site={site.id}
              revision={siteRevision}
              domains={bound}
              rules={redirects}
              errors={redirectIssues}
              onChange={setRedirects}
            />
          )}
          {tab === 'logs' && <LogsTab site={site} {...form.options} />}
          {tab === 'domains' && <DomainsTab {...form.domains} />}
          {tab === 'tls' && <TlsTab {...form.tls} onSaved={onSaved} />}
          {tab === 'general' && (
            <div className="space-y-4">
              <SiteResources site={site} revision={siteRevision} />
              <GeneralTab {...form.general} maintenanceReady={maintenanceReady} />
            </div>
          )}
          {tab === 'upstreams' && <UpstreamsTab {...form.proxy} />}{' '}
          {tab === 'proxy' && <ProxyTab {...form.proxy} />}
          {tab === 'security' && <SecurityTab {...form.security} />}
          {tab === 'raw' && (
            <RawConfigTab config={config} spec={spec} maintenanceActive={maintenanceActive} />
          )}
        </DialogBody>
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
          <div className="flex items-center gap-2">
            {!revision && !issue && !stale && (
              <span role="status" className="text-sm text-muted-foreground">
                {t('common.loading')}
              </span>
            )}
            {tab !== 'raw' && !stream && !review && !custom && maintenanceReady && (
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
                      resetDraft();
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
            {tab === 'logs' && stream ? null : tab === 'raw' && maintenanceActive ? (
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
                confirm={addressChanged && !review && !custom ? address.confirmStaging : undefined}
                onClick={() => saveStructured()}
              >
                {t(
                  review?.manual
                    ? 'siteReview.overwrite'
                    : !review && (custom || !maintenanceReady || form.settingsDirty)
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
