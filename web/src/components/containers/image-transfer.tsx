import { useI18n } from '@/hooks/use-i18n';
import { dockerBytes } from '@/lib/docker/resources';
import type { MessageKey } from '@/lib/i18n';
import { ProgressBar } from '@/components/ui/progress';
import { Spinner } from '@/components/ui/spinner';

const phases: Record<string, MessageKey> = {
  'Pulling fs layer': 'containers.layerWaiting',
  Waiting: 'containers.layerWaiting',
  Preparing: 'containers.layerWaiting',
  Downloading: 'containers.layerDownload',
  Pushing: 'containers.layerUpload',
  'Verifying Checksum': 'containers.layerCheck',
  Extracting: 'containers.layerExtract',
  'Download complete': 'containers.layerDownloaded',
  'Already exists': 'containers.layerCached',
  'Layer already exists': 'containers.layerCached',
  'Pull complete': 'containers.layerReady',
  Pushed: 'containers.layerReady',
};

function layerInfo(text: string) {
  const phase = text.split(/\s+\[/, 1)[0].trim();
  const amount = text.match(/([\d.]+\s*[kmgtpe]?i?B)\s*\/\s*([\d.]+\s*[kmgtpe]?i?B)$/i);
  const current = amount && dockerBytes(amount[1]);
  const total = amount && dockerBytes(amount[2]);
  const ratio = total && current != null ? Math.min(1, current / total) : null;
  return { phase, ratio, amount: amount?.[0] };
}

export function ImageTransfer({ output }: { output?: string }) {
  const { t } = useI18n();
  const layers = new Map<string, string>();
  let summary = '';
  for (const line of (output ?? '').split(/[\r\n]+/)) {
    const match = line.match(/^([a-f0-9]{12,64}): (.+)$/i);
    if (match) layers.set(match[1], match[2]);
    else if (line && !line.startsWith('[armilore]')) summary = line;
  }
  return (
    <div className="grid w-full min-w-0 gap-2 rounded-md border bg-card p-3 text-xs">
      <div className="flex min-w-0 items-center gap-2">
        <Spinner className="size-3.5 shrink-0 text-primary" />
        <span className="truncate" title={summary}>
          {summary || t('common.running')}
        </span>
        {!!layers.size && (
          <span className="ml-auto shrink-0 tabular-nums">
            {t('containers.layers')} · {layers.size}
          </span>
        )}
      </div>
      {!!layers.size && (
        <ul className="max-h-48 divide-y overflow-auto">
          {Array.from(layers, ([id, value]) => {
            const { phase, ratio, amount } = layerInfo(value);
            const label = Object.hasOwn(phases, phase) ? t(phases[phase]) : phase;
            return (
              <li key={id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
                <code className="text-muted-foreground" title={id}>
                  {id.slice(0, 12)}
                </code>
                <span title={value} className="break-all">
                  {label}
                </span>
                {ratio != null && (
                  <ProgressBar
                    className="min-w-16 flex-1"
                    aria-label={label}
                    max={1}
                    value={ratio}
                  />
                )}
                {amount && <span className="ml-auto tabular-nums">{amount}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
