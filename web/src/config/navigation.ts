import {
  Archive,
  Certificate,
  ClockClockwise,
  CodeBlock,
  Cpu,
  Cube,
  Database,
  FolderOpen,
  Gauge,
  GearSix,
  GlobeHemisphereEast,
  Graph,
  HardDrives,
  ListChecks,
  Scroll,
  ShieldCheck,
  SquaresFour,
  Storefront,
  TerminalWindow,
  type Icon,
} from '@phosphor-icons/react';

import type { MessageKey } from '@/lib/i18n';

export const PROJECT_URL = 'https://github.com/armilore/armilore';

export interface NavItem {
  path: string;
  labelKey: MessageKey;
  icon: Icon;
  /** Requires the admin role; hidden from non-admin navigation. */
  adminOnly?: boolean;
}

interface NavGroup {
  labelKey: MessageKey;
  items: NavItem[];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    labelKey: 'nav.group.workspace',
    items: [
      { path: '/', labelKey: 'nav.dashboard', icon: SquaresFour },
      { path: '/monitor', labelKey: 'nav.monitor', icon: Gauge },
      { path: '/apps', labelKey: 'nav.apps', icon: Storefront },
    ],
  },
  {
    labelKey: 'nav.group.services',
    items: [
      { path: '/websites', labelKey: 'nav.websites', icon: GlobeHemisphereEast },
      { path: '/runtimes', labelKey: 'nav.runtimes', icon: CodeBlock, adminOnly: true },
      { path: '/certificates', labelKey: 'nav.certificates', icon: Certificate },
      { path: '/databases', labelKey: 'nav.databases', icon: Database, adminOnly: true },
      { path: '/containers', labelKey: 'nav.containers', icon: Cube, adminOnly: true },
    ],
  },
  {
    labelKey: 'nav.group.ops',
    items: [
      { path: '/files', labelKey: 'nav.files', icon: FolderOpen, adminOnly: true },
      { path: '/terminal', labelKey: 'nav.terminal', icon: TerminalWindow, adminOnly: true },
      { path: '/schedules', labelKey: 'nav.schedules', icon: ClockClockwise, adminOnly: true },
      { path: '/firewall', labelKey: 'nav.firewall', icon: ShieldCheck, adminOnly: true },
      { path: '/system', labelKey: 'nav.system', icon: Cpu },
      { path: '/nodes', labelKey: 'nav.nodes', icon: HardDrives, adminOnly: true },
      { path: '/backups', labelKey: 'nav.backups', icon: Archive, adminOnly: true },
    ],
  },
  {
    labelKey: 'nav.group.system',
    items: [
      { path: '/tasks', labelKey: 'nav.tasks', icon: ListChecks, adminOnly: true },
      { path: '/logs', labelKey: 'nav.logs', icon: Scroll, adminOnly: true },
      { path: '/mcp', labelKey: 'nav.mcp', icon: Graph, adminOnly: true },
      { path: '/settings', labelKey: 'nav.settings', icon: GearSix },
    ],
  },
];

/** Navigation filtered to what the current role may open; empty groups are dropped. */
export function getVisibleNavGroups(isAdmin: boolean, menu = false): NavGroup[] {
  return NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter(
      (item) => (!menu || item.path !== '/tasks') && (isAdmin || !item.adminOnly),
    ),
  })).filter((group) => group.items.length > 0);
}

/** True when `pathname` belongs to the nav entry at `path` (the dashboard only matches `/`). */
export function isNavPathActive(path: string, pathname: string): boolean {
  return path === '/' ? pathname === '/' : pathname.startsWith(path);
}
