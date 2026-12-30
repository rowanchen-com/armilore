import { useRef, useState } from 'react';

import { CopyButton } from '@/components/common/copy-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { useI18n } from '@/hooks/use-i18n';

/**
 * A token or key the server shows only once. When copying fails, the box turns into a warning,
 * the value is selected, and a note asks the user to copy it by hand.
 */
export function OneTimeSecret({ value }: { value: string }) {
  const { t } = useI18n();
  const valueRef = useRef<HTMLElement>(null);
  const [copyFailed, setCopyFailed] = useState(false);

  function handleCopyResult(copied: boolean) {
    setCopyFailed(!copied);
    if (!copied && valueRef.current) {
      window.getSelection()?.selectAllChildren(valueRef.current);
    }
  }

  return (
    <div className="space-y-3">
      <Alert variant={copyFailed ? 'warning' : 'success'} className="p-3">
        <AlertDescription>
          <code
            ref={valueRef}
            className="font-mono break-all text-foreground tabular-nums select-all"
          >
            {value}
          </code>
        </AlertDescription>
      </Alert>
      {copyFailed && (
        <p role="alert" className="text-xs text-destructive">
          {t('common.copyManual')}
        </p>
      )}
      {/* CopyButton also renders a live region; the wrapper keeps `space-y` from adding a gap below. */}
      <div>
        <CopyButton text={value} variant="outline" showLabel onCopyResult={handleCopyResult} />
      </div>
    </div>
  );
}
