import { apiRequest, ApiRequestError, apiUpload } from '@/lib/api';

export interface PendingUpload {
  source?: string | null;
  id: string;
  name: string;
  size: number;
  offset: number;
  received?: number;
  expires_at: number;
}

type Ready = { offset: number; sha256: string };
export type Cursor = {
  chunk_size: number;
  offset: number;
  expires_at?: number;
  ready?: Ready[];
};
type Destination = { name: string; dir: string } | { name: string; binding: string };
type Ack = { offset: number; expires_at?: number };
type UploadStatus = Cursor & {
  dir?: string;
  binding?: string;
  name: string;
  size: number;
};
type Probe = UploadStatus & { part: number; sha256: string | null };
type Checkpoint = UploadStatus & {
  hashes: string[];
  completed: boolean;
};
export type TransferPhase = 'sending' | 'verifying' | 'finishing' | 'retrying';

export type ChunkOptions = {
  source: { file: File };
  chunkConcurrency?: () => number;
  acknowledge: (offset: number, expires?: number, received?: number) => void;
  signal: AbortSignal;
  progress: (loaded: number, speed?: number) => void;
  phase: (value: TransferPhase) => void;
  invalid: string;
  mismatch: string;
};

export async function checksum(data: Blob, signal: AbortSignal) {
  signal.throwIfAborted();
  // Web Crypto needs the entire buffer. Keep direct uploads and larger
  // chunks bounded even if the server does not advertise its usual 5 MiB.
  if (!globalThis.crypto?.subtle || data.size > 5 * 1024 * 1024) {
    const { sha256 } = await import('js-sha256');
    const digest = sha256.create();
    const block = 256 * 1024;
    for (let pos = 0; pos < data.size; pos += block) {
      signal.throwIfAborted();
      const bytes = await data.slice(pos, pos + block).arrayBuffer();
      signal.throwIfAborted();
      digest.update(bytes);
    }
    return digest.hex();
  }
  const bytes = await data.arrayBuffer();
  signal.throwIfAborted();
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  signal.throwIfAborted();
  return Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('');
}

// Never put filenames or paths in browser storage.
export function stored(key: string, id?: string) {
  try {
    if (id === undefined) return sessionStorage.getItem(key);
    if (id) sessionStorage.setItem(key, id);
    else sessionStorage.removeItem(key);
  } catch {
    // Private browsing can disable storage. In-memory pause/resume still works.
  }
}

function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener('abort', abort, { once: true });
  });
}

export async function retry<T>(
  options: Pick<ChunkOptions, 'phase' | 'signal' | 'invalid'>,
  phase: TransferPhase,
  request: (attempt: number) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    options.signal.throwIfAborted();
    options.phase(phase);
    try {
      const response = await request(attempt);
      // These requests are replayable by upload ID. A proxy's empty 2xx
      // response is not a checkpoint or a publication receipt.
      if (response == null) throw new ApiRequestError(0, options.invalid);
      return response;
    } catch (error) {
      const temporary =
        error instanceof ApiRequestError
          ? [0, 408, 429, 500, 502, 503, 504].includes(error.status) ||
            (error.status >= 200 && error.status < 300)
          : error instanceof TypeError ||
            (error instanceof DOMException && error.name === 'TimeoutError');
      if (!temporary || attempt >= 3 || options.signal.aborted) {
        if (error instanceof ApiRequestError && error.status >= 200 && error.status < 300)
          throw new Error(options.invalid);
        throw error;
      }
      if (phase !== 'finishing') options.phase('retrying');
      await delay(500 * 2 ** attempt, options.signal);
    }
  }
}

// Local scheduling preferences only. The server accepts independent
// ranges from other browser queues or clients at the same time.
export const DEFAULT_CONCURRENCY = { files: 3, chunks: 3 };

export function uploadPreferences(): { files: number; chunks: number } {
  try {
    const raw = localStorage.getItem('armilore.upload.concurrency');
    if (raw) {
      const { files, chunks } = JSON.parse(raw);
      if (Number.isSafeInteger(files) && files > 0 && Number.isSafeInteger(chunks) && chunks > 0)
        return { files, chunks };
    }
  } catch {
    // Private browsing or a malformed preference should not block a transfer.
  }
  return DEFAULT_CONCURRENCY;
}

async function readStatus<T extends UploadStatus>(
  url: string,
  expected: Destination,
  options: ChunkOptions,
) {
  const { signal, invalid } = options;
  const status = await apiRequest<T>(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
    cache: 'no-store',
  });
  signal.throwIfAborted();
  if (!status) throw new ApiRequestError(0, invalid);
  const matches =
    'dir' in expected ? status.dir === expected.dir : status.binding === expected.binding;
  if (!matches || status.name !== expected.name || status.size !== options.source.file.size)
    throw new ApiRequestError(412, options.mismatch);
  return status;
}

async function checkpoint(url: string, expected: Destination, from: number, options: ChunkOptions) {
  const {
    source: { file },
    invalid,
  } = options;
  const status = await readStatus<Checkpoint>(url + '?from=' + from, expected, options);
  const { offset, chunk_size: chunk, hashes, ready = [] } = status;
  if (
    !Number.isSafeInteger(chunk) ||
    chunk <= 0 ||
    !Number.isSafeInteger(offset) ||
    offset < from ||
    offset > file.size ||
    (offset !== file.size && offset % chunk !== 0) ||
    !Array.isArray(hashes) ||
    hashes.length > Math.ceil((offset - from) / chunk) ||
    (offset > from && !hashes.length) ||
    (status.completed && offset !== file.size) ||
    !Array.isArray(ready) ||
    ready.some(
      (row) =>
        !Number.isSafeInteger(row.offset) ||
        row.offset <= offset ||
        row.offset >= file.size ||
        row.offset % chunk !== 0 ||
        !/^[a-f0-9]{64}$/.test(row.sha256),
    ) ||
    new Set(ready.map((row) => row.offset)).size !== ready.length
  )
    throw new Error(invalid);
  return status;
}

