import type { MessageKey } from '@/lib/i18n';

export interface FileEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  mode?: string;
  modified: number;
}

export interface FileListResponse {
  path: string;
  parent: string;
  supports_chmod?: boolean;
  entries: FileEntry[];
}

export interface FileVersion {
  id: string;
  path: string;
  time: number;
  history: boolean;
}

export interface EditingFile {
  path: string;
  content: string;
  revision: string;
}

export type NameAction = 'mkdir' | 'create' | 'rename';
export type TransferAction = 'copy' | 'move';

export const NAME_ACTION_LABELS: Record<NameAction, MessageKey> = {
  mkdir: 'fs.mkdir',
  create: 'fs.create',
  rename: 'fs.rename',
};

export function isArchiveName(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower.endsWith('.tar.gz') ||
    lower.endsWith('.tgz') ||
    lower.endsWith('.tar') ||
    lower.endsWith('.zip')
  );
}

export function buildBreadcrumbs(fullPath: string): { label: string; path: string }[] {
  if (!fullPath) return [];
  const isWindows = /^[A-Za-z]:/.test(fullPath);
  if (isWindows) {
    const normalized = fullPath.replace(/\//g, '\\').replace(/\\+$/, '');
    const parts = normalized.split('\\').filter(Boolean);
    const crumbs: { label: string; path: string }[] = [];
    parts.forEach((seg, idx) => {
      const joined = idx === 0 ? `${seg}\\` : parts.slice(0, idx + 1).join('\\');
      crumbs.push({ label: seg, path: joined });
    });
    return crumbs;
  }
  const parts = fullPath.split('/').filter(Boolean);
  const crumbs: { label: string; path: string }[] = [{ label: '/', path: '/' }];
  parts.forEach((seg, idx) => {
    crumbs.push({ label: seg, path: '/' + parts.slice(0, idx + 1).join('/') });
  });
  return crumbs;
}

export function parseModeBits(octalStr: string): number {
  const parsed = Number.parseInt(octalStr.replace(/^0+/, '') || '644', 8);
  return Number.isNaN(parsed) ? 0o644 : parsed & 0o777;
}
