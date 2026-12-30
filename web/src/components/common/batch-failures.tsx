import { toast } from 'sonner';
import { copyText } from '@/lib/clipboard';
import type { Translate } from '@/lib/i18n';

export function showBatchFailures(
  t: Translate,
  processed: number,
  failed: number,
  items: { path: string; error: string }[],
) {
  const summary = t('sysx.batchResult', { processed, failed });
  toast.error(summary, {
    duration: Infinity,
    closeButton: true,
    description: (
      <ol className="max-h-[min(45vh,20rem)] min-w-0 space-y-2 overflow-y-auto break-words pr-2 text-xs select-text">
        {items.map((item, index) => (
          <li key={index} className="[overflow-wrap:anywhere]">
            <strong className="block font-mono">{item.path}</strong>
            {item.error}
          </li>
        ))}
      </ol>
    ),
    action: {
      label: t('common.copy'),
      onClick: async () => {
        const copied = await copyText(
          [summary, ...items.map((item) => item.path + ' — ' + item.error)].join('\n'),
        );
        if (copied) toast.success(t('common.copied'));
        else toast.error(t('common.copyManual'));
      },
    },
  });
}
