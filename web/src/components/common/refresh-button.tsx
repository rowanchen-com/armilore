import { ArrowsClockwise } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';

export function RefreshButton({ loading, onClick }: { loading: boolean; onClick: () => void }) {
  const { t } = useI18n();
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={loading}
      onClick={onClick}
      aria-busy={loading}
    >
      {loading ? (
        <Spinner className="size-3.5" />
      ) : (
        <ArrowsClockwise weight="regular" className="size-3.5" />
      )}
      {t('common.refresh')}
    </Button>
  );
}
