import { TablePagination } from '@/components/common/table-pagination';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableHeader,
  TableRow,
  TableHead,
  TableBody,
  TableCell,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { LocalRowActions } from './local-inventory-actions';
import type { LocalInventory } from './use-local-inventory';

export function LocalInventoryTable({ inventory }: { inventory: LocalInventory }) {
  const { t } = useI18n();
  const { snapshot, failure, focus, query, setQuery, accounts, actions } = inventory;
  const { rows, columns, batch, page, choices, picked, pickedNames, setSelected, accountHost } =
    inventory.table;

  if (!snapshot) {
    return !failure && <p className="text-sm text-muted-foreground">{t('common.loading')}</p>;
  }
  return (
    <>
      <Table>
        <TableHeader>
          <TableRow>
            {batch && <TableHead className="w-9" aria-label={t('jobs.dbSet')} />}
            {columns.map((c) => (
              <TableHead key={c}>{c}</TableHead>
            ))}
            <TableHead className="text-right">{t('common.actions')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.length === 0 && (
            <TableRow>
              <TableCell
                colSpan={columns.length + (batch ? 2 : 1)}
                className="py-8 text-center text-muted-foreground"
              >
                {focus ? (
                  t('bk.instanceGone', { name: focus })
                ) : query.trim() ? (
                  <>
                    {t('common.noResults')}{' '}
                    <Button variant="link" size="sm" onClick={() => setQuery('')}>
                      {t('common.clearFilters')}
                    </Button>
                  </>
                ) : (
                  t('common.empty')
                )}
              </TableCell>
            </TableRow>
          )}
          {page.rows.map((row) => (
            <TableRow key={JSON.stringify([row[0], accountHost(row)])}>
              {batch && (
                <TableCell>
                  {choices.has(row[0]) && (
                    <NativeInput
                      type="checkbox"
                      className="accent-primary"
                      aria-label={row[0]}
                      checked={pickedNames.has(row[0])}
                      onChange={(e) =>
                        setSelected(
                          e.target.checked
                            ? [...picked, row[0]]
                            : picked.filter((name) => name !== row[0]),
                        )
                      }
                    />
                  )}
                </TableCell>
              )}
              {row.map((v, i) => (
                <TableCell key={i} className="max-w-72 truncate font-mono text-xs" title={v}>
                  {v}
                </TableCell>
              ))}
              <TableCell>
                <div className="flex items-center justify-end gap-1.5">
                  <LocalRowActions
                    accounts={accounts}
                    snapshot={snapshot}
                    name={row[0]}
                    host={accountHost(row)}
                    managed={choices.has(row[0])}
                    actions={actions}
                  />
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {page.pagination && <TablePagination {...page.pagination} />}
    </>
  );
}
