import { GearSix, List, MagnifyingGlass, MoonStars, SignOut, Sun } from '@phosphor-icons/react';
import { useNavigate } from 'react-router';

import { UploadIndicator } from '@/components/files/upload-status';
import { TaskWindow } from '@/components/tasks/task-window';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Kbd, KbdGroup } from '@/components/ui/kbd';
import type { NavItem } from '@/config/navigation';
import { useTheme } from '@/hooks/use-theme';
import { useTargetPath, type AgentTarget } from '@/lib/agent-target';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { cn } from '@/lib/utils';

interface AppHeaderProps {
  targetSelector?: React.ReactNode;
  nodes: AgentTarget[];
  selected?: AgentTarget;
  currentNav: NavItem;
  mobile: boolean;
  onOpenMenu: () => void;
  onOpenSearch: () => void;
}

export function AppHeader({
  targetSelector,
  nodes,
  selected,
  currentNav,
  mobile,
  onOpenMenu,
  onOpenSearch,
}: AppHeaderProps) {
  const { t } = useI18n();
  const { dark, toggleDark } = useTheme();
  const { session, isAdmin, logout } = useAuth();
  const navigate = useNavigate();
  const targetPath = useTargetPath();

  const username = session?.user.username ?? '';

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
            'w-control justify-center px-0 @min-[1060px]:w-auto @min-[1060px]:min-w-[240px] @min-[1060px]:justify-between @min-[1060px]:gap-3 @min-[1060px]:px-3',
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
      {isAdmin && <TaskWindow nodes={nodes} selected={selected} mobile={mobile} />}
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
