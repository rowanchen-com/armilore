import { CaretLeft, CaretRight } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/hooks/use-i18n';
import type { useRecoveryPage } from './use-recovery-page';

export function RecoveryPager({ view }: { view: ReturnType<typeof useRecoveryPage> }) {
  const { t } = useI18n();
  const { page, previous, next } = view;
  if (!page) return null;
  return (
    <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground tabular-nums">
      <span aria-live="polite" className="mr-1">
        {t('fs.range', {
          first: page.total ? page.start + 1 : 0,
          last: page.start + page.entries.length,
          total: page.total,
        })}
      </span>
      {(previous || next) && (
        <>
          <Button
            size="icon-xs"
            variant="outline"
            disabled={!previous}
            aria-label={t('common.previousPage')}
            onClick={previous}
          >
            <CaretLeft />
          </Button>
          <Button
            size="icon-xs"
            variant="outline"
            disabled={!next}
            aria-label={t('common.nextPage')}
            onClick={next}
          >
            <CaretRight />
          </Button>
        </>
      )}
    </div>
  );
}
