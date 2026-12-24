import React, { useEffect, useMemo, useState } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import armiloreLogo from '@/assets/armilore.svg';
import { useTheme } from '@/contexts/ThemeContext';
import { useAuth } from '@/contexts/AuthContext';
import { api, subscribePending } from '@/lib/api';
import {
  ArrowUpCircle,
  getVisibleNavGroups,
  LogOut,
  Menu,
  Moon,
  NAV_GROUPS,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  Sun,
  X,
} from '@/components/nav';
import { LanguageMenu } from '@/components/LanguageMenu';
import { CommandPalette } from '@/components/CommandPalette';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';

interface VersionPayload {
  version: string;
  latest: string;
  has_update: boolean;
  runtime: string;
  os: string;
  release_notes: string;
}

export function MainLayout() {
  const { dark, toggleDark, collapsed, toggleCollapsed, tier, t } = useTheme();
  const { session, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const isAdmin = session?.user.role === 'admin';

  const [mobileDrawer, setMobileDrawer] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [versionOpen, setVersionOpen] = useState(false);
  const [versionInfo, setVersionInfo] = useState<VersionPayload | null>(null);
  const [hostname, setHostname] = useState<string>('');
  const [refreshSeed, setRefreshSeed] = useState(0);

  // 160ms debounced loading bar for slow networks
  const [showProgress, setShowProgress] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsub = subscribePending((count) => {
      if (count > 0) {
        if (!timer) {
          timer = setTimeout(() => setShowProgress(true), 160);
        }
      } else {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        setShowProgress(false);
      }
    });
    return () => {
      unsub();
      if (timer) clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    api
      .get<{ host?: { hostname?: string } }>('/system/info', true)
      .then((d) => {
        if (d?.host?.hostname) setHostname(d.host.hostname);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (versionOpen && !versionInfo) {
      api
        .get<VersionPayload>('/version', true)
        .then(setVersionInfo)
        .catch(() => {});
    }
  }, [versionOpen, versionInfo]);

  const navGroups = useMemo(() => getVisibleNavGroups(isAdmin), [isAdmin]);

  const currentNav = useMemo(() => {
    for (const g of navGroups) {
      for (const item of g.items) {
        if (item.path === '/' ? location.pathname === '/' : location.pathname.startsWith(item.path)) {
          return item;
        }
      }
    }
    return navGroups[0]?.items[0] ?? NAV_GROUPS[0].items[0];
  }, [location.pathname, navGroups]);

  const isMobile = tier === 'mobile';
  const effectiveCollapsed = isMobile ? false : collapsed;

  const renderSidebarContent = (isDrawer: boolean) => (
    <div className="flex h-full flex-col bg-[var(--ar-surface)] border-r border-[var(--ar-border)] select-none">
      {/* Brand Row — 0px horizontal drift via fixed icon slot */}
      <div className="flex h-[var(--ar-topbar-h)] shrink-0 items-center border-b border-[var(--ar-border)]">
        <button
          type="button"
          onClick={() => {
            navigate('/');
            if (isDrawer) setMobileDrawer(false);
          }}
          className="flex h-full flex-1 items-center cursor-pointer overflow-hidden"
        >
          <span className="ar-nav-icon-slot">
            <img src={armiloreLogo} alt="Armilore" className="h-[26px] w-[26px] shrink-0" />
          </span>
          <span className="ar-nav-label text-[16px] font-semibold tracking-tight text-[var(--ar-text)]">
            Armilore
          </span>
        </button>
        {isDrawer && (
          <button
            type="button"
            onClick={() => setMobileDrawer(false)}
            className="mr-3 inline-flex h-8 w-8 items-center justify-center rounded-md text-[var(--ar-text-muted)] hover:bg-[var(--ar-surface-hover)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Navigation Groups */}
      <nav className="flex-1 overflow-y-auto py-2.5">
        {navGroups.map((group, idx) => (
          <div key={group.labelKey} className={idx > 0 ? 'mt-3' : ''}>
            {!effectiveCollapsed ? (
              <div className="px-4 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--ar-text-muted)]">
                {t(group.labelKey)}
              </div>
            ) : (
              idx > 0 && <div className="mx-3 my-2 h-px bg-[var(--ar-border)]" />
            )}
            <div className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                const active =
                  item.path === '/'
                    ? location.pathname === '/'
                    : location.pathname.startsWith(item.path);

                const btn = (
                  <button
                    key={item.path}
                    type="button"
                    data-active={active}
                    onClick={() => {
                      navigate(item.path);
                      if (isDrawer) setMobileDrawer(false);
                    }}
                    className="ar-nav-item w-full text-left"
                  >
                    <span className="ar-nav-icon-slot">
                      <Icon className="h-[18px] w-[18px] shrink-0" />
                    </span>
                    <span className="ar-nav-label">{t(item.labelKey)}</span>
                  </button>
                );

                if (effectiveCollapsed && !isDrawer) {
                  return (
                    <Tooltip key={item.path}>
                      <TooltipTrigger asChild>{btn}</TooltipTrigger>
                      <TooltipContent side="right">{t(item.labelKey)}</TooltipContent>
                    </Tooltip>
                  );
                }
                return btn;
              })}
            </div>
          </div>
        ))}
      </nav>

      {/* Bottom Collapse Toggle — aligned flush with bottom-right footer */}
      {!isDrawer && (
        <div className="flex h-[var(--ar-footer-h)] shrink-0 items-center border-t border-[var(--ar-border)]">
          <button
            type="button"
            onClick={toggleCollapsed}
            className="flex h-full w-full items-center text-[var(--ar-fs-sm)] text-[var(--ar-text-secondary)] hover:bg-[var(--ar-surface-hover)] hover:text-[var(--ar-text)] transition-colors cursor-pointer"
            title={effectiveCollapsed ? t('nav.expand') : t('nav.collapse')}
          >
            <span className="ar-nav-icon-slot">
              {effectiveCollapsed ? (
                <PanelLeftOpen className="h-[17px] w-[17px]" />
              ) : (
                <PanelLeftClose className="h-[17px] w-[17px]" />
              )}
            </span>
            <span className="ar-nav-label">
              {effectiveCollapsed ? t('nav.expand') : t('nav.collapse')}
            </span>
          </button>
        </div>
      )}
    </div>
  );

  return (
    <TooltipProvider delayDuration={180}>
      <div className="flex h-screen w-screen overflow-hidden bg-[var(--ar-bg)]">
        {/* Global Slow-Network Progress Bar */}
        {showProgress && (
          <div className="ar-top-progress">
            <div className="ar-top-progress-bar" />
          </div>
        )}

        {/* Desktop Sidebar */}
        {!isMobile && (
          <aside
            className="ar-sidebar h-full shrink-0 overflow-hidden"
            data-collapsed={effectiveCollapsed}
          >
            {renderSidebarContent(false)}
          </aside>
        )}

        {/* Mobile Drawer */}
        {isMobile && mobileDrawer && (
          <div className="fixed inset-0 z-50 flex">
            <div
              className="fixed inset-0 bg-black/45"
              onClick={() => setMobileDrawer(false)}
            />
            <div className="relative z-10 h-full w-[var(--ar-sidebar-w)]">
              {renderSidebarContent(true)}
            </div>
          </div>
        )}

        {/* Right Main Area */}
        <div className="flex min-w-0 flex-1 flex-col">
          {/* Topbar */}
          <header className="flex h-[var(--ar-topbar-h)] shrink-0 items-center justify-between gap-3 border-b border-[var(--ar-border)] bg-[var(--ar-surface)] px-4">
            <div className="flex min-w-0 items-center gap-2.5">
              {isMobile && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => setMobileDrawer(true)}
                  aria-label="Menu"
                >
                  <Menu className="h-5 w-5" />
                </Button>
              )}
              {!isMobile && hostname && (
                <span className="inline-flex items-center gap-1.5 text-[var(--ar-fs-sm)] text-[var(--ar-text-muted)]">
                  <span className="h-2 w-2 rounded-full bg-[var(--ar-ok)]" />
                  <span className="font-mono-num">{hostname}</span>
                  <span>/</span>
                </span>
              )}
              <h1 className="truncate text-[var(--ar-fs-title)] font-semibold text-[var(--ar-text)]">
                {t(currentNav.labelKey)}
              </h1>
            </div>

            <div className="flex items-center gap-2">
              {!isMobile && (
                <button
                  type="button"
                  onClick={() => setCmdOpen(true)}
                  className="inline-flex h-[var(--ar-ctrl-h)] w-[240px] items-center justify-between rounded-[var(--ar-radius-sm)] border border-[var(--ar-border)] bg-[var(--ar-surface-subtle)] px-3 text-[var(--ar-fs-sm)] text-[var(--ar-text-muted)] hover:border-[var(--ar-border-strong)] transition-colors cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2 truncate">
                    <Search className="h-4 w-4 shrink-0" />
                    <span className="truncate">{t('common.search')}</span>
                  </span>
                  <kbd className="font-mono-num rounded border border-[var(--ar-border)] bg-[var(--ar-surface)] px-1.5 py-0.5 text-[11px] text-[var(--ar-text-muted)]">
                    Ctrl K
                  </kbd>
                </button>
              )}

              <Button
                variant="outline"
                size="icon"
                onClick={() => setRefreshSeed((s) => s + 1)}
                title={t('common.refresh')}
              >
                <RefreshCw className="h-4 w-4" />
              </Button>

              <LanguageMenu compact={isMobile} />

              <Button
                variant="outline"
                size="icon"
                onClick={toggleDark}
                aria-label="Theme"
              >
                {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </Button>

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" className="gap-2 px-2.5">
                    <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-[var(--ar-accent-soft)] text-[12px] font-semibold text-[var(--ar-accent)] uppercase">
                      {(session?.user.username || 'A').slice(0, 1)}
                    </span>
                    {!isMobile && (
                      <span className="max-w-[100px] truncate text-[var(--ar-fs-sm)]">
                        {session?.user.username || 'admin'}
                      </span>
                    )}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-[168px]">
                  <DropdownMenuItem onClick={() => navigate('/settings')}>
                    <span>{t('nav.settings')}</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={async () => {
                      await logout();
                      navigate('/login', { replace: true });
                    }}
                    className="text-[var(--ar-danger)]"
                  >
                    <span>{t('nav.logout')}</span>
                    <LogOut className="h-3.5 w-3.5" />
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </header>

          {/* Fluid Full-Width Workspace */}
          <main className="min-h-0 flex-1 overflow-y-auto p-[var(--ar-page-pad)]">
            <div key={`${location.pathname}-${refreshSeed}`} className="ar-page-enter w-full">
              <Outlet />
            </div>
          </main>

          {/* Unified Bottom Footer — Armilore · v0.0.1 ⇧ */}
          <footer className="flex h-[var(--ar-footer-h)] shrink-0 items-center justify-between border-t border-[var(--ar-border)] bg-[var(--ar-surface)] px-4 text-[12px] text-[var(--ar-text-muted)]">
            <div className="flex items-center gap-2">
              {showProgress && (
                <span className="inline-flex items-center gap-1.5 text-[var(--ar-accent)]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--ar-accent)] animate-pulse" />
                  <span>{t('common.loading')}</span>
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setVersionOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 font-mono-num text-[12px] text-[var(--ar-text-secondary)] hover:bg-[var(--ar-surface-hover)] hover:text-[var(--ar-text)] transition-colors cursor-pointer"
            >
              <span>Armilore</span>
              <span>·</span>
              <span>v{session?.version || '0.0.1'}</span>
              <ArrowUpCircle className="h-3.5 w-3.5 text-[var(--ar-accent)]" />
            </button>
          </footer>
        </div>
      </div>

      <CommandPalette open={cmdOpen} onOpenChange={setCmdOpen} />

      {/* Version & Update Dialog */}
      <Dialog open={versionOpen} onOpenChange={setVersionOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('set.updateTitle')}</DialogTitle>
            <DialogDescription>
              {versionInfo?.runtime || 'Rust'} · {versionInfo?.os || 'linux'}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-[var(--ar-fs-sm)]">
            <div className="flex items-center justify-between rounded-[var(--ar-radius-sm)] border border-[var(--ar-border)] bg-[var(--ar-surface-subtle)] p-3.5">
              <div>
                <div className="text-[12px] text-[var(--ar-text-muted)]">
                  {t('set.currentVersion')}
                </div>
                <div className="font-mono-num mt-0.5 text-[16px] font-semibold">
                  v{versionInfo?.version || session?.version || '0.0.1'}
                </div>
              </div>
              <Badge variant="success">{t('set.upToDate')}</Badge>
            </div>
            <div className="rounded-[var(--ar-radius-sm)] border border-[var(--ar-border)] p-3.5 text-[var(--ar-text-secondary)]">
              {versionInfo?.release_notes ||
                'Armilore v0.0.1 — Single-binary Rust backend + React 19 + Tailwind CSS v4 + shadcn/ui.'}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </TooltipProvider>
  );
}
