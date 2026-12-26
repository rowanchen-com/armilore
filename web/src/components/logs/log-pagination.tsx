import { CaretLeft, CaretRight } from '@phosphor-icons/react';

import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';

interface LogPaginationProps {
  total: number;
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
}

export function LogPagination({
  total,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
}: LogPaginationProps) {
  const { t } = useI18n();
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 text-xs text-muted-foreground">
      <span className="tabular-nums">{t('logs.totalCount', { total })}</span>

      <div className="flex items-center gap-2.5">
        <NativeSelect
          size="sm"
          aria-label="Page size"
          value={String(pageSize)}
          wrapperClassName="w-[104px]"
          onChange={(e) => {
            onPageSizeChange(Number(e.target.value));
            onPageChange(1);
          }}
        >
          <NativeSelectOption value="20">{t('logs.perPage', { n: 20 })}</NativeSelectOption>
          <NativeSelectOption value="50">{t('logs.perPage', { n: 50 })}</NativeSelectOption>
          <NativeSelectOption value="100">{t('logs.perPage', { n: 100 })}</NativeSelectOption>
        </NativeSelect>

        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            disabled={page <= 1}
            onClick={() => onPageChange(page - 1)}
            aria-label="Previous page"
          >
            <CaretLeft weight="bold" className="size-3.5" />
          </Button>
          <span className="min-w-[54px] text-center font-mono text-xs text-foreground tabular-nums">
            {page} / {totalPages}
          </span>
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            disabled={page >= totalPages}
            onClick={() => onPageChange(page + 1)}
            aria-label="Next page"
          >
            <CaretRight weight="bold" className="size-3.5" />
          </Button>
        </div>
      </div>
    </div>
  );
}
