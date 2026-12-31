import { useState } from 'react';

// Only paginate data that was already fetched as a complete collection.
export function useTablePage<T>(rows: readonly T[], scope = '') {
  const [cursor, setCursor] = useState({ scope, page: 1 });
  const requested = cursor.scope === scope ? cursor.page : 1;
  const setPage = (page: number) => setCursor({ scope, page });
  const [size, setSize] = useState(20);
  const page = Math.min(requested, Math.max(1, Math.ceil(rows.length / size)));
  const start = (page - 1) * size;
  return {
    rows: rows.slice(start, start + size),
    first: () => setPage(1),
    pagination:
      rows.length > 20
        ? {
            total: rows.length,
            page,
            pageSize: size,
            onPageChange: setPage,
            onPageSizeChange: setSize,
          }
        : undefined,
  };
}
