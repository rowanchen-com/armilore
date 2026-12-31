// SPDX-License-Identifier: AGPL-3.0-only
// See NOTICE in the repository root for attribution under AGPL section 7(b).
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowSquareOut } from '@phosphor-icons/react';
import { Outlet, useLocation, useNavigate } from 'react-router';

import { CommandPalette } from '@/components/layout/command-palette';
import { AppHeader } from '@/components/layout/app-header';
import { AppSidebar } from '@/components/layout/app-sidebar';
import { SuspenseProgress } from '@/components/layout/top-progress-bar';
import { VersionDialog } from '@/components/layout/version-dialog';
import { TooltipProvider } from '@/components/ui/tooltip';
import { getVisibleNavGroups, isNavPathActive, NAV_GROUPS } from '@/config/navigation';
import { UploadProvider } from '@/providers/upload-provider';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { useIsMobile } from '@/hooks/use-mobile';
import { useTheme } from '@/hooks/use-theme';
import { cn } from '@/lib/utils';

import { PageRefreshContext } from '@/hooks/use-page-refresh';
import { useNodeDirectory } from '@/hooks/use-node-directory';
import { agentPath, isAgentTarget, isControllerPath } from '@/lib/agent-target';
import { startIdleRoutePrefetch } from '@/lib/route-preload';
import { clearQueryCache } from '@/lib/query-cache';
import { pulseRouteProgress } from '@/lib/top-progress';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';

const AgentWorkspace = lazy(() => import('@/components/nodes/agent-workspace'));
const COLLAPSED_KEY = 'armilore_sidebar_collapsed';

export function AppLayout() {
  const { session, isAdmin } = useAuth();
  const account = JSON.stringify([session?.user.id, session?.user.username]);
  return (
    <UploadProvider account={account} key={account + String(isAdmin)}>
      <PanelLayout />
    </UploadProvider>
  );
}

