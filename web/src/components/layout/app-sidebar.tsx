import { startTransition, useState } from 'react';
import { SidebarSimple, X } from '@phosphor-icons/react';
import { useLocation, useNavigate } from 'react-router';

import armiloreLogo from '@/assets/armilore.svg';
import { useSidebarItems } from '@/hooks/use-sidebar-items';
import { isNavPathActive, type NavItem } from '@/config/navigation';
import { useTargetPath } from '@/lib/agent-target';
import { preloadRoute } from '@/lib/route-preload';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

/** Fixed-width slot inside the 8px-inset pill; keeps icons at 0px horizontal drift on collapse. */
const ICON_SLOT =
  'inline-flex w-[calc(var(--sidebar-width-collapsed)-16px)] shrink-0 items-center justify-center';
const LABEL =
  '-ml-[6px] min-w-0 truncate pr-1 transition-opacity duration-150 group-data-[collapsed=true]/sidebar:opacity-0 motion-reduce:transition-none';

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
  const { branding } = useAuth();
  const location = useLocation();
  const [hint, setHint] = useState<string>();
  const navigate = useNavigate();
  const targetPath = useTargetPath();
  const { groups } = useSidebarItems();
  const settings = groups.flatMap((group) => group.items).find((item) => item.path === '/settings');
  const navGroups = groups
    .map((group) => ({ ...group, items: group.items.filter((item) => item !== settings) }))
    .filter((group) => group.items.length > 0);

  const go = (path: string) => {
    setHint(undefined);
    preloadRoute(path);
    startTransition(() => {
      navigate(targetPath(path));
    });
    onNavigate?.();
  };

  const renderItem = (item: NavItem) => {
    const Icon = item.icon;
    const label = t(item.labelKey);
    const active = isNavPathActive(item.path, location.pathname);
    const button = (
      <button
        key={collapsed ? undefined : item.path}
        type="button"
        aria-current={active ? 'page' : undefined}
        aria-label={label}
        data-active={active}
        onMouseEnter={() => preloadRoute(item.path)}
        onFocus={() => preloadRoute(item.path)}
        onPointerDown={() => preloadRoute(item.path)}
        onClick={() => go(item.path)}
        className="group/nav relative flex min-h-control min-w-0 flex-1 cursor-pointer items-center overflow-hidden rounded-[9px] text-left text-sm font-medium text-subtle-foreground transition-colors duration-150 hover:bg-black/[0.045] hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary data-[active=true]:bg-card data-[active=true]:font-semibold data-[active=true]:text-foreground data-[active=true]:shadow-[0_1px_3px_rgba(16,18,24,0.07),0_0_0_1px_rgba(16,18,24,0.04)] dark:hover:bg-white/[0.05] dark:data-[active=true]:bg-accent dark:data-[active=true]:text-foreground dark:data-[active=true]:shadow-none dark:data-[active=true]:ring-1 dark:data-[active=true]:ring-white/[0.08]"
      >
        <span className={ICON_SLOT}>
          <Icon className="size-[19px] shrink-0 text-muted-foreground transition-colors group-hover/nav:text-foreground group-data-[active=true]/nav:text-primary" />
        </span>
        <span
          className={collapsed ? LABEL : '-ml-[6px] min-w-0 wrap-anywhere py-1 pr-1 leading-5'}
          title={collapsed ? undefined : label}
        >
          {label}
        </span>
      </button>
    );
    return collapsed ? (
      <Tooltip
        key={item.path}
        disableHoverableContent
        open={hint === item.path}
        onOpenChange={(open) =>
          setHint((current) => (open ? item.path : current === item.path ? undefined : current))
        }
      >
        <TooltipTrigger asChild>{button}</TooltipTrigger>
        {hint === item.path && (
          <TooltipContent side="right" className="pointer-events-none">
            {label}
          </TooltipContent>
        )}
      </Tooltip>
    ) : (
      button
    );
  };

  return (
    <div
      data-collapsed={collapsed}
      className="group/sidebar flex h-full flex-col bg-shell text-subtle-foreground select-none"
    >
      {/* Brand Header */}
      <div className="flex h-topbar shrink-0 items-center px-[8px] pt-2">
        <button
          type="button"
          onClick={() => go('/')}
          className="flex h-full flex-1 cursor-pointer items-center overflow-hidden rounded-md focus-visible:outline-none"
        >
          <span className={ICON_SLOT}>
            <img
              src={branding.logo || armiloreLogo}
              alt={branding.name}
              className="size-[26px] shrink-0"
            />
          </span>
          <span className={`${LABEL} text-title font-semibold tracking-[-0.02em] text-foreground`}>
            {branding.name}
          </span>
        </button>
        {drawer && (
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="mr-1 inline-flex size-8 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X weight="bold" className="size-4" />
          </button>
        )}
      </div>

      <nav
        aria-label={t('nav.modules')}
        onScroll={() => setHint(undefined)}
        className="sidebar-scroll min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-[8px] py-2.5"
      >
        {navGroups.map((group, index) => (
          <div key={group.labelKey} className={index > 0 ? 'mt-3.5' : undefined}>
            <div className="relative min-h-[23px] overflow-hidden group-data-[collapsed=true]/sidebar:h-[23px]">
              <div className="wrap-anywhere pl-[15px] pb-1 text-xs font-semibold tracking-normal text-muted-foreground uppercase transition-opacity duration-150 group-data-[collapsed=true]/sidebar:opacity-0 motion-reduce:transition-none">
                {t(group.labelKey)}
              </div>
              <div
                aria-hidden
                className="absolute inset-x-2 top-2 h-px bg-border opacity-0 transition-opacity group-data-[collapsed=true]/sidebar:opacity-100 motion-reduce:transition-none"
              />
            </div>
            <div className="space-y-0.5">
              {group.items.map((item) => (
                <div key={item.path} className="flex">
                  {renderItem(item)}
                </div>
              ))}
            </div>
          </div>
        ))}
      </nav>

      {/* Reserve both rows so a scrolled-to-end menu never jumps during collapse. */}
      <div
        className={`relative flex shrink-0 items-end px-[8px] pb-[8px] ${drawer ? 'pt-2' : 'h-[calc(2*var(--control-height)+12px)]'}`}
      >
        <div
          className={`flex min-w-0 flex-1 transition-[margin-right] duration-200 ease-snappy motion-reduce:transition-none ${drawer ? '' : 'mr-[calc(var(--sidebar-width-collapsed)-16px)] group-data-[collapsed=true]/sidebar:mr-0'}`}
        >
          {settings && renderItem(settings)}
        </div>
        {!drawer && (
          <button
            type="button"
            onClick={() => {
              setHint(undefined);
              onToggleCollapsed?.();
            }}
            aria-expanded={!collapsed}
            aria-label={collapsed ? t('nav.expand') : t('nav.collapse')}
            title={collapsed ? t('nav.expand') : t('nav.collapse')}
            className={`${ICON_SLOT} absolute right-[8px] bottom-[8px] h-control cursor-pointer rounded-[9px] text-muted-foreground transition-[transform,translate,background-color] duration-200 ease-snappy hover:bg-accent hover:text-foreground focus-visible:outline-2 group-data-[collapsed=true]/sidebar:-translate-y-[calc(var(--control-height)+2px)] motion-reduce:transition-none`}
          >
            <SidebarSimple className="size-[18px] group-data-[collapsed=true]/sidebar:rotate-180" />
          </button>
        )}
      </div>
    </div>
  );
}
