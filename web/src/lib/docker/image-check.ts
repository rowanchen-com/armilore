import type { Translate } from '@/lib/i18n';

export const labels = {
  version: 'containers.checkVersion',
  changed: 'containers.checkChanged',
  current: 'containers.checkCurrent',
  pinned: 'containers.checkPinned',
  registry: 'containers.checkRegistry',
  rate_limited: 'containers.checkLimit',
  access: 'containers.checkAccess',
  unknown_manifest: 'containers.checkUnknown',
  platform: 'containers.checkPlatform',
  timeout: 'containers.checkTimeout',
  failed: 'common.failed',
} as const;

export type Recommendation = {
  image: string;
  image_id: string;
  target: string;
  fingerprint: { manifest: string; config: string };
};
export type Check = Partial<Recommendation> & {
  id: string;
  name?: string;
  state: keyof typeof labels;
  platform?: string;
  tag_only?: boolean;
  checked_at?: number;
  error?: string;
};
export type ImageCheckTask = {
  id: number;
  status: string;
  created_at: number;
  finished_at?: number;
  cancellable: boolean;
  cancelling: boolean;
  results: Check[];
  total: number;
  error?: string;
};
export type ImageCheckStatus = { hour: number | null; task?: ImageCheckTask };

export function available(result?: Check) {
  return result?.state === 'changed' || result?.state === 'version';
}

export function checkLog(output: string, t: Translate) {
  return output
    .split('\n')
    .flatMap((line) => {
      if (line.startsWith('[progress] ')) return [];
      if (line.startsWith('[images] '))
        return [t('containers.checkImages') + ' · ' + line.slice(9)];
      if (!line.startsWith('[image] ')) return [line];
      try {
        const row = JSON.parse(line.slice(8)) as Check;
        if (!Object.hasOwn(labels, row.state)) return [line];
        return [
          [
            row.name || row.id,
            row.image,
            row.target && row.target !== row.image && '→ ' + row.target,
            row.platform,
            t(labels[row.state]),
            row.tag_only && t('containers.checkTagOnly'),
          ]
            .filter(Boolean)
            .join('  '),
        ];
      } catch {
        return [line];
      }
    })
    .join('\n');
}
