import { useState } from 'react';
import { CopyButton } from '@/components/common/copy-button';
import { StatusBadge } from '@/components/common/status-badge';
import { NativeInput } from '@/components/ui/native-input';
import { Badge } from '@/components/ui/badge';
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

export type MaintenanceResult = {
  table: string;
  status: 'running' | 'queued' | 'success' | 'failed' | 'interrupted' | 'skipped';
  rows: string | null;
  error: string | null;
};

export function MaintenanceReport({
  items,
  action,
  target,
}: {
  items: MaintenanceResult[];
  action: string;
  target?: string;
}) {
  const { t, locale } = useI18n();
  const [unfinished, setUnfinished] = useState(false);
  const visible = unfinished ? items.filter((item) => item.status !== 'success') : items;
  const count = action === 'sql.count';
  const completed = items.filter((item) => item.status === 'success').length;
  const unknown = items.some((item) => item.status === 'interrupted');
  return (
    <>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <strong>{taskAction(action, t)}</strong>
        {target && <span className="min-w-0 break-all font-mono text-xs">{target}</span>}
        <span className="tabular-nums text-muted-foreground">
          {t('common.success')} {completed} / {items.length}
        </span>
        <label className="ml-auto flex items-center gap-2">
          <NativeInput
            type="checkbox"
            className="accent-primary"
            checked={unfinished}
            onChange={(e) => setUnfinished(e.target.checked)}
          />
          {t('tableOps.hideSuccess')}
        </label>
      </div>
      {unknown && (
        <p className="text-sm text-destructive" role="alert">
          {t('tableOps.halted')}
        </p>
      )}
      <div className="min-h-0 overflow-auto rounded-md border [&_[data-slot=table-container]]:overflow-visible">
        <Table>
          <TableHeader className="sticky top-0 z-10 bg-card">
            <TableRow>
              <TableHead>{t('common.name')}</TableHead>
              <TableHead>{t('common.status')}</TableHead>
              {count && <TableHead className="text-right">{t('tableOps.count')}</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.map((item) => (
              <TableRow key={item.table}>
                <TableCell className="min-w-36 max-w-96 whitespace-normal">
                  <div className="flex items-center gap-1">
                    <span className="font-mono [overflow-wrap:anywhere]">{item.table}</span>
                    <CopyButton text={item.table} size="icon-xs" variant="ghost" />
                  </div>
                </TableCell>
                <TableCell className="whitespace-normal">
                  {item.status === 'skipped' || item.status === 'queued' ? (
                    <Badge variant="secondary">
                      {t(item.status === 'queued' ? 'status.queued' : 'tableOps.skipped')}
                    </Badge>
                  ) : (
                    <StatusBadge status={item.status} />
                  )}
                  {item.error && (
                    <p className="mt-1 text-xs text-destructive [overflow-wrap:anywhere]">
                      {item.error}
                    </p>
                  )}
                </TableCell>
                {count && (
                  <TableCell className="text-right tabular-nums">
                    {item.rows == null ? (
                      '—'
                    ) : (
                      <div className="flex items-center justify-end gap-1">
                        {BigInt(item.rows).toLocaleString(locale)}
                        <CopyButton text={item.rows} size="icon-xs" variant="ghost" />
                      </div>
                    )}
                  </TableCell>
                )}
              </TableRow>
            ))}
            {!visible.length && (
              <TableRow>
                <TableCell
                  colSpan={count ? 3 : 2}
                  className="py-8 text-center text-muted-foreground"
                >
                  {t('common.empty')}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </>
  );
}
