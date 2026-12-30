import type { SubmittedTask } from './status';
import { apiRequest, ApiRequestError, apiUrl } from '@/lib/api';
import type { Translate } from '@/lib/i18n';
import {
  checksum,
  stored,
  inspect,
  retry,
  sendChunks,
  type ChunkOptions,
  type PendingUpload,
} from '@/lib/files/upload-chunks';

export const uploads = '/uploads';

export type UploadReview = {
  upload_binding?: string;
  pending?: PendingUpload | null;
  chunk_size?: number;
};
export type Attempt = {
  ticket?: PendingUpload;
  marker?: string;
  file?: File;
  verified: number;
  finishing: boolean;
};

// Keep only an opaque identifier until the server acknowledges the job.
// Do not resubmit an import from session storage.
export async function reviewUpload<T extends UploadReview>(
  endpoint: string,
  selection: unknown,
  attempt: Attempt,
  signal: AbortSignal,
  t: Translate,
) {
  const digest = await checksum(new Blob([JSON.stringify([apiUrl(endpoint), selection])]), signal);
  const marker = 'armilore.task-upload.' + digest;
  attempt.marker = marker;
  const previous = stored(marker);
  const query = previous && /^[0-9a-f-]{36}$/.test(previous) ? '?previous=' + previous : '';
  const result = await apiRequest<T | SubmittedTask>(endpoint + '/plan' + query, {
    method: 'POST',
    body: JSON.stringify(selection),
    signal: AbortSignal.any([signal, AbortSignal.timeout(180000)]),
    silent: true,
  });
  signal.throwIfAborted();
  // Keep the recovery ID when the server returns an incomplete response.
  if (!result || typeof result !== 'object') throw new Error(t('fs.uploadInvalidAck'));
  if ('task_id' in result) checkedTask(result, t);
  else if (
    !result.chunk_size ||
    !Number.isSafeInteger(result.chunk_size) ||
    result.chunk_size < 1 ||
    !result.upload_binding ||
    !/^[0-9a-f]{64}$/.test(result.upload_binding)
  )
    throw new Error(t('fs.uploadInvalidAck'));
  if (previous && stored(marker) === previous) stored(marker, '');
  return result;
}

export function checkedTask(result: SubmittedTask, t: Translate) {
  if (!Number.isSafeInteger(result?.task_id) || result.task_id < 1)
    throw new Error(t('fs.noTaskReceipt'));
  return result;
}

function validate(ticket: PendingUpload, file: File, invalid: string) {
  if (
    !ticket ||
    !/^[0-9a-f-]{36}$/.test(ticket.id) ||
    ticket.name !== file.name ||
    ticket.size !== file.size ||
    !Number.isSafeInteger(ticket.offset) ||
    ticket.offset < 0 ||
    ticket.offset > ticket.size ||
    !Number.isSafeInteger(ticket.expires_at)
  )
    throw new Error(invalid);
}

// Keep the verified offset tied to the selected File object. Reselecting a file
// (even one with the same name, size and date) starts verification at zero.
export async function uploadTask(
  start: string,
  review: UploadReview,
  request: unknown,
  attempt: Attempt,
  file: File,
  t: Translate,
  events: Pick<ChunkOptions, 'signal' | 'phase' | 'progress'> & {
    pending: (ticket: PendingUpload) => void;
  },
) {
  const invalid = t('fs.uploadInvalidAck');
  if (!review.upload_binding || !/^[0-9a-f]{64}$/.test(review.upload_binding))
    throw new Error(invalid);
  const { signal, pending } = events;
  if (attempt.file !== file) {
    if (attempt.finishing) throw new Error(t('fs.noTaskReceipt'));
    attempt.verified = 0;
    attempt.file = file;
  }
  const post = <T>(url: string) =>
    apiRequest<T>(url, {
      method: 'POST',
      body: JSON.stringify(request),
      signal: AbortSignal.any([signal, AbortSignal.timeout(180000)]),
    });
  const ticket =
    attempt.ticket ??
    review.pending ??
    (await retry({ ...events, invalid }, 'sending', () => post<PendingUpload>(start)));
  validate(ticket, file, invalid);
  attempt.ticket = ticket;
  pending(ticket);
  const url = uploads + '/' + ticket.id;
  if (!attempt.finishing) {
    const options: ChunkOptions = {
      ...events,
      source: { file },
      invalid,
      mismatch: t('fs.uploadMismatch'),
      acknowledge(offset, expires_at, received = offset) {
        const updated = {
          ...ticket,
          offset,
          received,
          expires_at: expires_at ?? attempt.ticket?.expires_at ?? ticket.expires_at,
        };
        attempt.ticket = updated;
        pending(updated);
      },
    };
    const expected = { name: file.name, binding: review.upload_binding };
    const cursor = await inspect(url, expected, attempt, options);
    if (!cursor || cursor.completed || cursor.chunk_size !== review.chunk_size)
      throw new Error(t('fs.uploadMismatch'));
    await sendChunks(url, expected, attempt, cursor, options);
    signal.throwIfAborted();
    attempt.finishing = true;
    if (attempt.marker) stored(attempt.marker, ticket.id);
  }
  // A job may have consumed its temporary file. A lost response must
  // retry the original ID directly, without a fresh upload or a second import.
  try {
    const result = await retry({ ...events, invalid: t('fs.noTaskReceipt') }, 'finishing', () =>
      post<SubmittedTask>(start + '/' + ticket.id + '/finish'),
    );
    const task = checkedTask(result, t);
    if (attempt.marker && stored(attempt.marker) === ticket.id) stored(attempt.marker, '');
    return task;
  } catch (error) {
    if (
      error instanceof ApiRequestError &&
      [400, 403, 404, 409, 412, 422, 507].includes(error.status)
    ) {
      attempt.finishing = false;
      if (attempt.marker && stored(attempt.marker) === ticket.id) stored(attempt.marker, '');
    }
    throw error;
  }
}

export function uploadError(error: unknown, t: Translate) {
  if (error instanceof ApiRequestError) {
    switch (error.status) {
      case 412:
        return t('fs.uploadMismatch');
      case 413:
        return t('fs.uploadProxy');
      case 422:
        return t('fs.uploadChecksumFailed');
      case 507:
        return t('fs.uploadSpace');
    }
  }
}
