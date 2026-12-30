import { api, apiRequest, ApiRequestError, apiUpload, apiUrl } from '@/lib/api';
import {
  checksum,
  inspect,
  retry,
  sendChunks,
  stored,
  type ChunkOptions,
  type Cursor,
} from '@/lib/files/upload-chunks';

export class ResumeMismatch extends Error {}

type Session = { id: string; name: string };
type Ticket = Session & { key: string; verified: number };
type UploadReceipt = { path: string; name: string; size: number; sha256?: string };

// A proxy can return an empty 2xx. Only the selected destination and the
// exact number of bytes count as a successful save.
function verifyReceipt(
  saved: UploadReceipt | undefined,
  directory: string,
  name: string,
  size: number,
  error: string,
) {
  const separator = directory.startsWith('/') ? '/' : '\\';
  const path = directory.endsWith(separator) ? directory + name : directory + separator + name;
  if (!saved || saved.path !== path || saved.name !== name || saved.size !== size)
    throw new Error(error);
}
export type UploadSource = {
  file: File;
  ticket?: Ticket;
  selected?: Session;
  // A paused verification can keep its prefix, but it must not give the
  // queue ownership of another tab's unverified upload.
  checking?: Ticket;
  restart?: boolean;
  opening?: { id: string; key: string };
};
type Options = ChunkOptions & {
  directory: string;
  account: string;
  source: UploadSource;
  name: string;
  revision?: string;
  invalidReceipt: string;
};

const path = '/files/uploads';

function forget(source: UploadSource, ticket: Pick<Ticket, 'id' | 'key'>) {
  if (source.checking === ticket) source.checking = undefined;
  if (source.opening === ticket) source.opening = undefined;
  if (source.ticket === ticket) source.ticket = undefined;
  if (stored(ticket.key) === ticket.id) stored(ticket.key, '');
}

// A different tab may own the conflicting upload. Detach without
// deleting any of its data or reusing this identifier on a fresh pick.
export function detachUpload(source: UploadSource) {
  if (source.ticket) forget(source, source.ticket);
  if (source.checking) forget(source, source.checking);
  source.selected = undefined;
  source.opening = undefined;
}

export async function discardUpload(source: UploadSource) {
  const ticket = source.ticket ?? source.opening;
  if (!ticket) return;
  try {
    await api.delete(path + '/' + ticket.id, true);
  } catch (err) {
    if (!(err instanceof ApiRequestError && err.status === 404)) throw err;
  }
  forget(source, ticket);
}

function requestId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // Panel access over HTTP may not expose randomUUID.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(
    bytes,
    (byte, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + byte.toString(16).padStart(2, '0'),
  ).join('');
}

async function openUpload(options: Options): Promise<Ticket & Cursor> {
  const { source, directory, name, revision, account, signal } = options;
  const { file, selected } = source;
  const scope = JSON.stringify([
    apiUrl(path),
    account,
    directory,
    name,
    file.size,
    file.lastModified,
  ]);
  const key = 'armilore.upload.' + (await checksum(new Blob([scope]), signal));
  const previous = source.ticket;
  const candidate = source.checking?.key === key ? source.checking : undefined;
  const id =
    previous?.id ?? selected?.id ?? candidate?.id ?? (source.restart ? undefined : stored(key));
  if (id && /^[a-f0-9-]{36}$/.test(id)) {
    const ticket = previous ?? candidate ?? { id, key, name: selected?.name ?? name, verified: 0 };
    if (!previous) source.checking = ticket;
    try {
      const status = await inspect(
        path + '/' + ticket.id,
        { name: ticket.name, dir: directory },
        ticket,
        options,
      );
      if (status && (!status.completed || previous)) {
        source.selected = undefined;
        source.checking = undefined;
        source.opening = undefined;
        source.ticket = ticket;
        stored(ticket.key, ticket.id);
        return { ...ticket, ...status };
      }
    } catch (err) {
      if (previous || selected || !(err instanceof ApiRequestError && err.status === 404))
        throw err;
    }
    forget(source, ticket);
  }
  if (selected || previous) throw new ResumeMismatch(options.mismatch);
  signal.throwIfAborted();
  if (source.opening?.key !== key) source.opening = { key, id: requestId() };
  const opening = source.opening;
  const body = JSON.stringify({
    dir: directory,
    name,
    source: name !== file.name ? file.name : undefined,
    size: file.size,
    overwrite: !!revision,
    revision,
  });
  const created = await retry(options, 'sending', () => {
    // Finish receiving an in-flight start even on pause, so the user can
    // explicitly discard it. Subsequent retries respect the abort signal.
    return apiRequest<Cursor & { id: string; received?: number }>(path, {
      method: 'POST',
      headers: { 'Idempotency-Key': opening.id },
      signal: AbortSignal.timeout(30000),
      body,
    });
  });
  if (
    created.id !== opening.id ||
    !Number.isSafeInteger(created.offset) ||
    created.offset < 0 ||
    created.offset > file.size ||
    !Number.isSafeInteger(created.chunk_size) ||
    created.chunk_size <= 0
  )
    throw new Error(options.invalid);
  const ticket = { id: created.id, name, key, verified: 0 };
  source.opening = undefined;
  source.restart = false;
  source.ticket = ticket;
  stored(key, ticket.id);
  if (created.offset || created.received || created.ready?.length) {
    const current = await inspect(
      path + '/' + ticket.id,
      { name, dir: directory },
      ticket,
      options,
    );
    if (!current) throw new ResumeMismatch(options.mismatch);
    return { ...ticket, ...current };
  }
  return { ...ticket, ...created };
}

export async function transferFile(options: Options, chunked: boolean) {
  if (chunked) return uploadChunks(options);
  const {
    source: { file },
    directory,
    name,
    revision,
    signal,
    phase,
    progress,
    invalidReceipt,
  } = options;
  const sha256 = await checksum(file, signal);
  signal.throwIfAborted();
  const query = new URLSearchParams({ dir: directory, name, sha256 });
  if (revision) {
    query.set('overwrite', 'true');
    query.set('revision', revision);
  }
  const saved = await apiUpload<UploadReceipt>('/files/upload?' + query, file, signal, (loaded) => {
    progress(loaded);
    if (loaded === file.size) phase('finishing');
  });
  verifyReceipt(saved, directory, name, file.size, invalidReceipt);
  if (saved.sha256 !== sha256) throw new Error(invalidReceipt);
}

async function uploadChunks(options: Options) {
  const { source, signal } = options;
  const { file } = source;
  const session = await openUpload(options);
  const url = path + '/' + session.id;
  const ticket = source.ticket;
  if (!ticket || ticket.id !== session.id) throw new ResumeMismatch(options.mismatch);
  await sendChunks(url, { name: ticket.name, dir: options.directory }, ticket, session, options);
  // A late conflict changes only the destination. Confirm it against the
  // current revision without sending the already verified payload again.
  const target = new URLSearchParams({ name: options.name });
  if (options.revision) target.set('revision', options.revision);
  const saved = await retry({ ...options, invalid: options.invalidReceipt }, 'finishing', () =>
    apiRequest<UploadReceipt>(url + '/finish?' + target, {
      method: 'POST',
      signal: AbortSignal.any([signal, AbortSignal.timeout(180000)]),
    }),
  );
  verifyReceipt(saved, options.directory, options.name, file.size, options.invalidReceipt);
  forget(source, ticket);
}
