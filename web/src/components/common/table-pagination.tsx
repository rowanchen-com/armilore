import { CaretLeft, CaretRight } from '@phosphor-icons/react';
import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { pageSizes } from '@/hooks/use-table-page';

type TablePaginationProps = {
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  disabled?: boolean;
} & ({ total: number } | { total: null; hasNext: boolean; summary: ReactNode });

export function CursorPagination<T extends string | number>({
  cursors,
  setCursors,
  next,
  ...props
}: Pick<TablePaginationProps, 'pageSize' | 'onPageSizeChange' | 'disabled'> & {
  cursors: T[];
  setCursors: (cursors: T[]) => void;
  next?: T;
}) {
  return (
    <TablePagination
      {...props}
      total={null}
      summary={null}
      hasNext={next !== undefined}
      page={cursors.length + 1}
      onPageChange={(page) => {
        if (page <= cursors.length + 1) setCursors(cursors.slice(0, page - 1));
        else if (next !== undefined) setCursors([...cursors, next]);
      }}
    />
  );
}

export function TablePagination(props: TablePaginationProps) {
  const { total, page, pageSize, onPageChange, onPageSizeChange, disabled } = props;
  const { t } = useI18n();
  const totalPages = total === null ? null : Math.max(1, Math.ceil(total / pageSize));
  const hasNext = props.total === null ? props.hasNext : page < (totalPages ?? 1);

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 text-xs text-muted-foreground">
      <span className="tabular-nums">
        {props.total === null ? props.summary : t('common.totalCount', { total: props.total })}
      </span>

      <div className="flex flex-wrap items-center gap-2.5">
        <NativeSelect
          size="sm"
          disabled={disabled}
          aria-label={t('common.pageSize')}
          value={String(pageSize)}
          wrapperClassName="w-fit max-w-44"
          onChange={(e) => {
            onPageSizeChange(Number(e.target.value));
            onPageChange(1);
          }}
        >
          {pageSizes.map((n) => (
            <NativeSelectOption value={String(n)} key={n}>
              {t('common.perPage', { n })}
            </NativeSelectOption>
          ))}
        </NativeSelect>

        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            disabled={disabled || page <= 1}
            onClick={() => onPageChange(page - 1)}
            aria-label={t('common.previousPage')}
          >
            <CaretLeft weight="bold" className="size-3.5" />
          </Button>
          <span className="min-w-[54px] text-center font-mono text-xs text-foreground tabular-nums">
            {totalPages === null ? page : `${page} / ${totalPages}`}
          </span>
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            disabled={disabled || !hasNext}
            onClick={() => onPageChange(page + 1)}
            aria-label={t('common.nextPage')}
          >
            <CaretRight weight="bold" className="size-3.5" />
          </Button>
        </div>
      </div>
    </div>
  );
}
