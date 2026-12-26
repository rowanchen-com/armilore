import { lazy, Suspense, useCallback, useState } from 'react';
import { ArrowSquareOut, SlidersHorizontal, Storefront as Store } from '@phosphor-icons/react';
import { useNavigate } from 'react-router';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import { apiUrl } from '@/lib/api';
import { cn } from '@/lib/utils';
import { MAX_QUICK_APPS, QuickAppsDialog } from './quick-apps-dialog';
import type { QuickAppItem } from './types';

const DetachedTaskLog = lazy(async () => ({
  default: (await import('@/components/apps/task-log-drawer')).TaskLogDrawer,
}));
const QuickAppSettingsHost = lazy(() => import('./quick-app-settings-host'));

export function QuickAppsCard({
  apps,
  isAdmin,
  onRefresh,
}: {
  apps: QuickAppItem[];
  isAdmin: boolean;
  onRefresh: () => void;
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
      <Card>
        <CardHeader>
          <CardTitle>{t('dash.quickApps')}</CardTitle>
          {isAdmin && (
            <button
              type="button"
              onClick={() => setQuickAppsOpen(true)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground shadow-[0_1px_1px_rgba(16,18,24,0.03)] transition-colors hover:border-border-strong hover:bg-muted/60 dark:bg-white/[0.04] dark:shadow-none"
            >
              <SlidersHorizontal className="size-3.5 text-subtle-foreground" />
              <span>{t('dash.quickAppsManage')}</span>
            </button>
          )}
        </CardHeader>
        <CardContent>
          {visibleApps.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 rounded-[10px] border border-dashed border-border-strong bg-muted/40 px-4 py-7 text-center">
              <p className="text-sm text-muted-foreground">{t('dash.quickAppsEmpty')}</p>
              {isAdmin && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setQuickAppsOpen(true)}
                >
                  <SlidersHorizontal className="size-3.5" />
                  {t('dash.quickAppsPick')}
                </Button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2.5">
              {visibleApps.map((app) => {
                const showSlug = Boolean(app.instance_name && app.instance_name !== app.id);
                const notRunning = app.service_status !== 'running';
                const isError = app.service_status === 'error';
                const opening = quickAppLoading && activeQuickAppId === app.install_id;
                return (
                  <div
                    key={app.install_id ?? app.id}
                    className="group/quick relative flex items-center rounded-[11px] border border-border/80 bg-muted/45 transition-colors hover:border-primary/40 hover:bg-muted/80"
                  >
                    <button
                      type="button"
                      onClick={() =>
                        isAdmin
                          ? setActiveQuickAppId(app.install_id)
                          : navigate('/apps?focus=' + encodeURIComponent(app.id))
                      }
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 p-3 text-left focus-visible:outline-none"
                    >
                      <span className="relative flex size-10 shrink-0 items-center justify-center rounded-[10px] bg-white p-1.5 shadow-[0_1px_2px_rgba(16,18,24,0.06)] ring-1 ring-black/[0.06] dark:bg-[#f4f5f7] dark:ring-white/15">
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
                            'absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-card',
                            isError
                              ? 'bg-destructive'
                              : notRunning
                                ? 'bg-muted-foreground/50'
                                : 'bg-emerald-500',
                          )}
                        />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13.5px] font-semibold text-foreground">
                          {app.name}
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground tabular-nums">
                          {app.version
                            ? showSlug
                              ? `${app.instance_name} · v${app.version}`
                              : `v${app.version}`
                            : showSlug
                              ? app.instance_name
                              : t('apps.unknownVersion')}
                        </div>
                      </div>
                      {opening && <Spinner className="size-3.5 shrink-0 text-primary" />}
                    </button>
                    {app.web_ui && (
                      <a
                        href={app.web_ui}
                        target="_blank"
                        rel="noreferrer"
                        title={t('dash.quickAppsOpenWeb')}
                        aria-label={t('dash.quickAppsOpenWeb')}
                        className="mr-2 inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-all group-hover/quick:opacity-100 hover:bg-card hover:text-primary"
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
