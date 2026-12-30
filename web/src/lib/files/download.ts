import { apiUrl, attachmentHeaders } from '@/lib/api';
import type { Translate } from '@/lib/i18n';

type FileSource = { path: string; revision?: string | null };
type ArchiveSource = { endpoint: string; revision?: string | null };
type VersionedSource = (FileSource | ArchiveSource) & { name?: string; size?: number };
export type DownloadSource = VersionedSource | { log: string; name?: string };

function endpoint(source: VersionedSource) {
  const route =
    'path' in source
      ? '/files/download?' + new URLSearchParams({ path: source.path })
      : source.endpoint;
  if (!source.revision) return route;
  return (
    route + (route.includes('?') ? '&' : '?') + new URLSearchParams({ revision: source.revision })
  );
}

export function fileUrl(source: FileSource) {
  return apiUrl(endpoint(source));
}

const checking = new Set<string>();

export async function download(source: DownloadSource, t: Translate) {
  let route = 'log' in source ? source.log : endpoint(source);
  const key = route;
  if (checking.has(key)) return;
  checking.add(key);
  try {
    const head = await attachmentHeaders(route).catch(() => {
      throw new Error(t('common.networkError'));
    });
    if ([401, 403].includes(head.status)) throw new Error(t('fs.downloadAccess'));
    if ([400, 404, 409, 412].includes(head.status)) throw new Error(t('fs.outputChanged'));
    if (!head.ok || !head.headers.get('content-disposition')?.startsWith('attachment;'))
      throw new Error(t('fs.downloadFailed'));

    // Live logs can grow between HEAD and GET. Other downloads must pin the
    // exact version opened by HEAD, including archives with their own selector.
    if (!('log' in source)) {
      const version = head.headers.get('etag')?.match(/^"([0-9a-f]{64})"$/)?.[1];
      if (!version) throw new Error(t('fs.downloadFailed'));
      if (
        (source.revision && source.revision !== version) ||
        (source.size != null && head.headers.get('content-length') !== String(source.size))
      )
        throw new Error(t('fs.outputChanged'));
      if (!new URL(apiUrl(route), window.location.origin).searchParams.has('revision')) {
        route = endpoint({ ...source, revision: version });
      }
    }
    const link = document.createElement('a');
    link.href = apiUrl(route);
    link.download = source.name ?? '';
    link.click();
  } finally {
    checking.delete(key);
  }
}
