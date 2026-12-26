import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowCircleUp, ArrowSquareOut } from '@phosphor-icons/react';
import { Outlet, useLocation, useNavigate } from 'react-router';

import { CommandPalette } from '@/components/command-palette';
import { AppHeader } from '@/components/layout/app-header';
import { AppSidebar } from '@/components/layout/app-sidebar';
import { VersionDialog } from '@/components/layout/version-dialog';
import { TooltipProvider } from '@/components/ui/tooltip';
import { getVisibleNavGroups, isNavPathActive, NAV_GROUPS } from '@/config/navigation';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { useIsMobile } from '@/hooks/use-mobile';
import { useTheme } from '@/hooks/use-theme';
import { cn } from '@/lib/utils';

import { api, errorMessage } from '@/lib/api';
import { agentPath, type AgentTarget } from '@/lib/agent-target';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';

const AgentWorkspace = lazy(() => import('@/components/nodes/agent-workspace'));
const COLLAPSED_KEY = 'armilore_sidebar_collapsed';

/**
 * Authenticated shell supporting Armilore Horizon workspace modes:
 * - `inset` (default): macOS Sequoia warm-stone matte outer frame + floating rounded canvas sheet
 * - `top`: Vercel / Stripe dual-tier top navigation with 100% full-width widescreen canvas
 */
export function AppLayout() {
  const { t } = useI18n();
  const { branding, session, isAdmin } = useAuth();
  const { layout } = useTheme();
  const location = useLocation();
  const mobile = useIsMobile();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const remote = params.has('node') || params.has('binding');
  const [inventory, setInventory] = useState<{ nodes: AgentTarget[]; error?: string }>();
  const [locked, lock] = useState(false);
  const nodes = inventory?.nodes ?? [];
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
        if (next) navigate(agentPath(location.pathname, next));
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
  const [versionOpen, setVersionOpen] = useState(false);
  const [refreshSeed, setRefreshSeed] = useState(0);

  useEffect(() => {
    localStorage.setItem(COLLAPSED_KEY, String(collapsed));
  }, [collapsed]);

  useEffect(() => {
    if (!isAdmin) return;
    let active = true;
    async function load() {
      try {
        const data = await api.get<AgentTarget[]>('/nodes', true);
        if (active) setInventory({ nodes: data.filter((n) => n.agent_ready && n.binding) });
      } catch (e) {
        if (active) setInventory({ nodes: [], error: errorMessage(e) });
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [isAdmin, location.pathname, refreshSeed, remote]);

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
        {/* Left Sidebar (hidden in desktop Top Horizon mode) */}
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

        {/* Mobile Drawer */}
        {mobile && drawerOpen && (
          <div className="fixed inset-0 z-50 flex">
            <div className="fixed inset-0 bg-black/45" onClick={() => setDrawerOpen(false)} />
            <div className="relative z-10 h-full w-sidebar max-w-[90vw]">
              <AppSidebar
                collapsed={false}
                drawer
                onNavigate={() => setDrawerOpen(false)}
                onClose={() => setDrawerOpen(false)}
              />
            </div>
          </div>
        )}

        {/* Right Workspace Shell (elevated floating sheet in `inset` mode) */}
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
              targetSelector={targetSelector}
              mobile={mobile}
              topNavMode={isTopMode}
              onOpenMenu={() => setDrawerOpen(true)}
              onOpenSearch={() => setSearchOpen(true)}
              onRefresh={() => setRefreshSeed((seed) => seed + 1)}
            />

            <div className="relative flex min-h-0 flex-1 flex-col">
              <Suspense
                key={location.pathname}
                fallback={createPortal(
                  <div
                    role="progressbar"
                    aria-label={t('common.loading')}
                    className="fixed inset-x-0 top-0 z-[100] h-[3px] overflow-hidden bg-primary/10 pointer-events-none"
                  >
                    <div className="h-full w-1/3 animate-progress bg-primary motion-reduce:w-full motion-reduce:animate-none" />
                  </div>,
                  document.body,
                )}
              >
                <main className="min-h-0 flex-1 [scrollbar-gutter:stable] overflow-x-hidden overflow-y-scroll p-page">
                  <div
                    key={`${location.pathname}-${selected?.binding ?? ''}-${refreshSeed}`}
                    className={cn(
                      'w-full',
                      location.pathname === '/' && !remote && 'grid min-h-full grid-cols-1',
                    )}
                  >
                    {!remote ? (
                      <Outlet />
                    ) : isAdmin && selected ? (
                      <AgentWorkspace node={selected} lock={lock} />
                    ) : (
                      <div className="space-y-3 rounded-lg border p-card" role="status">
                        <p>
                          {isAdmin && !inventory
                            ? t('common.loading')
                            : inventory?.error || t('agx.unavailable')}
                        </p>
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
              <span className="ml-auto tabular-nums sm:ml-0">v{session?.version}</span>
              <span aria-hidden className="h-3.5 w-px bg-border" />
              <button
                type="button"
                onClick={() => setVersionOpen(true)}
                className="inline-flex cursor-pointer items-center gap-1 hover:text-primary"
              >
                {t('set.checkUpdate')}
                <ArrowCircleUp className="size-4 shrink-0" />
              </button>
              <span aria-hidden className="h-3.5 w-px bg-border" />
              <a
                href="https://github.com/rowanchen-com/armilore"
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
      <VersionDialog
        open={versionOpen}
        onOpenChange={setVersionOpen}
        fallbackVersion={session?.version}
      />
    </TooltipProvider>
  );
}