// A reselected File must match both the continuous prefix and every saved
// range after a gap. Only the prefix is a safe starting point for a new run.
export async function inspect(
  url: string,
  expected: Destination,
  ticket: { verified: number },
  options: ChunkOptions,
) {
  const {
    source: { file },
    signal,
    progress,
  } = options;
  let from = ticket.verified;
  for (;;) {
    const status = await retry(options, 'verifying', () =>
      checkpoint(url, expected, from, options),
    );
    const { chunk_size: chunk, hashes, offset } = status;
    for (const hash of hashes) {
      const part = file.slice(from, from + chunk);
      if ((await checksum(part, signal)) !== hash) return;
      from += part.size;
      ticket.verified = from;
      progress(from);
    }
    if (from !== offset) continue;
    let verified = from;
    for (const row of status.ready ?? []) {
      const part = file.slice(row.offset, row.offset + chunk);
      if ((await checksum(part, signal)) !== row.sha256) return;
      verified += part.size;
      progress(verified);
    }
    return status;
  }
}

export async function sendChunks(
  url: string,
  expected: Destination,
  ticket: { verified: number },
  session: Cursor,
  options: ChunkOptions,
) {
  const {
    source: { file },
    acknowledge,
    progress,
    invalid,
  } = options;
  const stop = new AbortController();
  const signal = AbortSignal.any([options.signal, stop.signal]);
  const preferred = uploadPreferences().chunks;
  const chunk = session.chunk_size;
  let prefix = session.offset;
  let next = prefix;
  let received = prefix;
  const saved = new Set<number>();
  for (const row of session.ready ?? []) {
    saved.add(row.offset);
    received += Math.min(chunk, file.size - row.offset);
  }
  const active = new Set<Promise<void>>();
  let bytes = received;
  const retrying = new Set<number>();
  const base = received;
  const since = performance.now();
  function report() {
    if (signal.aborted) return;
    const elapsed = performance.now() - since;
    progress(bytes, elapsed >= 500 ? ((bytes - base) * 1000) / elapsed : undefined);
  }

  async function transfer(start: number) {
    let sent = 0;
    const part = file.slice(start, start + chunk);
    const digest = await checksum(part, signal);
    const params = new URLSearchParams({ offset: String(start), sha256: digest });
    const local = {
      ...options,
      signal,
      phase(value: TransferPhase) {
        if (signal.aborted) return;
        if (value === 'retrying') retrying.add(start);
        else retrying.delete(start);
        options.phase(retrying.size ? 'retrying' : 'sending');
      },
    };
    const ack = await retry<Ack>(local, 'sending', async (attempt) => {
      if (attempt) {
        // A lost response can belong to either a committed prefix or a
        // verified range beyond the first gap. Reuse our digest in both cases.
        const status = await readStatus<Probe>(url + '?part=' + start, expected, local);
        const remote = status.sha256;
        if (
          status.chunk_size !== chunk ||
          status.part !== start ||
          (remote !== null && !/^[a-f0-9]{64}$/.test(remote))
        )
          throw new ApiRequestError(0, invalid);
        if (remote !== null) {
          if (remote !== digest) throw new ApiRequestError(412, options.mismatch);
          return { offset: start + part.size, expires_at: status.expires_at };
        }
      }
      const result = await apiUpload<Ack>(url + '?' + params, part, signal, (n) => {
        // Retrying a range must not move the progress bar backwards or
        // count bytes from the first attempt twice.
        const current = Math.min(part.size, n);
        if (current <= sent) return;
        bytes += current - sent;
        sent = current;
        report();
      });
      if (result?.offset !== start + part.size) throw new ApiRequestError(0, invalid);
      return result;
    });
    signal.throwIfAborted();
    saved.add(start);
    bytes += part.size - sent;
    received += part.size;
    while (saved.delete(prefix)) prefix = Math.min(file.size, prefix + chunk);
    // Filling a gap can absorb saved ranges we haven't reached in schedule().
    // Never dispatch those ranges again, even with one worker after a resume.
    next = Math.max(next, prefix);
    ticket.verified = prefix;
    acknowledge(prefix, ack.expires_at, received);
    report();
  }

  // Refill on completion. Each request has one completion handler, even
  // when a single slow part outlives thousands of subsequent requests.
  function schedule() {
    const width = options.chunkConcurrency?.() ?? preferred;
    while (!signal.aborted && next < file.size && active.size < width) {
      const start = next;
      next += chunk;
      if (saved.has(start)) continue;
      const task = transfer(start)
        .catch((error: unknown) => stop.abort(error))
        .finally(() => {
          active.delete(task);
          schedule();
        });
      active.add(task);
    }
  }

  signal.throwIfAborted();
  acknowledge(prefix, session.expires_at, received);
  report();
  schedule();
  // Drain outstanding requests on pause or failure before allowing a retry.
  while (active.size) await Promise.all(active);
  signal.throwIfAborted();
  if (prefix !== file.size) throw new Error(invalid);
}
