import { useState } from 'react';
import { TablePagination } from '@/components/common/table-pagination';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/hooks/use-i18n';

export function useRuleList<T>(
  records: T[],
  describe: (record: T) => string,
  placeholder: 'fw.searchRules' | 'fw.searchAddress' = 'fw.searchRules',
) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [requestedPage, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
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
      <Input
        type="search"
        aria-label={t(placeholder)}
        placeholder={t(placeholder)}
        value={query}
        className="w-full sm:w-64"
        onChange={(e) => {
          setPage(1);
          setQuery(e.target.value);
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
