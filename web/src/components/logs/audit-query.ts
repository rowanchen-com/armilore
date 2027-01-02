import { apiRequest } from '@/lib/api';

export type AuditKind = 'operations' | 'access';
interface AuditRecord {
  id: number;
  status: string;
  created_at: number;
  client_ip: string;
}
interface OperationRecord extends AuditRecord {
  resource: string;
  action: string;
  actor: string;
  auth_type: string;
  target: string;
}
interface AccessRecord extends AuditRecord {
  location: string;
  username: string;
  user_agent: string;
  reason: string;
}
export type AuditRow = OperationRecord | AccessRecord;
export interface AuditPage {
  items: AuditRow[];
  resources: string[];
  total: number;
  through: number;
  page: number;
  page_size: number;
}

export const emptyFilters = {
  resource: '',
  action: '',
  actor: '',
  auth_type: '',
  status: '',
  search: '',
  from: '',
  until: '',
};

export function auditFilters(filters: typeof emptyFilters) {
  const { from, until, ...text } = filters;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(text)) {
    const query = key === 'search' ? value.trim() : value;
    if (query) params.set(key, query);
  }
  // Match local timestamps shown in the table, including the last day across DST changes.
  if (from) params.set('from', String(new Date(from + 'T00:00:00').getTime() / 1000));
  if (until) {
    const end = new Date(until + 'T00:00:00');
    end.setDate(end.getDate() + 1);
    params.set('until', String(end.getTime() / 1000));
  }
  return params.toString();
}

function csvField(value: string | number) {
  const text = String(value);
  const prefix = /^[\s\p{Cc}]*[=+@-]/u.test(text) ? "'" : '';
  return '"' + prefix + text.replaceAll('"', '""') + '"';
}

type SavePicker = (options: {
  suggestedName: string;
  types: { description: string; accept: Record<string, string[]> }[];
}) => Promise<FileSystemFileHandle>;

// A native writable commits only after the final count check. A Blob per batch
// also lets browsers without a file picker drop the intermediate JS strings.
export async function exportAudit(
  kind: AuditKind,
  selection: string,
  total: number,
  signal: AbortSignal,
  changed: string,
  progress: (rows: number) => void,
) {
  const columns =
    kind === 'operations'
      ? [
          'id',
          'created_at',
          'actor',
          'auth_type',
          'client_ip',
          'resource',
          'action',
          'target',
          'status',
        ]
      : ['id', 'created_at', 'username', 'client_ip', 'location', 'user_agent', 'status', 'reason'];
  const name = `armilore-${kind}-${Date.now()}.csv`;
  const browser = window as Window & { showSaveFilePicker?: SavePicker };
  let writer: FileSystemWritableFileStream | undefined;
  if (
    total > 200 &&
    window.isSecureContext &&
    browser.showSaveFilePicker &&
    window.top === window
  ) {
    let file: FileSystemFileHandle;
    try {
      file = await browser.showSaveFilePicker({
        suggestedName: name,
        types: [{ description: 'CSV', accept: { 'text/csv': ['.csv'] } }],
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      throw error;
    }
    signal.throwIfAborted();
    writer = await file.createWritable();
  }
  const chunks: Blob[] = [];
  const base = `/logs/${kind}?${selection}&batch=true&expected_count=${total}&page_size=200`;
  let before = '';
  let received = 0;
  try {
    while (received < total) {
      const result = await apiRequest<{ items: AuditRow[]; more: boolean }>(base + before, {
        signal,
      });
      signal.throwIfAborted();
      const last = result.items.at(-1);
      const next = received + result.items.length;
      const more = next < total;
      if (!last || next > total || result.more !== more) throw new Error(changed);
      const lines = result.items.map((row) => {
        const values: Record<string, string | number> = {
          ...row,
          created_at: new Date(row.created_at * 1000).toISOString(),
        };
        return columns.map((key) => csvField(values[key] ?? '')).join(',');
      });
      if (!received) lines.unshift('\ufeff' + columns.join(','));
      const text = lines.join('\r\n') + '\r\n';
      if (writer) await writer.write(text);
      else chunks.push(new Blob([text]));
      before = '&before=' + last.id;
      received = next;
      progress(received);
    }
    signal.throwIfAborted();
    if (writer) {
      await writer.close();
      return;
    }
  } catch (error) {
    await writer?.abort().catch(() => {});
    throw error;
  }
  const url = URL.createObjectURL(new Blob(chunks, { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
