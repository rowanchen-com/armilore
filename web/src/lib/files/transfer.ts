export type TransferItem = {
  source: string;
  target: string;
  error?: string;
  reason?: string;
  revision?: string;
};
type PreservedFile = {
  id: string;
  path: string;
  time: number;
  size: number;
  kind: 'replaced';
  is_dir: false;
};

export function fileTransferReport(output: string) {
  const saved: TransferItem[] = [];
  const failed: TransferItem[] = [];
  const skipped: TransferItem[] = [];
  const published: TransferItem[] = [];
  const preserved: PreservedFile[] = [];
  let current: (TransferItem & { relative?: string }) | undefined;
  let queued = 0;
  let scan: number | undefined;
  let copying: { done: number; total: number; bytes: number; size: number } | undefined;
  let cleanup: { done: number; total: number } | undefined;
  let backup: { bytes: number; size: number } | undefined;
  let verifying = false;
  let done: { success: number; failed: number; skipped: number } | undefined;
  for (const line of output.split('\n')) {
    const row = /^\[transfer (current|saved|failed|skipped|published|preserved)\] (.+)$/.exec(line);
    if (row) {
      try {
        const values: unknown = JSON.parse(row[2]);
        if (!Array.isArray(values)) continue;
        if (row[1] === 'preserved') {
          const [path, id, time, size] = values;
          if (
            typeof path === 'string' &&
            typeof id === 'string' &&
            typeof time === 'number' &&
            typeof size === 'number'
          ) {
            preserved.push({ path, id, time, size, kind: 'replaced', is_dir: false });
          }
          continue;
        }
        const [source, target, detail, reason, revision] = values as string[];
        if (typeof source !== 'string' || typeof target !== 'string') continue;
        if (row[1] === 'current') current = { source, target, relative: detail };
        else if (row[1] === 'saved') saved.push({ source, target });
        else if (row[1] === 'skipped') skipped.push({ source, target, revision: detail });
        else if (row[1] === 'published') published.push({ source, target, error: detail });
        else failed.push({ source, target, error: detail, reason, revision });
      } catch {
        // A live task response may start midway through a log record.
      }
      continue;
    }
    const marker = /^\[transfer (\w+)((?: \d+)*)\]$/.exec(line);
    if (!marker) continue;
    const [a, b, c, d] = marker[2].trim().split(' ').map(Number);
    switch (marker[1]) {
      case 'queued':
        queued = a;
        break;
      case 'scan':
        scan = a;
        break;
      case 'copy':
        copying = { done: a, total: b, bytes: c, size: d };
        break;
      case 'verify':
        verifying = true;
        break;
      case 'cleanup':
        cleanup = { done: a, total: b };
        break;
      case 'backup':
        backup = { bytes: a, size: b };
        break;
      case 'done':
        done = { success: a, failed: b, skipped: c };
        break;
    }
  }
  return {
    current,
    queued,
    scan,
    copying,
    verifying,
    cleanup,
    backup,
    saved,
    skipped,
    published,
    preserved,
    failed,
    done,
  };
}
