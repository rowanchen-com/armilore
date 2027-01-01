import { useState } from 'react';
import { Heartbeat } from '@phosphor-icons/react';

import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import {
  DialogPresence,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useI18n } from '@/hooks/use-i18n';
import { apiRequest, errorMessage } from '@/lib/api';

interface Result {
  available: boolean;
  passed?: boolean;
  device?: string;
  message?: string | null;
  data?: unknown;
}

export function SmartButton({ device, disabled }: { device: string; disabled: boolean }) {
  const { t } = useI18n();
  const [result, setResult] = useState<Result>();
  const [loading, setLoading] = useState(false);
  async function inspect() {
    setLoading(true);
    try {
      setResult(
        await apiRequest<Result>('/system/storage/smart?device=' + encodeURIComponent(device)),
      );
    } catch (error) {
      setResult({ available: false, message: errorMessage(error) });
    } finally {
      setLoading(false);
    }
  }
  return (
    <>
      <AsyncButton
        size="icon-sm"
        variant="ghost"
        disabled={disabled || loading}
        onClick={inspect}
        aria-label={t('sysx.smartTitle')}
        title={t('sysx.smartTitle')}
      >
        <Heartbeat className="size-3.5" />
      </AsyncButton>
      <DialogPresence>
        {result && (
          <Dialog open onOpenChange={(open) => !open && setResult(undefined)}>
            <DialogContent className="max-w-2xl">
              <DialogHeader>
                <DialogTitle>{t('sysx.smartTitle')}</DialogTitle>
                <DialogDescription className="font-mono">{result.device || device}</DialogDescription>
              </DialogHeader>
              <div className="space-y-3">
                <p
                  className={
                    result.passed === false
                      ? 'text-sm text-destructive'
                      : 'text-sm text-muted-foreground'
                  }
                >
                  {result.available && result.passed === true
                    ? t('sysx.smartPassed')
                    : result.available && result.passed === false
                      ? t('sysx.smartFailed')
                      : t('sysx.smartUnavailable')}
                </p>
                {result.message && (
                  <p className="break-words text-xs text-muted-foreground">{result.message}</p>
                )}
                {result.data != null && (
                  <pre className="max-h-[50vh] overflow-auto rounded-lg border bg-muted/30 p-3 font-mono text-xs">
                    {String(JSON.stringify(result.data, null, 2) ?? '')}
                  </pre>
                )}
              </div>
              <Button variant="outline" onClick={() => setResult(undefined)}>
                {t('common.close')}
              </Button>
            </DialogContent>
          </Dialog>
        )}
      </DialogPresence>
    </>
  );
}
