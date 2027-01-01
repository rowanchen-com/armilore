import { lazy, Suspense, useCallback, useState } from 'react';
import { ArrowSquareOut, SlidersHorizontal, Storefront as Store } from '@phosphor-icons/react';
import { useNavigate } from 'react-router';

import { DialogPresence } from '@/components/ui/dialog';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import { apiUrl } from '@/lib/api';
import { installationLabel, instanceLink, instanceVersionLabel } from '@/lib/apps/instances';
import { cn } from '@/lib/utils';
import { MAX_QUICK_APPS, QuickAppsDialog } from './quick-apps-dialog';
import type { QuickAppItem } from './types';

const DetachedTaskLog = lazy(async () => ({
  default: (await import('@/components/tasks/task-log-dialog')).TaskLogDialog,
}));
const QuickAppSettingsHost = lazy(() => import('./quick-app-settings-host'));

export function QuickAppsCard({
  apps,
  installedCount,
  isAdmin,
  onRefresh,
  loading = false,
}: {
  apps: QuickAppItem[];
  installedCount: number;
  isAdmin: boolean;
  onRefresh: () => void;
  loading?: boolean;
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
  const canPin = isAdmin && installedCount > 0;
  return (
    <>
      <Card className="flex flex-col">
        <CardHeader className="pb-2.5">
          <CardTitle>{t('dash.quickApps')}</CardTitle>
          {canPin && visibleApps.length > 0 && (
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
        <CardContent className="flex flex-col">
          {loading ? (
            <div className="flex min-h-20 items-center justify-center gap-2 text-xs text-muted-foreground">
              <Spinner className="size-4" />
              {t('common.loading')}
            </div>
          ) : visibleApps.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2.5 py-4 [@media(min-width:1280px)_and_(max-height:850px)]:flex-row [@media(min-width:1280px)_and_(max-height:850px)]:flex-wrap [@media(min-width:1280px)_and_(max-height:850px)]:py-0">
              <p className="text-center text-xs text-muted-foreground">
                {t(installedCount ? 'dash.quickAppsUnpinned' : 'dash.quickAppsNoInstalled')}
              </p>
              {canPin ? (
                <Button variant="outline" size="sm" onClick={() => setQuickAppsOpen(true)}>
                  <SlidersHorizontal /> {t('dash.quickAppsManage')}
                </Button>
              ) : (
                <Button variant="outline" size="sm" onClick={() => navigate('/apps')}>
                  <Store /> {t('dash.quickAppsGoStore')}
                </Button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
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
                    className="group/quick flex min-w-0 items-center gap-2 rounded-lg border border-border/80 bg-muted/20 p-2.5 transition-[border-color,background-color,box-shadow] duration-150 hover:border-primary/40 hover:bg-card hover:shadow-xs"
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
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-md text-left focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <span className="relative grid size-9 shrink-0 place-items-center rounded-lg border border-border/70 bg-white p-1 text-slate-800">
                        {app.has_logo ? (
                          <img
                            src={apiUrl(`/apps/${app.id}/logo?v=2`)}
                            alt={app.name}
                            className="size-full object-contain"
                          />
                        ) : (
                          <Store className="size-5 text-primary" />
                        )}
                        <span
                          className={cn(
                            'absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-card',
                            isError
                              ? 'bg-destructive'
                              : notRunning
                                ? 'bg-muted-foreground/50'
                                : 'bg-emerald-500',
                          )}
                        />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span
                            className="truncate text-sm font-semibold text-foreground"
                            title={app.name}
                          >
                            {app.name}
                          </span>
                          {deployment && (
                            <span className="shrink-0 rounded border border-border/80 bg-card px-1.5 py-0.5 text-xs leading-none text-muted-foreground">
                              {deployment}
                            </span>
                          )}
                        </span>
                        <span
                          className="mt-0.5 block truncate text-xs text-muted-foreground tabular-nums"
                          title={subtitle}
                        >
                          {subtitle || '—'}
                        </span>
                      </span>
                      {opening && <Spinner className="size-3.5 shrink-0 text-primary" />}
                    </button>
                    {app.web_ui && (
                      <a
                        href={app.web_ui}
                        target="_blank"
                        rel="noreferrer"
                        title={t('dash.quickAppsOpenWeb')}
                        aria-label={t('dash.quickAppsOpenWeb')}
                        className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-subtle-foreground transition-colors hover:bg-accent hover:text-foreground"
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

      <DialogPresence>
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
      </DialogPresence>
      <DialogPresence>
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
      </DialogPresence>
    </>
  );
}
