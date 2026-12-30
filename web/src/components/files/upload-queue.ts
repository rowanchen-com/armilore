import { toast } from 'sonner';
import { ApiRequestError, errorMessage } from '@/lib/api';
import {
  uploadPreferences,
  type PendingUpload,
  type TransferPhase,
} from '@/lib/files/upload-chunks';
import type { MessageKey, Translate } from '@/lib/i18n';
import {
  detachUpload,
  discardUpload,
  ResumeMismatch,
  transferFile,
  type UploadSource,
} from './upload-transfer';
import { prepareFolders, type Picked, type UploadGroup } from './folder-upload';
import { prepareUploadBatch, checkCopies, folderError } from './destination';
import { reserveCopyName, validUploadName } from './file-name';
import type { FileEntry } from './types';

type Status =
  | TransferPhase
  | 'waiting'
  | 'preparing'
  | 'conflict'
  | 'paused'
  | 'stopping'
  | 'done'
  | 'failed'
  | 'skipped';
export type UploadRow = {
  id: number;
  directory: string;
  name: string;
  size: number;
  status: Status;
  loaded: number;
  speed: number;
  chunked: boolean;
  fileCount?: number;
  error?: string;
  retry?: 'disabled' | 'restart';
  alternative?: string;
  sessionId?: string;
  confirmed: number;
  expiresAt?: number;
  canDiscard?: boolean;
  existing?: Pick<FileEntry, 'size' | 'modified' | 'revision' | 'is_dir'>;
};

export const uploadStatusKeys: Record<Status, MessageKey> = {
  preparing: 'fs.queuePreparing',
  sending: 'fs.uploading',
  verifying: 'fs.uploadVerifying',
  finishing: 'fs.uploadFinishing',
  retrying: 'fs.uploadRetrying',
  waiting: 'status.queued',
  stopping: 'fs.queueStopping',
  paused: 'fs.queuePaused',
  done: 'status.success',
  skipped: 'fs.queueSkipped',
  failed: 'status.failed',
  conflict: 'fs.queueConflict',
};

type Job = {
  row: UploadRow;
  published?: UploadRow;
  source?: UploadSource;
  folder?: {
    relative: string;
    files: File[];
    chunkBytes: number | undefined;
    ticket?: PendingUpload;
  };
  revision?: string;
  controller?: AbortController;
  sample: number;
  at: number;
};
type Decision = 'replace' | 'rename' | 'skip';

export const finished = (r: UploadRow) => r.status === 'done' || r.status === 'skipped';
export const pausable = (r: UploadRow) =>
  r.status === 'waiting' ||
  r.status === 'preparing' ||
  (r.chunked && ['sending', 'verifying', 'retrying'].includes(r.status));
export const moving = (r: UploadRow) =>
  ['preparing', 'sending', 'verifying', 'retrying', 'finishing', 'stopping'].includes(r.status);

function uploadError(err: unknown, t: Translate) {
  if (err instanceof ApiRequestError) {
    if (err.status === 422 && err.message === 'upload checksum mismatch')
      return t('fs.uploadChecksumFailed');
    if (err.status === 412) return t('fs.uploadChanged');
    if (err.status === 429) return t('fs.uploadBusy');
    if (err.status === 408) return t('status.timeout');
    if (err.status === 507) return t('fs.uploadSpace');
    if (err.status === 413) return t('fs.uploadProxy');
    if (err.status === 409) return t('fs.uploadConflict');
  }
  return errorMessage(err);
}

function warnOnLeave(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = true;
}

// One instance per authenticated panel session. The route that adds files never
// owns a network request. A job retains its original destination, even on node switches.
export class UploadQueue {
  private readonly account: string;
  private translate: Translate;
  private jobs: Job[] = [];
  private preferences = uploadPreferences();

  get concurrency() {
    return this.preferences;
  }

  setConcurrency(files: number, chunks: number) {
    this.preferences = { files, chunks };
    try {
      localStorage.setItem('armilore.upload.concurrency', JSON.stringify(this.preferences));
    } catch {
      // Preferences remain active in this tab when storage is unavailable.
    }
    this.schedule();
  }
  private sequence = 0;
  private cursor = 0;
  private running = new Set<Job>();
  private tick?: number;
  private refresh?: number;
  private changed = new Set<string>();
  private listeners = new Set<() => void>();
  private folders = new Set<(paths: Set<string>) => void>();
  private snapshot = { open: false, rows: [] as UploadRow[] };
  private closed = false;
  private preparing = new Set<AbortController>();

