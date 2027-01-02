import type { PendingUpload } from '@/lib/files/upload-chunks';

export interface FileEntry {
  name: string;
  path: string;
  is_dir: boolean;
  revision?: string | null;
  size: number;
  mode?: string;
  uid?: number | null;
  gid?: number | null;
  modified: number;
}

export interface FileListResponse {
  located?: string;
  start?: number;
  total?: number;
  more?: boolean;
  path: string;
  parent: string;
  supports_chmod?: boolean;
  archive_formats?: string[];
  upload_chunk_bytes?: number;
  pending_uploads?: PendingUpload[];
  entries: FileEntry[];
}

export type RecoveryKind = 'deleted' | 'replaced' | 'history';

export interface FileVersion {
  id: string;
  path: string;
  time: number;
  kind: RecoveryKind;
  is_dir: boolean;
  size: number | null;
}

export interface FileMatch {
  from: number;
  to: number;
  revision: string;
}

export interface PreviewPosition {
  at: number;
  revision: string;
  highlight?: Pick<FileMatch, 'from' | 'to'>;
}

export interface EditingFile {
  encoding?: string;
  match?: FileMatch;
  edit_limit: number;
  cursor: number;
  path: string;
  content: string;
  revision: string;
}

export type NameAction = 'mkdir' | 'create' | 'rename';
export type TransferAction = 'copy' | 'move';
