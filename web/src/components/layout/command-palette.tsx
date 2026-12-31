import { useEffect, useState } from 'react';
import {
  GlobeHemisphereEast,
  HardDrives,
  MoonStars,
  Storefront,
  Sun,
} from '@phosphor-icons/react';
import { useNavigate } from 'react-router';

import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from '@/components/ui/command';
import { getVisibleNavGroups } from '@/config/navigation';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { useTheme } from '@/hooks/use-theme';
import {
  agentPath,
  isAgentTarget,
  useTargetPath,
  type AgentTarget,
  type HostNode,
} from '@/lib/agent-target';
import { apiRequest } from '@/lib/api';

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface PaletteSite {
  id: number;
  name: string;
  primary_domain: string;
}

interface PaletteApp {
  install_id: number;
  package: string;
  app_name: string;
  name: string;
  version: string;
}

interface PaletteResources {
  sites: PaletteSite[];
  apps: PaletteApp[];
  nodes: (HostNode & AgentTarget)[];
}

/** Ctrl/Cmd+K global palette: pages, live websites/apps/nodes, and quick actions. */
export function CommandPalette({ open, onOpenChange }: CommandPaletteProps) {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const { dark, toggleDark } = useTheme();
  const navigate = useNavigate();
  const targetPath = useTargetPath();
  const [resources, setResources] = useState<PaletteResources>({
    sites: [],
    apps: [],
    nodes: [],
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onOpenChange]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const opts = { silent: true, signal: controller.signal };
    const fetchOptional = <T,>(path: string) =>
      apiRequest<T>(path, opts).catch(() => null);

    void Promise.all([
      fetchOptional<PaletteSite[]>('/websites'),
      fetchOptional<PaletteApp[]>('/apps/installed'),
      isAdmin ? fetchOptional<HostNode[]>('/nodes') : Promise.resolve(null),
    ]).then(([sites, apps, nodes]) => {
      if (controller.signal.aborted) return;
      setResources({
        sites: Array.isArray(sites) ? sites : [],
        apps: Array.isArray(apps) ? apps : [],
        nodes: Array.isArray(nodes) ? nodes.filter(isAgentTarget) : [],
      });
    });

    return () => controller.abort();
  }, [open, isAdmin]);

  function go(path: string) {
    navigate(path);
    onOpenChange(false);
  }

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('common.search')}
      description={t('common.search')}
    >
      <CommandInput placeholder={t('common.search')} />
      <CommandList>
        <CommandEmpty>{t('common.empty')}</CommandEmpty>
        {getVisibleNavGroups(isAdmin).map((group) => {
          const groupLabel = t(group.labelKey);
          return (
            <CommandGroup key={group.labelKey} heading={groupLabel}>
              {group.items.map((item) => {
                const Icon = item.icon;
                const label = t(item.labelKey);
                return (
                  <CommandItem
                    key={item.path}
                    value={`${label} ${item.path} ${groupLabel}`}
                    onSelect={() => go(targetPath(item.path))}
                  >
                    <Icon />
                    <span className="truncate">{label}</span>
                    <CommandShortcut>{groupLabel}</CommandShortcut>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          );
        })}

        {resources.sites.length > 0 && (
          <CommandGroup heading={t('nav.websites')}>
            {resources.sites.map((site) => (
              <CommandItem
                key={`site-${site.id}`}
                value={`${site.primary_domain} ${site.name} ${t('nav.websites')}`}
                onSelect={() =>
                  go('/websites?' + new URLSearchParams({ domain: site.primary_domain }))
                }
              >
                <GlobeHemisphereEast />
                <span className="truncate">{site.primary_domain}</span>
                {site.name && site.name !== site.primary_domain && (
                  <CommandShortcut className="max-w-36 truncate">{site.name}</CommandShortcut>
                )}
              </CommandItem>
            ))}
          </CommandGroup>
        )}

        {resources.apps.length > 0 && (
          <CommandGroup heading={t('nav.apps')}>
            {resources.apps.map((app) => (
              <CommandItem
                key={`app-${app.install_id}`}
                value={`${app.app_name} ${app.name} ${app.package} ${app.version} ${t('nav.apps')}`}
                onSelect={() =>
                  go(
                    '/apps?' +
                      new URLSearchParams({
                        focus: app.package,
                        instance: String(app.install_id),
                      }),
                  )
                }
              >
                <Storefront />
                <span className="truncate">
                  {app.app_name}
                  {app.name && app.name !== app.package ? ` (${app.name})` : ''}
                </span>
                {app.version && <CommandShortcut className="font-mono">{app.version}</CommandShortcut>}
              </CommandItem>
            ))}
          </CommandGroup>
        )}

        {resources.nodes.length > 0 && (
          <CommandGroup heading={t('nav.nodes')}>
            {resources.nodes.map((node) => (
              <CommandItem
                key={`node-${node.id}`}
                value={`${node.name} ${node.host} ${node.group} ${t('nav.nodes')}`}
                onSelect={() => go(agentPath('/', node))}
              >
                <HardDrives />
                <span className="truncate">{node.name}</span>
                <CommandShortcut className="font-mono">{node.host}</CommandShortcut>
              </CommandItem>
            ))}
          </CommandGroup>
        )}

        <CommandGroup heading={t('common.actions')}>
          <CommandItem
            value={`${t('common.toggleTheme')} theme dark light`}
            onSelect={() => {
              toggleDark();
              onOpenChange(false);
            }}
          >
            {dark ? <Sun /> : <MoonStars />}
            <span>{t('common.toggleTheme')}</span>
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
