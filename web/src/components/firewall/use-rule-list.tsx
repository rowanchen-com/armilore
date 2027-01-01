import { usePanelCacheState } from '@/hooks/use-panel-cache-state';
import { useState } from 'react';
import { SearchField } from '@/components/common/search-field';
import { TablePagination } from '@/components/common/table-pagination';
import { useI18n } from '@/hooks/use-i18n';
import { usePageSize } from '@/hooks/use-table-page';

export function useRuleList<T>(
  cacheKey: string,
  records: T[],
  describe: (record: T) => string,
  placeholder: 'fw.searchRules' | 'fw.searchAddress' = 'fw.searchRules',
) {
  const { t } = useI18n();
  const [query, setQuery] = usePanelCacheState('search', cacheKey, '');
  const [requestedPage, setPage] = useState(1);
  const [pageSize, setPageSize] = usePageSize(cacheKey);
  const keywords = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const filtered = keywords.length
    ? records.filter((row) => {
        const text = describe(row).toLowerCase();
        return keywords.every((term) => text.includes(term));
      })
    : records;
  const page = Math.max(1, Math.min(requestedPage, Math.ceil(filtered.length / pageSize)));
  const start = (page - 1) * pageSize;
  const rows = filtered.slice(start, start + pageSize);
  return {
    rows,
    total: filtered.length,
    search: (records.length > 0 || !!query) && (
      <SearchField
        label={t(placeholder)}
        value={query}
        className="w-full sm:w-64"
        onChange={(value) => {
          setPage(1);
          setQuery(value);
        }}
      />
    ),
    pager: filtered.length > 20 && (
      <TablePagination
        page={page}
        pageSize={pageSize}
        total={filtered.length}
        onPageChange={setPage}
        onPageSizeChange={setPageSize}
      />
    ),
  };
}
