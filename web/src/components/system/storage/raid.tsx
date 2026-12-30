import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { formatPercent } from '@/lib/format';
import type { RaidArray } from './model';

export function Raid({ arrays, raw }: { arrays: RaidArray[]; raw: string }) {
  const { t } = useI18n();
  if (!arrays.length && !raw.split('\n').some((line) => /^md\S+\s*:/u.test(line))) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('sysx.raidTitle')}</CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        {arrays.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('sysx.storageDevice')}</TableHead>
                <TableHead>{t('sysx.storageType')}</TableHead>
                <TableHead>{t('common.status')}</TableHead>
                <TableHead>{t('sysx.raidMembers')}</TableHead>
                <TableHead>{t('sysx.raidSync')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {arrays.map((a) => (
                <TableRow key={a.name}>
                  <TableCell className="font-mono text-xs">/dev/{a.name}</TableCell>
                  <TableCell className="uppercase">{a.level || '—'}</TableCell>
                  <TableCell>
                    <Badge
                      variant={
                        a.degraded ? 'destructive' : a.state === 'inactive' ? 'warning' : 'outline'
                      }
                    >
                      {a.degraded ? t('sysx.raidDegraded', { count: a.degraded }) : a.state}
                    </Badge>
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {a.members.join(', ') || '—'}
                    {a.disks != null && ' · ' + a.disks}
                  </TableCell>
                  <TableCell className="tabular-nums">
                    {a.action || '—'}
                    {a.progress != null && ' · ' + formatPercent(a.progress, 1)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {raw.trim() && (
          <details className="p-3 text-xs">
            <summary className="cursor-pointer font-mono text-muted-foreground">
              /proc/mdstat
            </summary>
            <pre className="mt-2 max-h-56 overflow-auto rounded-lg border bg-muted/30 p-3 font-mono">
              {raw}
            </pre>
          </details>
        )}
      </CardContent>
    </Card>
  );
}
