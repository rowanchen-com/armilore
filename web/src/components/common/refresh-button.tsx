import { ArrowsClockwise } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';

export function RefreshButton({
  loading,
  disabled = false,
  onClick,
  compact = false,
  size = 'sm',
}: {
  loading: boolean;
  disabled?: boolean;
  onClick: () => void;
  compact?: boolean;
  size?: 'default' | 'sm';
}) {
  const { t } = useI18n();
  return (
    <Button
      type="button"
      variant="outline"
      size={compact ? 'icon' : size}
      aria-label={t('common.refresh')}
      title={compact ? t('common.refresh') : undefined}
      disabled={loading || disabled}
      onClick={onClick}
      aria-busy={loading}
    >
      {loading ? (
        <Spinner className="size-3.5" />
      ) : (
        <ArrowsClockwise weight="regular" className="size-3.5" />
      )}
      {!compact && t('common.refresh')}
    </Button>
  );
}
