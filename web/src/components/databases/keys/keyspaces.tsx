import { CaretRight } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { ttlLabel } from './data';

export interface Keyspace {
  db: number;
  keys: number;
  expires: number;
  average_ttl_ms: number | null;
}

export function Keyspaces({ items, open }: { items: Keyspace[]; open: (db: number) => void }) {
  const { t, locale } = useI18n();
  return (
    <div className="max-h-[50dvh] overflow-auto rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t('dbops.dbName')}</TableHead>
            <TableHead className="text-right">{t('kv.count')}</TableHead>
            <TableHead className="text-right">{t('kv.permanent')}</TableHead>
            <TableHead className="text-right">{t('kv.expiring')}</TableHead>
            <TableHead className="text-right">{t('kv.avgTTL')}</TableHead>
            <TableHead className="text-right">{t('common.actions')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((row) => (
            <TableRow className="tabular-nums" key={row.db}>
              <TableCell className="font-mono">DB{row.db}</TableCell>
              <TableCell className="text-right">{row.keys.toLocaleString(locale)}</TableCell>
              <TableCell className="text-right">
                {Math.max(0, row.keys - row.expires).toLocaleString(locale)}
              </TableCell>
              <TableCell className="text-right">{row.expires.toLocaleString(locale)}</TableCell>
              <TableCell className="text-right">
                {row.average_ttl_ms ? ttlLabel(row.average_ttl_ms, t) : '—'}
              </TableCell>
              <TableCell className="text-right">
                <Button size="sm" variant="link" onClick={() => open(row.db)}>
                  {t('kv.keys')}
                  <CaretRight className="size-3.5" />
                </Button>
              </TableCell>
            </TableRow>
          ))}
          {!items.length && (
            <TableRow>
              <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                {t('common.empty')}
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </div>
  );
}
