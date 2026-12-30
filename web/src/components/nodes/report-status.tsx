import { ArrowsClockwise } from '@phosphor-icons/react';
import { formatTimestamp } from '@/lib/format';
import { useI18n } from '@/hooks/use-i18n';
import { Button } from '@/components/ui/button';

export function ReportStatus({
  report,
}: {
  report: { error?: string; stamp?: number; loading?: boolean; reload: () => void };
}) {
  const { t } = useI18n();
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      {report.error ? (
        <span role="alert" className="max-w-lg break-all text-destructive">
          {report.error}
        </span>
      ) : report.stamp ? (
        formatTimestamp(Math.floor(report.stamp / 1000))
      ) : (
        t('common.loading')
      )}
      <Button
        size="icon-sm"
        variant="ghost"
        onClick={report.reload}
        disabled={report.loading || (!report.stamp && !report.error)}
        aria-label={t('common.refresh')}
      >
        <ArrowsClockwise
          className={report.loading ? 'size-4 motion-safe:animate-spin' : 'size-4'}
        />
      </Button>
    </div>
  );
}
