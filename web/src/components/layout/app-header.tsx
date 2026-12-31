import { startTransition } from 'react';
import {
  ArrowsClockwise,
  Check,
  GearSix,
  List,
  MagnifyingGlass,
  MoonStars,
  SignOut,
  Sun,
} from '@phosphor-icons/react';
import { useLocation, useNavigate } from 'react-router';

import armiloreLogo from '@/assets/armilore.svg';
import { UploadIndicator } from '@/components/files/upload-status';
import { TaskWindow } from '@/components/tasks/task-window';
import { LanguageMenu } from '@/components/layout/language-menu';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Kbd, KbdGroup } from '@/components/ui/kbd';
import { getVisibleNavGroups, isNavPathActive, type NavItem } from '@/config/navigation';
import { LAYOUTS } from '@/config/appearance';
import { useTheme } from '@/hooks/use-theme';
import { useTargetPath, type AgentTarget } from '@/lib/agent-target';
import { preloadRoute } from '@/lib/route-preload';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';

import { cn } from '@/lib/utils';

interface AppHeaderProps {
  targetSelector?: React.ReactNode;
  nodes: AgentTarget[];
  selected?: AgentTarget;
  currentNav: NavItem;
  mobile: boolean;
  topNavMode?: boolean;
  onOpenMenu: () => void;
  onOpenSearch: () => void;
  onRefresh: () => void;
}

