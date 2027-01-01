import { apiRequest, errorMessage } from '@/lib/api';
import { agentCall, type AgentTarget } from '@/lib/agent-target';
import type { MessageKey, Translate } from '@/lib/i18n';

export interface ContainerEntry {
  name: string;
  path: string;
  kind: 'dir' | 'file' | 'link' | 'other';
  size: number;
  modified: number;
  mode: string;
  uid: number;
  gid: number;
  revision: string;
  mounted: boolean;
  protected: boolean;
}

type Directory = { path: string; entries: ContainerEntry[]; truncated: boolean; mounted: boolean };
type Chunk = { data: string; size: number; digest: string };
type Progress = (bytes: number) => void;
type SavePicker = (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;

const CHUNK = 1024 * 1024;
const failures: Record<string, MessageKey> = {
  'container.files.unavailable': 'containers.filesUnsupported',
  'container.files.changed': 'containers.filesChanged',
  'container.files.exists': 'containers.filesConflict',
  'container.files.protected': 'containers.filesProtected',
  'container.files.access': 'containers.filesAccess',
  'container.files.transfer': 'containers.filesInterrupted',
};

function encode(bytes: Uint8Array) {
  let data = '';
  for (let offset = 0; offset < bytes.length; offset += 16384)
    data += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
  return btoa(data);
}

function decode(chunk: string) {
  const binary = atob(chunk);
  const result = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) result[i] = binary.charCodeAt(i);
  return result;
}

function reference(entry: ContainerEntry) {
  return { path: entry.path, revision: entry.revision };
}

// The remote RPC and local HTTP routes accept the same bounded requests. An
// interrupted transfer never redirects a later chunk to the controller.
export function containerFiles(target: string, node: AgentTarget | undefined, t: Translate) {
  async function request<T>(
    action: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<T> {
    const body = { target, action, ...params };
    try {
      return node
        ? await agentCall<T>(node, 'docker.files', body, true, signal)
        : await apiRequest<T>('/containers/files', {
            method: 'POST',
            writeTarget: ['list', 'read', 'size'].includes(action) ? null : '/containers',
            body: JSON.stringify(body),
            signal,
            silent: true,
          });
    } catch (error) {
      const message = errorMessage(error);
      const key = failures[message.split(': ').at(-1) ?? message];
      if (key) throw new Error(t(key), { cause: error });
      throw error;
    }
  }

  async function chunk(entry: ContainerEntry, offset: number, signal?: AbortSignal) {
    const part = await request<Chunk>('read', { ...reference(entry), offset }, signal);
    const bytes = decode(part.data);
    if (part.size !== entry.size || bytes.length !== Math.min(CHUNK, entry.size - offset))
      throw new Error(t('containers.filesChanged'));
    return { bytes, digest: part.digest };
  }

  async function read(entry: ContainerEntry, signal?: AbortSignal) {
    const { bytes, digest } = await chunk(entry, 0, signal);
    const truncated = entry.size > bytes.length;
    if (!bytes.includes(0)) {
      try {
        // Preserve the BOM and allow an incomplete character only at the preview boundary.
        const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes, {
          stream: truncated,
        });
        return { text, truncated, binary: false, digest };
      } catch {
        /* Non-UTF-8 content is download-only. */
      }
    }
    return { text: '', truncated, binary: true, digest };
  }

  async function download(entry: ContainerEntry, signal: AbortSignal, progress: Progress) {
    const picker = (window as Window & { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
    let writer: FileSystemWritableFileStream | undefined;
    if (entry.size > CHUNK && window.isSecureContext && picker && window.top === window) {
      const handle = await picker.call(window, { suggestedName: entry.name });
      signal.throwIfAborted();
      writer = await handle.createWritable();
    } else if (entry.size > 128 * CHUNK) {
      throw new Error(t('containers.filesLargeDownload'));
    }
    const chunks: Blob[] = [];
    let offset = 0;
    try {
      do {
        signal.throwIfAborted();
        const { bytes } = await chunk(entry, offset, signal);
        signal.throwIfAborted();
        if (writer) await writer.write(bytes);
        else chunks.push(new Blob([bytes]));
        offset += bytes.length;
        progress(offset);
      } while (offset < entry.size);
      signal.throwIfAborted();
      if (writer) {
        await writer.close();
        return;
      }
    } catch (error) {
      await writer?.abort().catch(() => {});
      throw error;
    }
    const link = document.createElement('a');
    link.download = entry.name;
    link.href = URL.createObjectURL(new Blob(chunks, { type: 'application/octet-stream' }));
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }

  async function upload(directory: string, file: File, signal: AbortSignal, progress: Progress) {
    const path = (directory === '/' ? '' : directory) + '/' + file.name;
    const token = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
      n.toString(16).padStart(2, '0'),
    ).join('');
    let offset = 0;
    try {
      do {
        signal.throwIfAborted();
        const bytes = new Uint8Array(await file.slice(offset, offset + CHUNK).arrayBuffer());
        signal.throwIfAborted();
        const next = offset + bytes.length;
        const result = await request<{ received: number }>(
          'upload',
          {
            path,
            token,
            offset,
            total: file.size,
            data: encode(bytes),
          },
          signal,
        );
        if (result.received !== next) throw new Error(t('containers.filesInterrupted'));
        progress(next);
        offset = next;
      } while (offset < file.size);
    } catch (error) {
      await request('cancel', { path, token }).catch(() => {});
      throw error;
    }
  }

  return {
    list: (path: string, signal?: AbortSignal) => request<Directory>('list', { path }, signal),
    size: async (entry: ContainerEntry, signal?: AbortSignal) =>
      (await request<{ size: number }>('size', reference(entry), signal)).size,
    read,
    download,
    upload,
    save: (entry: ContainerEntry, text: string, digest: string) =>
      request<void>('save', {
        ...reference(entry),
        data: encode(new TextEncoder().encode(text)),
        digest,
      }),
    remove: (entry: ContainerEntry) =>
      request<void>('remove', { ...reference(entry), confirm: entry.path }),
    mkdir: (path: string) => request<void>('mkdir', { path }),
  };
}
