import { ArrowsClockwise } from '@phosphor-icons/react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';

interface LoadStatusProps {
  ready: boolean;
  error: string;
  refreshing: boolean;
  onRefresh: () => void;
}

/** Keep prior results visible and retryable after a background request fails. */
export function LoadStatus({ ready, error, refreshing, onRefresh }: LoadStatusProps) {
  const { t } = useI18n();
  if (error) {
    return (
      <Alert variant="warning">
        <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0 [overflow-wrap:anywhere]">{error}</span>
          <Button size="sm" variant="outline" disabled={refreshing} onClick={onRefresh}>
            {refreshing ? <Spinner /> : <ArrowsClockwise className="size-4" />}
            {t('common.refresh')}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  if (ready) return null;
  return (
    <div
      role="status"
      className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground"
    >
      <Spinner /> {t('common.loading')}
    </div>
  );
}
