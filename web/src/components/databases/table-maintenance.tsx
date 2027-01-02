import { useState } from 'react';
import { AsyncButton } from '@/components/common/async-button';
import { CopyButton } from '@/components/common/copy-button';
import { NativeInput } from '@/components/ui/native-input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { taskAction } from '@/lib/tasks/actions';
import { formatBytes, formatTimestamp } from '@/lib/format';
import type { MaintenancePlan, Relation, TableOperation } from '@/lib/databases/sql-diagnostics';

type Eligible = Relation & { revision: string };
function selectable(row: Relation): row is Eligible {
  return !!row.revision && row.operations.length > 0;
}
function identity(row: Relation) {
  return JSON.stringify([row.namespace, row.name, row.engine, row.revision]);
}

export function TableMaintenance({
  rows,
  postgres,
  database,
  disabled,
  submit,
}: {
  rows: Relation[];
  postgres: boolean;
  database: string;
  disabled: boolean;
  submit: (plan: MaintenancePlan) => Promise<void>;
}) {
  const { t, locale } = useI18n();
  const [selection, setSelection] = useState(new Set<string>());
  const available = rows.filter(selectable);
  const picked = available.filter((row) => selection.has(identity(row)));
  const all = picked.length > 0 && picked.length === available.length;
  const actions =
    picked[0]?.operations.filter((op) => picked.every((row) => row.operations.includes(op))) ?? [];
  const size = formatBytes(picked.reduce((sum, row) => sum + row.bytes, 0));
  const summary = t('tableOps.selected', { count: picked.length, size });
  const subjects =
    picked
      .slice(0, 3)
      .map((row) => (postgres ? row.namespace + '.' + row.name : row.name))
      .join(', ') + (picked.length > 3 ? ' …' : '');
  const integer = (n: number | null) => (n == null ? '—' : n.toLocaleString(locale));
  function toggle(key: string, checked: boolean) {
    const next = new Set(selection);
    if (checked) next.add(key);
    else next.delete(key);
    setSelection(next);
  }
  async function run(operation: TableOperation) {
    await submit({
      database,
      confirmation: database,
      operation,
      tables: picked.map(({ name, namespace, engine, revision }) => ({
        name,
        namespace,
        engine,
        revision,
      })),
    });
    setSelection(new Set());
  }
  if (!rows.length)
    return (
      <p role="status" className="py-10 text-center text-muted-foreground">
        {t('common.empty')}
      </p>
    );
  return (
    <>
      <div className="flex min-h-8 flex-wrap items-center gap-2">
        <span className="mr-auto text-xs text-muted-foreground" aria-live="polite">
          {picked.length ? summary : available.length ? t('tableOps.select') : t('diag.observe')}
        </span>
        {actions.map((operation) => {
          const title = taskAction('sql.' + operation, t);
          const risky = ['vacuum_full', 'repair', 'optimize', 'repack'].includes(operation);
          const hint =
            operation === 'count'
              ? t('tableOps.countHint')
              : operation === 'vacuum_full'
                ? t('tableOps.fullHint')
                : operation === 'repack'
                  ? t('tableOps.repackHint')
                  : risky
                    ? t('tableOps.rebuildHint')
                    : t('tableOps.statsHint');
          return (
            <AsyncButton
              key={operation}
              size="sm"
              variant="outline"
              className={risky ? 'text-destructive' : undefined}
              disabled={disabled}
              confirm={{
                title: title + ' · ' + database,
                confirmText: title,
                destructive: risky,
                typeToConfirm: risky ? database : undefined,
                description: [summary, subjects, hint, risky && t('tableOps.backup')]
                  .filter(Boolean)
                  .join('\n'),
              }}
              onClick={() => run(operation)}
            >
              {title}
            </AsyncButton>
          );
        })}
      </div>
      <div className="rounded-md border [&_[data-slot=table-container]]:max-h-[40vh] [&_[data-slot=table-container]]:overflow-auto">
        <Table className="tabular-nums">
          <TableHeader className="sticky top-0 z-10 bg-card">
            <TableRow>
              <TableHead className="w-9">
                <NativeInput
                  type="checkbox"
                  className="size-4 align-middle accent-primary"
                  ref={(node) => {
                    if (node) node.indeterminate = picked.length > 0 && !all;
                  }}
                  disabled={disabled || !available.length}
                  checked={all}
                  aria-label={t('tableOps.all')}
                  title={t('tableOps.all')}
                  onChange={(e) =>
                    setSelection(new Set(e.target.checked ? available.map(identity) : []))
                  }
                />
              </TableHead>
              <TableHead>{t('common.name')}</TableHead>
              <TableHead className="text-right">{t('diag.estimated')}</TableHead>
              {postgres && <TableHead className="text-right">{t('tableOps.dead')} / %</TableHead>}
              <TableHead className="text-right">{t('diag.data')}</TableHead>
              <TableHead className="text-right">{t('diag.indexes')}</TableHead>
              <TableHead className="text-right">{t('backups.size')}</TableHead>
              {postgres && (
                <>
                  <TableHead className="text-right">{t('tableOps.lastVacuum')}</TableHead>
                  <TableHead className="text-right">{t('tableOps.lastAnalyze')}</TableHead>
                </>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => {
              const key = identity(row);
              const eligible = selectable(row);
              const checked = eligible && selection.has(key);
              const total = (row.dead ?? 0) + (row.estimated ?? 0);
              return (
                <TableRow key={key} data-state={checked ? 'selected' : undefined}>
                  <TableCell>
                    <NativeInput
                      type="checkbox"
                      className="size-4 align-middle accent-primary"
                      checked={checked}
                      disabled={disabled || !eligible}
                      aria-label={row.namespace + '.' + row.name}
                      onChange={(e) => toggle(key, e.target.checked)}
                    />
                  </TableCell>
                  <TableCell className="min-w-36 max-w-80 whitespace-normal [overflow-wrap:anywhere]">
                    <div className="flex items-center gap-1">
                      <span className="font-mono">{row.name}</span>
                      <CopyButton size="icon-xs" variant="ghost" text={row.name} />
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {[
                        postgres && row.namespace,
                        row.engine,
                        row.collation,
                        !eligible && t('diag.observe'),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                  </TableCell>
                  <TableCell className="text-right">{integer(row.estimated)}</TableCell>
                  {postgres && (
                    <TableCell className="text-right">
                      {integer(row.dead)}
                      <div className="text-xs text-muted-foreground">
                        {row.dead != null && total
                          ? (row.dead / total).toLocaleString(locale, {
                              style: 'percent',
                              maximumFractionDigits: 1,
                            })
                          : '—'}
                      </div>
                    </TableCell>
                  )}
                  <TableCell className="text-right">
                    {formatBytes(Math.max(0, row.bytes - row.indexes))}
                  </TableCell>
                  <TableCell className="text-right">{formatBytes(row.indexes)}</TableCell>
                  <TableCell className="text-right font-medium">{formatBytes(row.bytes)}</TableCell>
                  {postgres && (
                    <>
                      <TableCell className="text-right">
                        {formatTimestamp(row.last_vacuum)}
                      </TableCell>
                      <TableCell className="text-right">
                        {formatTimestamp(row.last_analyze)}
                      </TableCell>
                    </>
                  )}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </>
  );
}