export function AppHeader({
  targetSelector,
  nodes,
  selected,
  currentNav,
  mobile,
  topNavMode = false,
  onOpenMenu,
  onOpenSearch,
  onRefresh,
}: AppHeaderProps) {
  const { t } = useI18n();
  const { dark, toggleDark, layout, setLayout } = useTheme();
  const { branding, session, isAdmin, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const targetPath = useTargetPath();

  const username = session?.user.username ?? '';
  const navGroups = getVisibleNavGroups(isAdmin, true);
  const activeGroup =
    navGroups.find((g) => g.items.some((item) => isNavPathActive(item.path, location.pathname))) ??
    navGroups[0];

  const ActiveLayoutIcon = LAYOUTS.find((opt) => opt.id === layout)?.icon ?? LAYOUTS[0].icon;

  const rightTools = (
    <div className="flex shrink-0 items-center gap-1">
      {!mobile && targetSelector}
      {!mobile && (
        <button
          type="button"
          onClick={onOpenSearch}
          title={t('common.search')}
          className={cn(
            'mr-1.5 inline-flex h-control cursor-pointer items-center rounded-[8px] border border-border bg-muted/50 text-xs text-muted-foreground transition-colors hover:border-border-strong hover:bg-muted/80 hover:text-foreground',
            'w-control justify-center px-0 @min-[1060px]:w-auto @min-[1060px]:justify-between @min-[1060px]:gap-3 @min-[1060px]:px-3',
            topNavMode ? '@min-[1060px]:min-w-[180px]' : '@min-[1060px]:min-w-[240px]',
          )}
        >
          <span className="inline-flex items-center gap-2 whitespace-nowrap">
            <MagnifyingGlass className="size-4 shrink-0" />
            <span className="hidden @min-[1060px]:inline">{t('common.search')}</span>
          </span>
          <KbdGroup className="hidden shrink-0 @min-[1060px]:inline-flex">
            <Kbd>Ctrl</Kbd>
            <Kbd>K</Kbd>
          </KbdGroup>
        </button>
      )}

      {isAdmin && <UploadIndicator />}
      {isAdmin && <TaskWindow nodes={nodes} selected={selected} />}
      <Button
        variant="ghost"
        size="icon"
        onClick={onRefresh}
        title={t('common.refresh')}
        aria-label={t('common.refresh')}
      >
        <ArrowsClockwise weight="regular" className="size-[18px]" />
      </Button>

      {!mobile && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              title={t('set.layout')}
              aria-label={t('set.layout')}
            >
              <ActiveLayoutIcon className="size-[18px]" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[180px]">
            <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">
              {t('set.layout')}
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            {LAYOUTS.map((opt) => {
              const Icon = opt.icon;
              return (
                <DropdownMenuItem
                  key={opt.id}
                  onSelect={() => setLayout(opt.id)}
                  className="justify-between"
                >
                  <span className="inline-flex items-center gap-2">
                    <Icon className="size-4 text-muted-foreground" />
                    <span>{t(opt.labelKey)}</span>
                  </span>
                  {layout === opt.id && <Check weight="bold" className="size-3.5 text-primary" />}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      <LanguageMenu compact={mobile} />

      <Button
        variant="ghost"
        size="icon"
        onClick={toggleDark}
        title={t('common.toggleTheme')}
        aria-label={t('common.toggleTheme')}
      >
        {dark ? <Sun className="size-[18px]" /> : <MoonStars className="size-[18px]" />}
      </Button>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" aria-label={username} className="ml-0.5 gap-2 px-2">
            <span className="inline-flex size-6.5 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground uppercase">
              {username.slice(0, 1)}
            </span>
            {!mobile && (
              <span className="hidden max-w-[100px] truncate text-sm font-medium @min-[950px]:inline">
                {username}
              </span>
            )}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-[172px]">
          <DropdownMenuItem onSelect={() => navigate(targetPath('/settings'))}>
            <GearSix weight="regular" />
            {t('nav.settings')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onSelect={async () => {
              await logout();
              navigate('/login', { replace: true });
            }}
          >
            <SignOut weight="regular" />
            {t('nav.logout')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );

  if (topNavMode && !mobile) {
    return (
      <div className="shrink-0 bg-background">
        <header className="@container flex h-topbar items-center justify-between gap-4 border-b border-border/80 px-6">
          <div className="flex min-w-0 items-center gap-4">
            <button
              type="button"
              onClick={() => navigate(targetPath('/'))}
              className="flex shrink-0 cursor-pointer items-center gap-2.5 rounded-md focus-visible:outline-none"
            >
              <img
                src={branding.logo || armiloreLogo}
                alt={branding.name}
                className="size-[26px] shrink-0"
              />
              <span
                title={branding.name}
                className="max-w-[min(15vw,220px)] truncate text-title font-semibold tracking-[-0.02em] text-foreground"
              >
                {branding.name}
              </span>
            </button>

            <span className="h-4 w-px bg-border" aria-hidden="true" />

            <nav
              className="flex min-w-0 items-center gap-1 overflow-x-auto"
              aria-label={t('nav.modules')}
            >
              {navGroups.map((group) => {
                const isCurrentGroup = group.labelKey === activeGroup?.labelKey;
                const firstTarget = group.items[0]?.path ?? '/';
                return (
                  <button
                    key={group.labelKey}
                    aria-current={isCurrentGroup ? 'true' : undefined}
                    type="button"
                    onMouseEnter={() => preloadRoute(firstTarget)}
                    onFocus={() => preloadRoute(firstTarget)}
                    onClick={() => {
                      if (!isCurrentGroup) {
                        preloadRoute(firstTarget);
                        startTransition(() => navigate(targetPath(firstTarget)));
                      }
                    }}
                    className={cn(
                      'shrink-0 cursor-pointer rounded-[8px] px-3 py-1.5 text-sm font-medium whitespace-nowrap transition-colors',
                      isCurrentGroup
                        ? 'bg-primary text-primary-foreground'
                        : 'text-subtle-foreground hover:bg-muted hover:text-foreground',
                    )}
                  >
                    {t(group.labelKey)}
                  </button>
                );
              })}
            </nav>
          </div>

          {rightTools}
        </header>

        {activeGroup && (
          <nav
            className="flex h-[44px] items-center gap-1 overflow-x-auto border-b border-border bg-shell/60 px-6"
            aria-label={t(activeGroup.labelKey)}
          >
            {activeGroup.items.map((item) => {
              const Icon = item.icon;
              const active = isNavPathActive(item.path, location.pathname);
              return (
                <button
                  key={item.path}
                  aria-current={active ? 'page' : undefined}
                  type="button"
                  onMouseEnter={() => preloadRoute(item.path)}
                  onFocus={() => preloadRoute(item.path)}
                  onPointerDown={() => preloadRoute(item.path)}
                  onClick={() => {
                    preloadRoute(item.path);
                    startTransition(() => navigate(targetPath(item.path)));
                  }}
                  className={cn(
                    'relative inline-flex h-full shrink-0 cursor-pointer items-center gap-2 px-3 text-sm font-medium transition-colors',
                    active
                      ? 'text-foreground after:absolute after:right-2 after:bottom-0 after:left-2 after:h-[2px] after:rounded-full after:bg-primary'
                      : 'text-subtle-foreground hover:text-foreground',
                  )}
                >
                  <Icon
                    className={cn('size-[18px]', active ? 'text-primary' : 'text-muted-foreground')}
                  />
                  <span>{t(item.labelKey)}</span>
                </button>
              );
            })}
          </nav>
        )}
      </div>
    );
  }

  return (
    <header className="@container flex h-topbar shrink-0 items-center justify-between gap-1 border-b border-border/80 bg-background px-2 sm:gap-3 sm:px-6">
      <div className="flex min-w-0 items-center gap-2">
        {mobile && (
          <Button variant="ghost" size="icon-sm" onClick={onOpenMenu} aria-label={t('common.menu')}>
            <List weight="bold" className="size-5" />
          </Button>
        )}
        {mobile && targetSelector}
        <h1
          className={cn(
            'truncate text-title font-semibold tracking-[-0.015em] text-foreground',
            mobile && targetSelector && 'sr-only',
          )}
        >
          {t(currentNav.labelKey)}
        </h1>
      </div>

      {rightTools}
    </header>
  );
}
