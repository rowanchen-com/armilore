import { lazy, Suspense, useCallback, useState } from 'react';
import {
  ArrowSquareOut,
  ArrowUpRight,
  FolderOpen,
  TerminalWindow,
  SlidersHorizontal,
  Storefront as Store,
} from '@phosphor-icons/react';
import { useNavigate } from 'react-router';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { StoreSyncBadge } from '@/components/apps/store-sync-badge';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import { apiUrl } from '@/lib/api';
import { installationLabel, instanceLink, instanceVersionLabel } from '@/lib/apps/instances';
import { cn } from '@/lib/utils';
import { MAX_QUICK_APPS, QuickAppsDialog } from './quick-apps-dialog';
import type { CatalogSyncStatus, QuickAppItem } from './types';

const DetachedTaskLog = lazy(async () => ({
  default: (await import('@/components/tasks/task-log-dialog')).TaskLogDialog,
}));
const QuickAppSettingsHost = lazy(() => import('./quick-app-settings-host'));

export function QuickAppsCard({
  apps,
  isAdmin,
  onRefresh,
  loading = false,
  catalogSync,
}: {
  apps: QuickAppItem[];
  isAdmin: boolean;
  onRefresh: () => void;
  loading?: boolean;
  catalogSync?: CatalogSyncStatus;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();

  const [quickAppsOpen, setQuickAppsOpen] = useState(false);
  const [activeQuickAppId, setActiveQuickAppId] = useState<number | null>(null);
  const [quickAppLoading, setQuickAppLoading] = useState(false);
  const [detachedTask, setDetachedTask] = useState<{ id: number; title: string } | null>(null);

  const closeQuickApp = useCallback(() => {
    setActiveQuickAppId(null);
    setQuickAppLoading(false);
  }, []);

  const visibleApps = apps.slice(0, MAX_QUICK_APPS);
  return (
    <>
      <Card className="overview-apps">
        <CardHeader>
          <CardTitle className="flex min-w-0 items-center gap-2">
            <span className="shrink-0">{t('dash.quickApps')}</span>
            {isAdmin && catalogSync && (
              <button
                type="button"
                className="inline-flex min-w-0 items-center"
                aria-label={t('apps.storeSettings.repoTitle')}
                onClick={() => navigate('/apps?tab=settings')}
              >
                <StoreSyncBadge details={catalogSync} status={catalogSync.status} compact />
              </button>
            )}
          </CardTitle>
          {isAdmin && (
            <button
              type="button"
              onClick={() => setQuickAppsOpen(true)}
              className="overview-action"
            >
              <SlidersHorizontal className="size-3.5 text-subtle-foreground" />
              <span>{t('dash.quickAppsManage')}</span>
            </button>
          )}
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex min-h-20 items-center justify-center gap-2 text-sm text-muted-foreground">
              <Spinner className="size-4" />
              {t('common.loading')}
            </div>
          ) : visibleApps.length === 0 ? (
            <div className="quick-start">
              <button type="button" onClick={() => navigate('/apps')}>
                <Store /> {t('dash.quickAppsGoStore')} <ArrowUpRight />
              </button>
              {isAdmin && (
                <>
                  <button type="button" onClick={() => navigate('/files')}>
                    <FolderOpen /> {t('nav.files')} <ArrowUpRight />
                  </button>
                  <button type="button" onClick={() => navigate('/terminal')}>
                    <TerminalWindow /> {t('nav.terminal')} <ArrowUpRight />
                  </button>
                </>
              )}
            </div>
          ) : (
            <div className="overview-rows">
              {visibleApps.map((app) => {
                const showSlug = Boolean(
                  app.instance_name &&
                  app.instance_name !== app.id &&
                  app.instance_name !== `${app.id}-${app.version}`,
                );
                const notRunning = app.service_status !== 'running';
                const version =
                  app.version || app.image_tag || !showSlug ? instanceVersionLabel(app, t) : '';
                const subtitle = [showSlug && app.instance_name, version].filter(Boolean).join(' ');
                const deployment = installationLabel(app, t);
                const isError = app.service_status === 'error';
                const opening = quickAppLoading && activeQuickAppId === app.install_id;
                return (
                  <div
                    key={app.install_id ?? app.id}
                    className="group/quick flex min-w-0 items-center transition-colors hover:bg-muted"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (!isAdmin) {
                          navigate(instanceLink(app.id, app.install_id));
                          return;
                        }
                        setQuickAppLoading(true);
                        setActiveQuickAppId(app.install_id);
                      }}
                      aria-busy={opening}
                      disabled={opening}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md text-left"
                    >
                      <span className="quick-logo relative grid shrink-0 place-items-center rounded-md bg-white p-0.5 text-slate-800">
                        {app.has_logo ? (
                          <img
                            src={apiUrl(`/apps/${app.id}/logo?v=2`)}
                            alt={app.name}
                            className="size-full object-contain"
                          />
                        ) : (
                          <Store className="size-5" />
                        )}
                        <span
                          className={cn(
                            'absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-card',
                            isError
                              ? 'bg-destructive'
                              : notRunning
                                ? 'bg-muted-foreground/50'
                                : 'bg-emerald-500',
                          )}
                        />
                      </span>
                      <span
                        className="min-w-0 flex-1 truncate text-sm font-medium"
                        title={app.name}
                      >
                        {app.name}
                      </span>
                      <span
                        className="max-w-[50%] truncate text-xs text-subtle-foreground"
                        title={subtitle}
                      >
                        {subtitle}
                      </span>
                      {deployment && (
                        <span className="hidden max-w-[32%] truncate rounded border border-border px-1.5 py-0.5 text-xs leading-none text-muted-foreground sm:block">
                          {deployment}
                        </span>
                      )}
                      {opening && <Spinner className="size-3.5 shrink-0 text-primary" />}
                    </button>
                    {app.web_ui && (
                      <a
                        href={app.web_ui}
                        target="_blank"
                        rel="noreferrer"
                        title={t('dash.quickAppsOpenWeb')}
                        aria-label={t('dash.quickAppsOpenWeb')}
                        className="ml-1 inline-flex size-7 shrink-0 items-center justify-center rounded-md text-subtle-foreground hover:bg-accent hover:text-foreground"
                      >
                        <ArrowSquareOut className="size-3.5" />
                      </a>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      <QuickAppsDialog
        open={quickAppsOpen}
        initialIds={visibleApps.map((a) => a.install_id)}
        onClose={() => setQuickAppsOpen(false)}
        onSaved={onRefresh}
      />

      {isAdmin && detachedTask && (
        <Suspense fallback={null}>
          <DetachedTaskLog
            taskId={detachedTask.id}
            title={detachedTask.title}
            onClose={() => setDetachedTask(null)}
            onCompleted={onRefresh}
          />
        </Suspense>
      )}
      {isAdmin && activeQuickAppId != null && (
        <Suspense fallback={null}>
          <QuickAppSettingsHost
            key={activeQuickAppId}
            installId={activeQuickAppId}
            onClose={closeQuickApp}
            onUpdated={onRefresh}
            onLoadingChange={setQuickAppLoading}
            onDetachedTask={(id, title) => {
              setDetachedTask({ id, title });
              onRefresh();
            }}
          />
        </Suspense>
      )}
    </>
  );
}
