import { DownloadButton } from '@/components/common/download-button';
import { CopyButton } from '@/components/common/copy-button';
import type { AppArchive } from '@/lib/apps/types';

export function ArchiveLinks({ installId, archive }: { installId: number; archive: AppArchive }) {
  const { name, revision, sha256 } = archive;
  const query = new URLSearchParams({ name, revision });
  const endpoint = '/apps/installed/' + installId + '/archives/download?' + query;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="inline-flex items-center gap-1 text-muted-foreground">
        <span title={sha256}>SHA-256 {sha256.slice(0, 12)}…</span>
        <CopyButton type="button" text={sha256} size="icon-xs" variant="ghost" />
      </span>
      <DownloadButton variant="outline" size="sm" source={{ endpoint, name, size: archive.size }} />
    </div>
  );
}