  constructor(account: string, t: Translate) {
    this.account = account;
    this.translate = t;
  }

  setTranslator(t: Translate) {
    this.translate = t;
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  onFilesChanged(fn: (paths: Set<string>) => void) {
    this.folders.add(fn);
    return () => {
      this.folders.delete(fn);
    };
  }
  read = () => this.snapshot;
  show = (open: boolean) => this.publish(open);

  private publish(open = this.snapshot.open) {
    this.snapshot = {
      open: open && !!this.jobs.length,
      rows: this.jobs.map((job) => {
        const { row, source, published } = job;
        // A folder can have thousands of waiting or completed entries. Only
        // clone rows that can still be changing between queue transitions.
        if (published?.status === row.status && !moving(row)) return published;
        job.published = {
          ...row,
          sessionId:
            source?.ticket?.id ??
            source?.selected?.id ??
            source?.checking?.id ??
            source?.opening?.id,
          canDiscard: !!source?.ticket,
        };
        return job.published;
      }),
    };
    for (const listener of this.listeners) listener();
  }

  private invalidate(directory: string) {
    this.changed.add(directory);
    this.refresh ??= window.setTimeout(() => {
      this.refresh = undefined;
      for (const notify of this.folders) notify(this.changed);
      this.changed.clear();
    }, 500);
  }

  attach() {
    this.closed = false;
    return () => {
      this.closed = true;
      for (const op of this.preparing) op.abort();
      this.preparing.clear();
      for (const job of this.running) job.controller?.abort();
      window.clearInterval(this.tick);
      window.clearTimeout(this.refresh);
      window.removeEventListener('beforeunload', warnOnLeave);
      this.jobs = [];
      this.snapshot = { open: false, rows: [] };
    };
  }

  async pick(
    directory: string,
    chunkBytes: number | undefined,
    input: Picked | ((signal: AbortSignal) => Promise<Picked>),
    ticket?: PendingUpload,
  ) {
    if (!directory || this.closed) return;
    const controller = new AbortController();
    const { signal } = controller;
    this.preparing.add(controller);
    window.addEventListener('beforeunload', warnOnLeave);
    const t = this.translate;
    // Fast local selections and brief conflict lookups do not need a flashing toast.
    let id: string | number | undefined;
    const show = window.setTimeout(() => {
      if (signal.aborted) return;
      id = toast.loading(t('fs.queuePreparing'), {
        description: directory,
        action: { label: t('common.cancel'), onClick: () => controller.abort() },
      });
    }, 250);
    try {
      const tree = typeof input === 'function' ? await input(signal) : input;
      signal.throwIfAborted();
      const groups = await prepareFolders(
        directory,
        tree,
        signal,
        this.reservedNames(),
        t,
        ticket?.name,
      );
      signal.throwIfAborted();
      if (groups.some((g) => g.error || g.files.length))
        this.add(directory, groups, chunkBytes, ticket);
      else if (groups.length) toast.success(t('fs.queueEmptyDirs'));
    } catch (err) {
      if (!signal.aborted)
        toast.error(t('fs.queueFolderError'), { description: errorMessage(err) });
    } finally {
      window.clearTimeout(show);
      if (id !== undefined) toast.dismiss(id);
      this.preparing.delete(controller);
      if (!this.closed) {
        if (typeof input === 'function' || input.size > 1 || !input.has(''))
          this.invalidate(directory);
        if (!this.preparing.size && !this.running.size)
          window.removeEventListener('beforeunload', warnOnLeave);
      }
    }
  }

  private reservedNames() {
    const occupiedByDir = new Map<string, Set<string>>();
    for (const { row, source } of this.jobs) {
      if (finished(row) || row.retry === 'disabled' || row.fileCount !== undefined) continue;
      const taken = occupiedByDir.get(row.directory) ?? new Set<string>();
      taken.add(row.name);
      // A late rename still owns the checkpoint under its original name.
      const checkpoint = source?.ticket ?? source?.selected;
      if (checkpoint) taken.add(checkpoint.name);
      if (row.alternative) taken.add(row.alternative);
      occupiedByDir.set(row.directory, taken);
    }
    return occupiedByDir;
  }

  private add(
    root: string,
    groups: UploadGroup[],
    chunkBytes: number | undefined,
    ticket?: PendingUpload,
  ) {
    if (this.closed) return;
    const t = this.translate;
    if (this.jobs.every(({ row }) => finished(row))) this.jobs = [];
    let duplicates = 0;
    let review = false;
    const occupiedByDir = this.reservedNames();
    for (const { directory, relative, files, entries, blocked, copies, error } of groups) {
      if (error) {
        // Never fall back to the parent directory. Keep the original selection
        // until a fresh preflight succeeds, including for empty directories.
        const row: UploadRow = {
          id: ++this.sequence,
          directory: root,
          name: relative || root,
          fileCount: files.length,
          size: files.reduce((sum, file) => sum + file.size, 0),
          status: 'failed',
          error,
          loaded: 0,
          confirmed: 0,
          speed: 0,
          chunked: false,
        };
        this.jobs.push({ row, folder: { relative, files, chunkBytes, ticket }, sample: 0, at: 0 });
        review = true;
        continue;
      }
      const existing = new Map(entries.map((e) => [e.name, e]));
      const occupied = occupiedByDir.get(directory) ?? new Set<string>();
      occupiedByDir.set(directory, occupied);
      const reserved = new Set([...existing.keys(), ...occupied, ...files.map((f) => f.name)]);
      for (const file of files) {
        const name = ticket?.name ?? file.name;
        if (occupied.has(name)) {
          duplicates++;
          continue;
        }
        occupied.add(name);
        const old = existing.get(name);
        const row: UploadRow = {
          id: ++this.sequence,
          directory,
          name,
          size: file.size,
          status: old ? 'conflict' : 'waiting',
          loaded: 0,
          confirmed: 0,
          expiresAt: ticket?.expires_at,
          speed: 0,
          chunked: !!ticket || (!!chunkBytes && file.size > chunkBytes),
        };
        if (!validUploadName(name)) {
          row.status = 'failed';
          row.error = t('fs.invalid');
          row.retry = 'disabled';
        } else if (old || blocked.has(name)) {
          row.status = 'conflict';
          if (old) row.existing = old;
          else row.error = t('fs.uploadBlocked');
          const suggestion = copies?.get(name);
          row.alternative =
            suggestion && !reserved.has(suggestion) ? suggestion : reserveCopyName(name, reserved);
          reserved.add(row.alternative);
        }
        review ||= row.status !== 'waiting';
        this.jobs.push({
          row,
          source: row.retry === 'disabled' ? undefined : { file, selected: ticket },
          sample: 0,
          at: 0,
        });
      }
    }
    if (duplicates) toast.info(t('fs.queueDuplicate', { count: duplicates }));
    this.schedule(review || !!duplicates || this.snapshot.open);
  }

  decide(decision: Decision, scope?: number | ReadonlyMap<number, string>) {
    for (const job of this.jobs) {
      const { row } = job;
      if (row.status !== 'conflict') continue;
      if (typeof scope === 'number' && row.id !== scope) continue;
      if (
        typeof scope === 'object' &&
        (!scope.has(row.id) || scope.get(row.id) !== row.existing?.revision)
      )
        continue;
      if (decision === 'skip') {
        // Skipping is not permission to delete a resumable payload.
        // Release it back to the directory's unfinished uploads list.
        if (job.source?.ticket || job.source?.selected) this.invalidate(row.directory);
        row.status = 'skipped';
        job.source = undefined;
      } else if (decision === 'replace') {
        if (!row.existing?.revision || row.existing.is_dir) continue;
        job.revision = row.existing.revision;
        row.status = 'waiting';
      } else {
        if (!row.alternative) continue;
        row.name = row.alternative;
        job.revision = undefined;
        row.status = 'waiting';
      }
      row.error = undefined;
      row.existing = undefined;
      row.alternative = undefined;
    }
    this.schedule();
  }

  prioritize(id: number) {
    const index = this.jobs.findIndex((j) => j.row.id === id && j.row.status === 'waiting');
    if (index > 0) this.jobs.unshift(...this.jobs.splice(index, 1));
    this.schedule();
  }

  start(from: 'paused' | 'failed', id?: number) {
    for (const { row } of this.jobs) {
      if (row.status !== from || row.retry === 'disabled' || (id !== undefined && row.id !== id))
        continue;
      // A bulk retry must never silently re-send an entire expired file.
      if (row.retry === 'restart' && id === undefined) continue;
      row.retry = undefined;
      row.error = undefined;
      row.status = 'waiting';
    }
    this.schedule();
  }

  pause(id?: number) {
    for (const { row, controller } of this.jobs) {
      if (!pausable(row) || (id !== undefined && row.id !== id)) continue;
      row.status = controller ? 'stopping' : 'paused';
      controller?.abort('pause');
    }
    this.schedule();
  }

  async remove(id: number) {
    const job = this.jobs.find((j) => j.row.id === id);
    if (
      !job ||
      finished(job.row) ||
      job.row.status === 'finishing' ||
      job.row.status === 'stopping'
    )
      return;
    job.row.status = 'stopping';
    this.publish();
    if (job.controller) {
      job.controller.abort('cancel');
      return;
    }
    await this.discard(job);
    this.schedule();
  }

  private async discard(job: Job) {
    try {
      if (job.source) await discardUpload(job.source);
      this.jobs = this.jobs.filter((item) => item !== job);
      this.cursor = 0;
      if (!this.closed) this.invalidate(job.row.directory);
    } catch (err) {
      job.row.status = 'failed';
      job.row.error = errorMessage(err);
    }
  }

  clearFinished() {
    this.jobs = this.jobs.filter((j) => !finished(j.row));
    this.cursor = 0;
    this.publish();
  }

  private sample() {
    const now = performance.now();
    for (const job of this.running) {
      const { row } = job;
      const dt = now - job.at;
      if (dt < 250) continue;
      const rate = (Math.max(0, row.loaded - job.sample) * 1000) / dt;
      row.speed =
        row.status !== 'sending' || rate === 0
          ? 0
          : row.speed
            ? row.speed * 0.6 + rate * 0.4
            : rate;
      job.sample = row.loaded;
      job.at = now;
    }
    this.publish();
  }

  private schedule(open = this.snapshot.open, settled = false) {
    if (this.closed) return;
    // User actions can reorder or resume earlier rows. Normal completions only
    // advance the cursor and let the progress timer coalesce UI updates.
    if (!settled) this.cursor = 0;
    while (this.running.size < this.preferences.files && this.cursor < this.jobs.length) {
      const job = this.jobs[this.cursor++];
      if (job.row.status !== 'waiting' || (!job.source && !job.folder)) continue;
      const controller = new AbortController();
      job.controller = controller;
      this.running.add(job);
      job.row.status = job.folder ? 'preparing' : 'sending';
      job.row.loaded = job.sample = job.row.confirmed;
      job.at = performance.now();
      void this.run(job, controller.signal);
    }
    if (this.running.size && this.tick === undefined) {
      this.tick = window.setInterval(() => this.sample(), 500);
      window.addEventListener('beforeunload', warnOnLeave);
    } else if (!this.running.size && this.tick !== undefined) {
      window.clearInterval(this.tick);
      this.tick = undefined;
      if (!this.preparing.size) window.removeEventListener('beforeunload', warnOnLeave);
    }
    if (!settled || !this.running.size) this.publish(open);
  }

  private async reviewDestination(job: Job, signal: AbortSignal) {
    const { row } = job;
    job.revision = undefined;
    row.status = 'finishing';
    try {
      const [batch] = await prepareUploadBatch(
        row.directory,
        [{ relative: '', names: [row.name] }],
        signal,
      );
      if ('error' in batch) throw new Error(folderError(batch, this.translate));
      const current = batch.entries[0];
      if (current || batch.blocked.includes(row.name)) {
        const copies = await checkCopies(
          row.directory,
          [row],
          [{ name: row.name }],
          signal,
          this.reservedNames().get(row.directory),
        );
        row.existing = current;
        if (!current) row.error = this.translate('fs.uploadBlocked');
        row.alternative = copies.get(row.name);
        row.status = 'conflict';
        return;
      }
    } catch (err) {
      if (!signal.aborted) row.error = errorMessage(err);
    }
    // If the destination disappeared, retry as create-only.
    row.status = 'failed';
  }

  private async run(job: Job, signal: AbortSignal) {
    const { row, revision, source, folder } = job;
    const { directory, name } = row;
    const t = this.translate;
    const progress = (loaded: number) => {
      if (signal.aborted) return;
      row.loaded = loaded;
      if (row.status === 'verifying') row.confirmed = loaded;
    };
    const phase = (next: TransferPhase) => {
      if (!signal.aborted) row.status = next;
    };
    try {
      if (folder) {
        const groups = await prepareFolders(
          directory,
          new Map([[folder.relative, folder.files]]),
          signal,
          this.reservedNames(),
          t,
          folder.ticket?.name,
        );
        signal.throwIfAborted();
        const result = groups[0];
        if (result.error) throw new Error(result.error);
        if (!result.files.length) {
          row.status = 'done';
          job.folder = undefined;
        } else {
          this.jobs = this.jobs.filter((item) => item !== job);
          this.cursor = 0;
          this.add(directory, groups, folder.chunkBytes, folder.ticket);
        }
        return;
      }
      if (!source) throw new Error(t('fs.uploadMismatch'));
      await transferFile(
        {
          source,
          directory,
          name,
          revision,
          signal,
          progress,
          phase,
          account: this.account,
          chunkConcurrency: () => this.preferences.chunks,
          invalid: t('fs.uploadInvalidAck'),
          invalidReceipt: t('fs.uploadInvalidReceipt'),
          mismatch: t('fs.uploadMismatch'),
          // A later chunk can be durable even while the first is still uploading.
          acknowledge: (offset, expiresAt, received = offset) => {
            if (expiresAt !== undefined) row.expiresAt = expiresAt;
            // Resume verification reads local bytes. Never count those as network speed.
            if (row.status === 'verifying' || (!row.confirmed && !row.loaded)) {
              job.sample = received;
              job.at = performance.now();
            }
            row.confirmed = received;
          },
        },
        row.chunked,
      );
      row.status = 'done';
      row.loaded = row.confirmed = row.size;
      job.source = undefined;
    } catch (err) {
      row.loaded = row.confirmed;
      if (signal.aborted) {
        if (signal.reason === 'cancel' && !this.closed) await this.discard(job);
        else row.status = 'paused';
      } else {
        row.status = 'failed';
        row.error = uploadError(err, this.translate);
        if (!source) return;
        if (
          err instanceof ApiRequestError &&
          err.status === 404 &&
          (source.ticket || source.selected)
        ) {
          detachUpload(source);
          source.restart = true;
          row.retry = 'restart';
          row.error = t('fs.uploadExpired');
          row.loaded = row.confirmed = 0;
          row.expiresAt = undefined;
        } else if (
          err instanceof ResumeMismatch ||
          (err instanceof ApiRequestError && err.status === 412)
        ) {
          detachUpload(source);
          job.source = undefined;
          row.retry = 'disabled';
          row.loaded = row.confirmed = 0;
          row.expiresAt = undefined;
        }
        if (err instanceof ApiRequestError && err.status === 409) {
          await this.reviewDestination(job, signal);
        } else if (err instanceof ApiRequestError && [401, 507].includes(err.status)) {
          for (const other of this.jobs)
            if (other.row.status === 'waiting') other.row.status = 'paused';
        }
      }
    } finally {
      job.published = undefined;
      this.running.delete(job);
      job.controller = undefined;
      row.speed = 0;
      if (!this.closed) {
        this.invalidate(directory);
        this.schedule(this.snapshot.open, true);
        if (!this.running.size && !this.snapshot.open && !signal.aborted) this.notify();
      }
    }
  }

  private notify() {
    const rows = this.snapshot.rows;
    if (!rows.length) return;
    const done = rows.filter((r) => r.status === 'done').length;
    const skipped = rows.filter((r) => r.status === 'skipped').length;
    const failed = rows.filter((r) => r.status === 'failed').length;
    const stopped = rows.length - done - skipped - failed;
    const t = this.translate;
    const summary = t('fs.uploadSummary', { done, skipped, failed, stopped });
    if (failed || rows.some((r) => r.status === 'conflict'))
      toast.warning(summary, { action: { label: t('fs.open'), onClick: () => this.show(true) } });
    else if (done && !stopped)
      toast.success(rows.length === 1 ? t('fs.uploadSuccess', { name: rows[0].name }) : summary);
  }
}
