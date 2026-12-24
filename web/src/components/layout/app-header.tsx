import { useEffect, useState } from 'react';
import { LogOut, Menu, Moon, RefreshCw, Search, Sun } from 'lucide-react';
import { useNavigate } from 'react-router';

import { LanguageMenu } from '@/components/language-menu';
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
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { useTheme } from '@/hooks/use-theme';
import { api } from '@/lib/api';

interface AppHeaderProps {
  currentNav: NavItem;
  mobile: boolean;
  onOpenMenu: () => void;
  onOpenSearch: () => void;
  onRefresh: () => void;
}

export function AppHeader({
  currentNav,
  mobile,
  onOpenMenu,
  onOpenSearch,
  onRefresh,
}: AppHeaderProps) {
  const { t } = useI18n();
  const { dark, toggleDark } = useTheme();
  const { session, logout } = useAuth();
  const navigate = useNavigate();
  const [hostname, setHostname] = useState('');

  useEffect(() => {
    api
      .get<{ host?: { hostname?: string } }>('/system/info', true)
      .then((info) => setHostname(info?.host?.hostname ?? ''))
      .catch(() => {});
  }, []);

  const username = session?.user.username ?? '';

  return (
    <header className="flex h-topbar shrink-0 items-center justify-between gap-3 border-b bg-card px-4">
      <div className="flex min-w-0 items-center gap-2.5">
        {mobile && (
          <Button variant="ghost" size="icon-sm" onClick={onOpenMenu} aria-label={t('common.menu')}>
            <Menu className="size-5" />
          </Button>
        )}
        {!mobile && hostname && (
          <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
            <span className="size-2 rounded-full bg-success" />
            <span className="font-mono tabular-nums">{hostname}</span>
            <span>/</span>
          </span>
        )}
        <h1 className="truncate text-title font-semibold">{t(currentNav.labelKey)}</h1>
      </div>

      <div className="flex items-center gap-2">
        {!mobile && (
          <button
            type="button"
            onClick={onOpenSearch}
            className="inline-flex h-control w-[240px] cursor-pointer items-center justify-between gap-2 rounded-md border bg-muted px-3 text-sm text-muted-foreground transition-colors hover:border-border-strong"
          >
            <span className="inline-flex min-w-0 items-center gap-2">
              <Search className="size-4 shrink-0" />
              <span className="truncate">{t('common.search')}</span>
            </span>
            <KbdGroup>
              <Kbd>Ctrl</Kbd>
              <Kbd>K</Kbd>
            </KbdGroup>
          </button>
        )}

        <Button variant="outline" size="icon" onClick={onRefresh} title={t('common.refresh')}>
          <RefreshCw />
        </Button>

        <LanguageMenu compact={mobile} />

        <Button
          variant="outline"
          size="icon"
          onClick={toggleDark}
          aria-label={t('common.toggleTheme')}
        >
          {dark ? <Sun /> : <Moon />}
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" className="gap-2 px-2.5">
              <span className="inline-flex size-6 items-center justify-center rounded-sm bg-primary/10 text-xs font-semibold text-primary uppercase">
                {username.slice(0, 1)}
              </span>
              {!mobile && <span className="max-w-[100px] truncate">{username}</span>}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[168px]">
            <DropdownMenuItem onSelect={() => navigate('/settings')}>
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
              {t('nav.logout')}
              <LogOut className="size-3.5" />
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
