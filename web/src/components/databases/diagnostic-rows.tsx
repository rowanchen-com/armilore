import { AsyncButton } from '@/components/common/async-button';
import { CopyButton } from '@/components/common/copy-button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { formatTimestamp } from '@/lib/format';

import { latency, seconds, type Report, type Session } from '@/lib/databases/sql-diagnostics';

export function DiagnosticRows({
  report,
  postgres,
  disconnect,
  disabled,
}: {
  report: Exclude<Report, { view: 'tables' }>;
  postgres: boolean;
  disconnect: (session: Session) => Promise<void>;
  disabled: boolean;
}) {
  const { t, locale } = useI18n();
  const integer = (n: number | null) => (n == null ? '—' : n.toLocaleString(locale));
  if (!report.rows.length)
    return (
      <p role="status" className="py-10 text-center text-sm text-muted-foreground">
        {t('common.empty')}
      </p>
    );
  const headings =
    report.view === 'sessions'
      ? [
          'ID',
          t('diag.client'),
          t('sql.database'),
          t('common.status'),
          t('diag.stateTime'),
          ...(postgres ? [t('diag.transaction')] : []),
          t('common.actions'),
        ]
      : report.view === 'slow_log'
        ? [
            t('diag.start'),
            t('tasks.duration'),
            t('diag.lockTime'),
            t('diag.examined'),
            t('diag.sent'),
          ]
        : [t('diag.fingerprint'), t('diag.calls'), t('diag.mean'), t('diag.max'), t('diag.total')];
  const alignFrom = report.view === 'sessions' ? 4 : 1;
  return (
    <div className="rounded-md border [&_[data-slot=table-container]]:max-h-[44vh] [&_[data-slot=table-container]]:overflow-auto">
      <Table className="tabular-nums">
        <TableHeader className="sticky top-0 z-10 bg-card">
          <TableRow>
            {headings.map((h, i) => (
              <TableHead key={h} className={i >= alignFrom ? 'text-right' : ''}>
                {h}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {report.view === 'sessions' &&
            report.rows.map((row) => (
              <TableRow key={row.id}>
                <TableCell className="font-mono">{row.id}</TableCell>
                <TableCell className="max-w-64 whitespace-normal [overflow-wrap:anywhere]">
                  <div className="font-medium">{row.username || '—'}</div>
                  <span className="font-mono text-xs text-muted-foreground">{row.peer || '—'}</span>
                </TableCell>
                <TableCell className="max-w-48 whitespace-normal [overflow-wrap:anywhere]">
                  {row.db || '—'}
                </TableCell>
                <TableCell className="max-w-72 whitespace-normal [overflow-wrap:anywhere]">
                  {row.state || '—'}
                  {row.wait && <div className="text-xs text-muted-foreground">{row.wait}</div>}
                  {row.blockers && (
                    <p className="text-destructive">{t('diag.blocked', { ids: row.blockers })}</p>
                  )}
                </TableCell>
                <TableCell className="text-right">{seconds(row.seconds)}</TableCell>
                {postgres && (
                  <TableCell className="text-right">{seconds(row.transaction)}</TableCell>
                )}
                <TableCell className="text-right">
                  {row.revision ? (
                    <AsyncButton
                      size="sm"
                      className="text-destructive"
                      variant="outline"
                      disabled={disabled}
                      confirm={{
                        title: t('diag.disconnect') + ' #' + row.id,
                        description:
                          [row.username, row.peer, row.db, row.state].filter(Boolean).join(' · ') +
                          '\n' +
                          t('diag.disconnectHint'),
                        destructive: true,
                        confirmText: t('diag.disconnect'),
                        typeToConfirm: String(row.id),
                      }}
                      onClick={() => disconnect(row)}
                    >
                      {t('diag.disconnect')}
                    </AsyncButton>
                  ) : (
                    <span className="text-xs text-muted-foreground">{t('diag.observe')}</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          {report.view === 'slow_log' &&
            report.rows.map((row, i) => (
              <TableRow key={i}>
                <TableCell>{formatTimestamp(row.started)}</TableCell>
                <TableCell className="text-right font-medium">{latency(row.duration_ms)}</TableCell>
                <TableCell className="text-right">{latency(row.lock_ms)}</TableCell>
                <TableCell className="text-right">{integer(row.examined)}</TableCell>
                <TableCell className="text-right">{integer(row.sent)}</TableCell>
              </TableRow>
            ))}
          {report.view === 'statements' &&
            report.rows.map((row, i) => (
              <TableRow key={row.fingerprint + i}>
                <TableCell className="min-w-52 max-w-96 whitespace-normal">
                  <div className="flex items-center gap-1 text-xs text-muted-foreground">
                    {row.db && (
                      <span className="max-w-36 truncate" title={row.db}>
                        {row.db}
                      </span>
                    )}
                    <span className="truncate font-mono" title={row.fingerprint}>
                      {row.fingerprint}
                    </span>
                    <CopyButton size="icon-xs" variant="ghost" text={row.fingerprint} />
                  </div>
                  {row.operation && (
                    <code className="block [overflow-wrap:anywhere]">{row.operation}</code>
                  )}
                </TableCell>
                <TableCell className="text-right">{integer(row.calls)}</TableCell>
                <TableCell className="text-right">{latency(row.mean_ms)}</TableCell>
                <TableCell className="text-right">{latency(row.max_ms)}</TableCell>
                <TableCell className="text-right">{latency(row.total_ms)}</TableCell>
              </TableRow>
            ))}
        </TableBody>
      </Table>
    </div>
  );
}
