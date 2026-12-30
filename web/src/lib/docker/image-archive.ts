import { formatBytes } from '@/lib/format';
import type { Translate } from '@/lib/i18n';

type Manifest = { bytes: number };
export type ArchiveReport = Manifest &
  (
    | { kind: 'export'; path: string; revision: string; sha256: string }
    | {
        kind: 'import';
        sha256?: string;
        verified: boolean;
        output: string;
        warnings: string;
        truncated: boolean;
        images: string[];
      }
  );
export function archiveReport(output?: string): ArchiveReport | undefined {
  const marker = output?.match(/^\[docker (import|export)\] /);
  if (!marker || !output) return;
  try {
    const data = JSON.parse(output.slice(marker[0].length));
    if (!Number.isSafeInteger(data?.bytes) || data.bytes < 1) return;
    const hasDigest = typeof data.sha256 === 'string' && /^[a-f0-9]{64}$/.test(data.sha256);
    if (!hasDigest && (marker[1] === 'export' || data.verified === true || data.sha256 != null))
      return;
    if (marker[1] === 'export') {
      if (
        typeof data.path !== 'string' ||
        !data.path.startsWith('/') ||
        !/^[a-f0-9]{64}$/.test(data.revision)
      )
        return;
      return { ...data, kind: 'export' };
    }
    if (
      typeof data.output !== 'string' ||
      typeof data.warnings !== 'string' ||
      typeof data.truncated !== 'boolean'
    )
      return;
    // Docker also emits "Loaded image ID" for untagged images. Keep its
    // original output for the log, including unrecognized/localized messages.
    const names = Array.from(
      (data.output as string).matchAll(/^Loaded image(?: ID)?:[ \t]+(\S+)[ \t]*\r?$/gm),
      (m) => m[1],
    );
    return {
      ...data,
      kind: 'import',
      sha256: data.sha256 ?? undefined,
      verified: data.verified === true,
      images: [...new Set(names)],
    };
  } catch {
    // The task API may return only a tail while a large log is still loading.
    return;
  }
}

export function archiveLog(report: ArchiveReport, t: Translate) {
  return [
    report.kind === 'export' ? report.path : report.output,
    report.kind === 'import' && report.warnings,
    report.kind === 'import' && report.truncated && t('containers.imageResultCut'),
    formatBytes(report.bytes),
    report.sha256 && 'SHA-256  ' + report.sha256,
    report.kind === 'import' && report.verified && t('fs.digestMatches'),
  ]
    .filter(Boolean)
    .join('\n');
}

export function archiveProgress(raw: string, t: Translate) {
  const mismatch = raw.match(/^\[docker checksum\] ([a-f\d]{64}) ([a-f\d]{64})$/i);
  if (mismatch) return t('fs.importMismatch', { expected: mismatch[1], actual: mismatch[2] });
  const match = raw.match(/^(?:\[(verify|staging|chunks)\] )?(\d+)(?: \/ (\d+))? B$/);
  if (!match) return raw;
  const bytes = Number(match[2]);
  const total = Number(match[3]);
  return [
    match[1] === 'verify' && t('jobs.verify') + ' SHA-256',
    match[1] === 'staging' && t('fs.preparingImport'),
    match[1] === 'chunks' && t('fs.uploadVerifying'),
    total ? formatBytes(bytes) + ' / ' + formatBytes(total) : formatBytes(bytes),
    total > 0 && bytes <= total && Math.floor((bytes * 100) / total) + '%',
  ]
    .filter(Boolean)
    .join(' · ');
}

type CommitReport = {
  id: string;
  tag: string;
  tagged: boolean;
  archive?: string;
  archive_revision?: string;
  archive_sha256?: string;
  archive_bytes?: number;
  error?: string;
};
export function commitReport(output?: string): CommitReport | undefined {
  const marker = '[docker commit] ';
  if (!output?.startsWith(marker)) return;
  try {
    const data = JSON.parse(output.slice(marker.length));
    if (
      /^sha256:[0-9a-f]{64}$/.test(data?.id) &&
      typeof data.tag === 'string' &&
      typeof data.tagged === 'boolean' &&
      (data.archive == null || typeof data.archive === 'string') &&
      (data.archive_sha256 == null || /^[a-f0-9]{64}$/.test(data.archive_sha256)) &&
      (data.archive_revision == null || /^[a-f0-9]{64}$/.test(data.archive_revision)) &&
      (data.error == null || typeof data.error === 'string')
    )
      return data;
  } catch {
    /* A truncated task log is still useful as plain text. */
  }
}
