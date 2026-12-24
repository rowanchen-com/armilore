import { PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router';

import armiloreLogo from '@/assets/armilore.svg';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { getVisibleNavGroups, isNavPathActive } from '@/config/navigation';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';

/** Fixed-width slot that keeps icons from drifting horizontally while the sidebar collapses. */
const ICON_SLOT = 'inline-flex w-sidebar-collapsed shrink-0 items-center justify-center';
const LABEL =
  'max-w-[180px] overflow-hidden whitespace-nowrap opacity-100 transition-[opacity,max-width] duration-200 ease-snappy group-data-[collapsed=true]/sidebar:pointer-events-none group-data-[collapsed=true]/sidebar:max-w-0 group-data-[collapsed=true]/sidebar:opacity-0';

interface AppSidebarProps {
  collapsed: boolean;
  /** Rendered inside the mobile drawer: shows a close button and hides the collapse toggle. */
  drawer?: boolean;
  onNavigate?: () => void;
  onClose?: () => void;
  onToggleCollapsed?: () => void;
}

export function AppSidebar({
  collapsed,
  drawer = false,
  onNavigate,
  onClose,
  onToggleCollapsed,
}: AppSidebarProps) {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const navGroups = getVisibleNavGroups(isAdmin);

  const go = (path: string) => {
    navigate(path);
    onNavigate?.();
  };

  return (
    <div
      data-collapsed={collapsed}
      className="group/sidebar flex h-full flex-col border-r bg-card select-none"
    >
      <div className="flex h-topbar shrink-0 items-center border-b">
        <button
          type="button"
          onClick={() => go('/')}
          className="flex h-full flex-1 cursor-pointer items-center overflow-hidden"
        >
          <span className={ICON_SLOT}>
            <img src={armiloreLogo} alt="Armilore" className="size-[26px] shrink-0" />
          </span>
          <span className={`${LABEL} text-title font-semibold tracking-tight`}>Armilore</span>
        </button>
        {drawer && (
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="mr-3 inline-flex size-8 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:bg-accent"
          >
            <X className="size-4" />
          </button>
        )}
      </div>

      <nav className="flex-1 overflow-y-auto py-2.5">
        {navGroups.map((group, index) => (
          <div key={group.labelKey} className={index > 0 ? 'mt-3' : undefined}>
            {collapsed ? (
              index > 0 && <div className="mx-3 my-2 h-px bg-border" />
            ) : (
              <div className="px-4 pb-1.5 text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
                {t(group.labelKey)}
              </div>
            )}
            <div className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                const label = t(item.labelKey);
                const button = (
                  <button
                    key={item.path}
                    type="button"
                    data-active={isNavPathActive(item.path, location.pathname)}
                    onClick={() => go(item.path)}
                    className="relative flex h-[38px] w-full cursor-pointer items-center text-left text-sm font-medium text-subtle-foreground transition-colors hover:bg-accent hover:text-foreground data-[active=true]:bg-primary/10 data-[active=true]:font-semibold data-[active=true]:text-primary data-[active=true]:before:absolute data-[active=true]:before:inset-y-[7px] data-[active=true]:before:left-0 data-[active=true]:before:w-[3px] data-[active=true]:before:rounded-r-[3px] data-[active=true]:before:bg-primary data-[active=true]:before:content-[''] dark:data-[active=true]:bg-primary/16"
                  >
                    <span className={ICON_SLOT}>
                      <Icon className="size-[18px] shrink-0" />
                    </span>
                    <span className={LABEL}>{label}</span>
                  </button>
                );
                if (!collapsed || drawer) return button;
                return (
                  <Tooltip key={item.path}>
                    <TooltipTrigger asChild>{button}</TooltipTrigger>
                    <TooltipContent side="right">{label}</TooltipContent>
                  </Tooltip>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      {!drawer && (
        <div className="flex h-footer shrink-0 items-center border-t">
          <button
            type="button"
            onClick={onToggleCollapsed}
            title={collapsed ? t('nav.expand') : t('nav.collapse')}
            className="flex h-full w-full cursor-pointer items-center text-sm text-subtle-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <span className={ICON_SLOT}>
              {collapsed ? (
                <PanelLeftOpen className="size-[17px]" />
              ) : (
                <PanelLeftClose className="size-[17px]" />
              )}
            </span>
            <span className={LABEL}>{collapsed ? t('nav.expand') : t('nav.collapse')}</span>
          </button>
        </div>
      )}
    </div>
  );
}
