import { SidebarSimple, X } from '@phosphor-icons/react';
import { useLocation, useNavigate } from 'react-router';

import armiloreLogo from '@/assets/armilore.svg';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { getVisibleNavGroups, isNavPathActive } from '@/config/navigation';
import { useTargetPath } from '@/lib/agent-target';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';

/** Fixed-width slot inside the 8px-inset pill; keeps icons at 0px horizontal drift on collapse. */
const ICON_SLOT =
  'inline-flex w-[calc(var(--sidebar-width-collapsed)-16px)] shrink-0 items-center justify-center';
const LABEL =
  '-ml-1.5 max-w-[180px] overflow-hidden whitespace-nowrap opacity-100 transition-[opacity,max-width,margin] duration-200 ease-snappy group-data-[collapsed=true]/sidebar:pointer-events-none group-data-[collapsed=true]/sidebar:ml-0 group-data-[collapsed=true]/sidebar:max-w-0 group-data-[collapsed=true]/sidebar:opacity-0';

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
  const targetPath = useTargetPath();
  const navGroups = getVisibleNavGroups(isAdmin);

  const go = (path: string) => {
    navigate(targetPath(path));
    onNavigate?.();
  };

  return (
    <div
      data-collapsed={collapsed}
      className="group/sidebar flex h-full flex-col bg-shell text-subtle-foreground select-none"
    >
      {/* Brand Header */}
      <div className="flex h-topbar shrink-0 items-center px-2 pt-2">
        <button
          type="button"
          onClick={() => go('/')}
          className="flex h-full flex-1 cursor-pointer items-center overflow-hidden rounded-md focus-visible:outline-none"
        >
          <span className={ICON_SLOT}>
            <img src={armiloreLogo} alt="Armilore" className="size-[26px] shrink-0" />
          </span>
          <span className={`${LABEL} text-title font-semibold tracking-[-0.02em] text-foreground`}>
            Armilore
          </span>
        </button>
        {drawer && (
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="mr-1 inline-flex size-8 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X weight="bold" className="size-4" />
          </button>
        )}
      </div>

      {/* Navigation Groups */}
      <nav className="flex-1 overflow-y-auto px-2 py-2.5">
        {navGroups.map((group, index) => (
          <div key={group.labelKey} className={index > 0 ? 'mt-3.5' : undefined}>
            {collapsed ? (
              index > 0 && <div className="mx-2 my-2 h-px bg-border" />
            ) : (
              <div className="pb-1.5 pl-[15px] text-[11px] font-semibold tracking-[0.06em] text-muted-foreground/85 uppercase">
                {t(group.labelKey)}
              </div>
            )}
            <div className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                const label = t(item.labelKey);
                const active = isNavPathActive(item.path, location.pathname);
                const button = (
                  <button
                    key={item.path}
                    type="button"
                    data-active={active}
                    onClick={() => go(item.path)}
                    className="group/nav relative flex h-[36px] w-full cursor-pointer items-center rounded-[9px] text-left text-[13.5px] font-medium text-subtle-foreground transition-colors duration-150 hover:bg-black/[0.045] hover:text-foreground focus-visible:outline-none data-[active=true]:bg-card data-[active=true]:font-semibold data-[active=true]:text-foreground data-[active=true]:shadow-[0_1px_3px_rgba(16,18,24,0.07),0_0_0_1px_rgba(16,18,24,0.04)] dark:hover:bg-white/[0.05] dark:data-[active=true]:bg-white/[0.09] dark:data-[active=true]:text-foreground dark:data-[active=true]:shadow-none dark:data-[active=true]:ring-1 dark:data-[active=true]:ring-white/[0.08]"
                  >
                    <span className={ICON_SLOT}>
                      <Icon className="size-[19px] shrink-0 text-muted-foreground transition-colors group-hover/nav:text-foreground group-data-[active=true]/nav:text-primary" />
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

      {/* Collapse Toggle */}
      {!drawer && (
        <div className="flex h-footer shrink-0 items-center px-2 pb-2">
          <button
            type="button"
            onClick={onToggleCollapsed}
            title={collapsed ? t('nav.expand') : t('nav.collapse')}
            className="flex h-[32px] w-full cursor-pointer items-center rounded-[8px] text-[13px] text-subtle-foreground transition-colors hover:bg-black/[0.045] hover:text-foreground focus-visible:outline-none dark:hover:bg-white/[0.06]"
          >
            <span className={ICON_SLOT}>
              <SidebarSimple className="size-[18px]" />
            </span>
            <span className={LABEL}>{collapsed ? t('nav.expand') : t('nav.collapse')}</span>
          </button>
        </div>
      )}
    </div>
  );
}
