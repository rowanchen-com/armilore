import {
  Activity,
  Archive,
  Box,
  Clock,
  Cpu,
  Database,
  FileCode2,
  FolderOpen,
  Globe,
  LayoutGrid,
  ListChecks,
  Menu,
  Moon,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  ScrollText,
  Search,
  Server,
  Settings,
  Shield,
  Store,
  Sun,
  Terminal,
  ArrowUpCircle,
  LogOut,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export interface NavItem {
  path: string;
  labelKey: string;
  icon: LucideIcon;
  /** Requires the admin role; hidden from non-admin navigation. */
  adminOnly?: boolean;
}

export interface NavGroup {
  labelKey: string;
  items: NavItem[];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    labelKey: 'nav.group.workspace',
    items: [
      { path: '/', labelKey: 'nav.dashboard', icon: LayoutGrid },
      { path: '/apps', labelKey: 'nav.apps', icon: Store },
      { path: '/monitor', labelKey: 'nav.monitor', icon: Activity },
    ],
  },
  {
    labelKey: 'nav.group.services',
    items: [
      { path: '/websites', labelKey: 'nav.websites', icon: Globe },
      { path: '/runtimes', labelKey: 'nav.runtimes', icon: FileCode2 },
      { path: '/databases', labelKey: 'nav.databases', icon: Database, adminOnly: true },
      { path: '/containers', labelKey: 'nav.containers', icon: Box, adminOnly: true },
    ],
  },
  {
    labelKey: 'nav.group.ops',
    items: [
      { path: '/files', labelKey: 'nav.files', icon: FolderOpen, adminOnly: true },
      { path: '/terminal', labelKey: 'nav.terminal', icon: Terminal, adminOnly: true },
      { path: '/schedules', labelKey: 'nav.schedules', icon: Clock, adminOnly: true },
      { path: '/firewall', labelKey: 'nav.firewall', icon: Shield, adminOnly: true },
      { path: '/system', labelKey: 'nav.system', icon: Cpu },
      { path: '/nodes', labelKey: 'nav.nodes', icon: Server, adminOnly: true },
      { path: '/backups', labelKey: 'nav.backups', icon: Archive, adminOnly: true },
    ],
  },
  {
    labelKey: 'nav.group.system',
    items: [
      { path: '/tasks', labelKey: 'nav.tasks', icon: ListChecks, adminOnly: true },
      { path: '/logs', labelKey: 'nav.logs', icon: ScrollText, adminOnly: true },
      { path: '/mcp', labelKey: 'nav.mcp', icon: Network, adminOnly: true },
      { path: '/settings', labelKey: 'nav.settings', icon: Settings },
    ],
  },
];

/** Filter navigation to the items the current role may access, dropping empty groups. */
export function getVisibleNavGroups(isAdmin: boolean): NavGroup[] {
  return NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => isAdmin || !item.adminOnly),
  })).filter((group) => group.items.length > 0);
}

export {
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  Sun,
  ArrowUpCircle,
  LogOut,
  X,
};