function PanelLayout() {
  const { t } = useI18n();
  const { branding, isAdmin, session } = useAuth();
  const { layout } = useTheme();
  const location = useLocation();
  const mobile = useIsMobile();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const remote =
    !isControllerPath(location.pathname) && (params.has('node') || params.has('binding'));
  const [refreshSeed, setRefreshSeed] = useState(0);
  const scope = remote
    ? JSON.stringify([params.get('node'), params.get('binding')])
    : location.pathname === '/nodes'
      ? 'directory'
      : 'local';
  // A local tab, search or file path is part of the current screen. Changing it
  // should not replay page entry or discard open forms and in-flight requests.
  const viewKey = remote ? JSON.stringify([scope, location.key]) : location.pathname;
  const directory = useNodeDirectory(isAdmin, scope, refreshSeed);
  const [locked, lock] = useState(false);
  const nodes = useMemo(() => directory.nodes.filter(isAgentTarget), [directory.nodes]);
  const selected = nodes.find(
    (n) => String(n.id) === params.get('node') && n.binding === params.get('binding'),
  );
  const local = () => navigate(location.pathname);
  const targetSelector = isAdmin && (remote || nodes.length > 0) && (
    <NativeSelect
      aria-label={t('nav.nodes')}
      wrapperClassName={mobile ? 'w-28 min-w-0 shrink' : 'w-40'}
      disabled={locked}
      value={remote ? (selected?.id ?? 'unavailable') : 0}
      onChange={(e) => {
        if (e.target.value === '0') {
          local();
          return;
        }
        const next = nodes.find((n) => String(n.id) === e.target.value);
        if (next)
          navigate(agentPath(isControllerPath(location.pathname) ? '/' : location.pathname, next));
      }}
    >
      <NativeSelectOption value="0">{t('agx.localNode')}</NativeSelectOption>
      {remote && !selected && (
        <NativeSelectOption disabled value="unavailable">
          {t('agx.unavailable')}
        </NativeSelectOption>
      )}
      {nodes.map((n) => (
        <NativeSelectOption key={n.id} value={n.id}>
          {n.name}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );

  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSED_KEY) === 'true');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  useEffect(() => {
    localStorage.setItem(COLLAPSED_KEY, String(collapsed));
  }, [collapsed]);

  const currentNav = useMemo(() => {
    const items = getVisibleNavGroups(isAdmin).flatMap((group) => group.items);
    return (
      items.find((item) => isNavPathActive(item.path, location.pathname)) ??
      items[0] ??
      NAV_GROUPS[0].items[0]
    );
  }, [isAdmin, location.pathname]);

  const pageTitle = t(location.pathname === '/' ? 'common.home' : currentNav.labelKey);
  useEffect(() => {
    document.title = [pageTitle, remote && selected?.name, branding.name]
      .filter(Boolean)
      .join(' | ');
  }, [pageTitle, remote, selected?.name, branding.name]);

  useEffect(() => {
    startIdleRoutePrefetch(isAdmin);
  }, [isAdmin]);

  const lastRouteKey = useRef<string | null>(null);
  useEffect(() => {
    const nextKey = JSON.stringify([viewKey, refreshSeed]);
    if (lastRouteKey.current !== null && lastRouteKey.current !== nextKey) {
      pulseRouteProgress();
    }
    lastRouteKey.current = nextKey;
  }, [viewKey, refreshSeed]);

  const isTopMode = layout === 'top' && !mobile;
  const isInsetMode = !isTopMode && !mobile;

  return (
    <TooltipProvider delayDuration={180}>
      <div
        className={cn(
          'flex h-dvh w-full overflow-hidden',
          isTopMode ? 'flex-col bg-background' : 'bg-shell',
        )}
      >
        {!mobile && !isTopMode && (
          <aside
            data-collapsed={collapsed}
            className="h-full w-sidebar shrink-0 overflow-hidden transition-[width] duration-200 ease-snappy motion-reduce:transition-none data-[collapsed=true]:w-sidebar-collapsed"
          >
            <AppSidebar
              collapsed={collapsed}
              onToggleCollapsed={() => setCollapsed((value) => !value)}
            />
          </aside>
        )}

        {mobile && drawerOpen && (
          <div className="fixed inset-0 z-50 flex">
            <div className="fixed inset-0 bg-black/45" onClick={() => setDrawerOpen(false)} />
            <div className="navigation-drawer relative z-10 h-full w-sidebar max-w-[90vw]">
              <AppSidebar
                collapsed={false}
                drawer
                onNavigate={() => setDrawerOpen(false)}
                onClose={() => setDrawerOpen(false)}
              />
            </div>
          </div>
        )}

        <div
          className={cn(
            'flex min-h-0 min-w-0 flex-1 flex-col',
            isInsetMode && 'py-2.5 pr-2.5 pl-0.5',
          )}
        >
          <div
            className={cn(
              'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background',
              isInsetMode &&
                'rounded-[16px] border border-border/85 shadow-[0_1px_2px_rgba(16,18,24,0.04),0_10px_28px_-14px_rgba(16,18,24,0.08)] dark:border-white/[0.08] dark:shadow-none',
            )}
          >
            <AppHeader
              currentNav={currentNav}
              nodes={nodes}
              selected={selected}
              targetSelector={targetSelector}
              mobile={mobile}
              topNavMode={isTopMode}
              onOpenMenu={() => setDrawerOpen(true)}
              onOpenSearch={() => setSearchOpen(true)}
              onRefresh={() => {
                clearQueryCache();
                setRefreshSeed((seed) => seed + 1);
              }}
            />

            <div className="relative flex min-h-0 flex-1 flex-col">
              <Suspense fallback={<SuspenseProgress label={t('common.loading')} />}>
                <main className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto bg-workspace p-page [scrollbar-gutter:stable]">
                  <div key={viewKey} className="page-view w-full">
                    {!remote ? (
                      <PageRefreshContext value={refreshSeed}>
                        <Outlet context={directory} />
                      </PageRefreshContext>
                    ) : isAdmin && selected ? (
                      <AgentWorkspace node={selected} lock={lock} />
                    ) : (
                      <div className="space-y-3 rounded-lg border p-card" role="status">
                        <p>
                          {isAdmin && directory.loading
                            ? t('common.loading')
                            : directory.error || t('agx.unavailable')}
                        </p>
                        {isAdmin && !directory.loading && (
                          <Button variant="outline" onClick={directory.reload}>
                            {t('common.refresh')}
                          </Button>
                        )}{' '}
                        <Button variant="outline" onClick={local}>
                          {t('agx.returnLocal')}
                        </Button>
                      </div>
                    )}
                  </div>
                </main>
              </Suspense>
            </div>

            <footer className="flex min-h-footer shrink-0 items-center gap-1.5 overflow-x-auto whitespace-nowrap border-t border-border/80 bg-background px-3 py-1.5 text-sm leading-5 text-muted-foreground sm:gap-3 sm:px-6 [&>span[aria-hidden]]:shrink-0">
              <span className="ml-auto hidden min-w-0 truncate sm:block">{branding.name}</span>
              <span aria-hidden className="hidden h-3.5 w-px bg-border sm:block" />
              <VersionDialog />
              <span aria-hidden className="h-3.5 w-px bg-border" />
              <a
                href="./license.txt"
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-primary"
              >
                AGPL-3.0
              </a>
              <span aria-hidden className="h-3.5 w-px bg-border" />
              <a
                href={session?.source_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 hover:text-primary"
              >
                {t('common.openSource')}
                <ArrowSquareOut className="size-4 shrink-0" />
              </a>
            </footer>
          </div>
        </div>
      </div>

      <CommandPalette open={searchOpen} onOpenChange={setSearchOpen} />
    </TooltipProvider>
  );
}
