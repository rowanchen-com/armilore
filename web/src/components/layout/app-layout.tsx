import { useEffect, useMemo, useState } from 'react';
import { ArrowUpCircle } from 'lucide-react';
import { Outlet, useLocation } from 'react-router';

import { CommandPalette } from '@/components/command-palette';
import { AppHeader } from '@/components/layout/app-header';
import { AppSidebar } from '@/components/layout/app-sidebar';
import { VersionDialog } from '@/components/layout/version-dialog';
import { TooltipProvider } from '@/components/ui/tooltip';
import { getVisibleNavGroups, isNavPathActive, NAV_GROUPS } from '@/config/navigation';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { useIsMobile } from '@/hooks/use-mobile';
import { useRequestProgress } from '@/hooks/use-request-progress';

const COLLAPSED_KEY = 'armilore_sidebar_collapsed';

/** Authenticated shell: sidebar, top bar, routed page and footer. */
export function AppLayout() {
  const { t } = useI18n();
  const { session, isAdmin } = useAuth();
  const location = useLocation();
  const mobile = useIsMobile();
  const showProgress = useRequestProgress();

  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSED_KEY) === 'true');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [versionOpen, setVersionOpen] = useState(false);
  const [refreshSeed, setRefreshSeed] = useState(0);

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

  return (
    <TooltipProvider delayDuration={180}>
      <div className="flex h-screen w-screen overflow-hidden bg-background">
        {showProgress && (
          <div className="pointer-events-none fixed inset-x-0 top-0 z-60 h-0.5 overflow-hidden">
            <div className="size-full animate-progress bg-primary" />
          </div>
        )}

        {!mobile && (
          <aside
            data-collapsed={collapsed}
            className="h-full w-sidebar shrink-0 overflow-hidden transition-[width] duration-220 ease-snappy will-change-[width] data-[collapsed=true]:w-sidebar-collapsed"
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
            <div className="relative z-10 h-full w-sidebar">
              <AppSidebar
                collapsed={false}
                drawer
                onNavigate={() => setDrawerOpen(false)}
                onClose={() => setDrawerOpen(false)}
              />
            </div>
          </div>
        )}

        <div className="flex min-w-0 flex-1 flex-col">
          <AppHeader
            currentNav={currentNav}
            mobile={mobile}
            onOpenMenu={() => setDrawerOpen(true)}
            onOpenSearch={() => setSearchOpen(true)}
            onRefresh={() => setRefreshSeed((seed) => seed + 1)}
          />

          <main className="min-h-0 flex-1 overflow-y-auto p-page">
            <div key={`${location.pathname}-${refreshSeed}`} className="w-full animate-page-enter">
              <Outlet />
            </div>
          </main>

          <footer className="flex h-footer shrink-0 items-center justify-between border-t bg-card px-4 text-xs text-muted-foreground">
            <div className="flex items-center gap-2">
              {showProgress && (
                <span className="inline-flex items-center gap-1.5 text-primary">
                  <span className="size-1.5 animate-pulse rounded-full bg-primary" />
                  <span>{t('common.loading')}</span>
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setVersionOpen(true)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-sm px-2 py-1 font-mono text-xs text-subtle-foreground tabular-nums transition-colors hover:bg-accent hover:text-foreground"
            >
              <span>Armilore</span>
              <span>·</span>
              <span>v{session?.version}</span>
              <ArrowUpCircle className="size-3.5 text-primary" />
            </button>
          </footer>
        </div>
      </div>

      <CommandPalette open={searchOpen} onOpenChange={setSearchOpen} />
      <VersionDialog
        open={versionOpen}
        onOpenChange={setVersionOpen}
        fallbackVersion={session?.version}
      />
    </TooltipProvider>
  );
}
