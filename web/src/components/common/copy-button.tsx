import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { Check, Copy, X } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { useI18n } from '@/hooks/use-i18n';
import { copyText } from '@/lib/clipboard';
import type { MessageKey } from '@/lib/i18n';
import { cn } from '@/lib/utils';

type CopyState = 'idle' | 'copied' | 'failed';

const STATE_LABELS: Record<CopyState, MessageKey> = {
  idle: 'common.copy',
  copied: 'common.copied',
  failed: 'common.copyFailed',
};

/** How long the outcome stays on the button before it returns to "Copy". */
const RESULT_MS = 2000;

interface CopyButtonProps extends Omit<
  ComponentProps<typeof Button>,
  'onClick' | 'children' | 'asChild'
> {
  /** Text to put on the clipboard. */
  text: string;
  /** Show the state as text next to the icon. Without it the button is icon-only. */
  showLabel?: boolean;
  /** More specific action when several copy targets share a toolbar. */
  label?: string;
  /** Called with the outcome of every attempt. */
  onCopyResult?: (copied: boolean) => void;
}

/**
 * Copies `text` and shows the real outcome: a check mark when the browser copied it, a cross
 * and a toast asking the user to copy by hand when it did not.
 */
export function CopyButton({
  text,
  showLabel = false,
  label: action,
  onCopyResult,
  size,
  ...props
}: CopyButtonProps) {
  const { t } = useI18n();
  const [state, setState] = useState<CopyState>('idle');
  const timerRef = useRef<number | undefined>(undefined);
  const label = state === 'idle' && action ? action : t(STATE_LABELS[state]);
  const Icon = state === 'copied' ? Check : state === 'failed' ? X : Copy;
  const iconSize =
    size === 'sm' ? 'size-3.5' : size === 'xs' || size === 'icon-xs' ? 'size-3' : undefined;

  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  async function handleCopy() {
    const copied = await copyText(text);
    setState(copied ? 'copied' : 'failed');
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setState('idle'), RESULT_MS);
    if (!copied) toast.error(t('common.copyManual'));
    onCopyResult?.(copied);
  }

  return (
    <>
      <Button
        {...props}
        size={size}
        aria-label={showLabel ? undefined : label}
        title={showLabel ? undefined : label}
        onClick={() => void handleCopy()}
      >
        <Icon
          className={cn(
            iconSize,
            state === 'copied' && 'text-success',
            state === 'failed' && 'text-destructive',
          )}
        />
        {showLabel && label}
      </Button>
      <span className="sr-only" aria-live="polite">
        {state === 'idle' ? '' : label}
      </span>
    </>
  );
}
