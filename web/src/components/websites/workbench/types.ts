import type { CertItem, Website } from '../types';

export interface Snapshot {
  project: { name: string; port: number } | null;
  content: string;
  revision: string;
  previous_revision: string;
  site_revision: number;
}

export interface WorkbenchProps {
  site: Website;
  certs: CertItem[];
  elapsed: number;
  initialTls: boolean;
  initialDefault?: boolean;
  edit: () => void;
  onClose: () => void;
  onSaved: () => Promise<void>;
}

export type WorkbenchTab =
  | 'domains'
  | 'tls'
  | 'logs'
  | 'general'
  | 'upstreams'
  | 'proxy'
  | 'redirects'
  | 'cache'
  | 'security'
  | 'raw';
