import { HardDrives } from '@phosphor-icons/react';

import { Alert, AlertDescription } from '@/components/ui/alert';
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

interface Row {
  [key: string]: string | number | null | undefined;
}

export interface LvmInventory {
  available: boolean;
  error?: string | null;
  pvs: Row[];
  vgs: Row[];
  lvs: Row[];
}

function value(row: Row, key: string) {
  const item = row[key];
  return item == null || item === '' ? '—' : String(item);
}

function Report({
  title,
  rows,
  columns,
}: {
  title: string;
  rows: Row[];
  columns: [string, string][];
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-2">
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      {!rows.length ? (
        <p className="text-xs text-muted-foreground">{t('common.empty')}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              {columns.map(([key, label]) => (
                <TableHead key={key}>{label}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row, index) => (
              <TableRow key={index}>
                {columns.map(([key]) => (
                  <TableCell key={key} className="font-mono text-xs">
                    {value(row, key)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}

export function Lvm({ data }: { data: LvmInventory }) {
  const { t } = useI18n();
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-sm">
          <HardDrives className="size-4 text-primary" />
          {t('sysx.lvmTitle')}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        {!data.available && (
          <Alert>
            <AlertDescription>{t('sysx.lvmUnavailable')}</AlertDescription>
          </Alert>
        )}
        {data.error && <p className="text-xs text-muted-foreground">{data.error}</p>}
        {data.available && (
          <>
            <Report
              title={t('sysx.lvmPhysical')}
              rows={data.pvs}
              columns={[
                ['pv_name', t('sysx.lvmDevice')],
                ['vg_name', t('sysx.lvmVolumeGroup')],
                ['pv_size', t('sysx.storageSize')],
                ['pv_free', t('sysx.lvmFree')],
              ]}
            />
            <Report
              title={t('sysx.lvmGroups')}
              rows={data.vgs}
              columns={[
                ['vg_name', t('sysx.lvmVolumeGroup')],
                ['vg_size', t('sysx.storageSize')],
                ['vg_free', t('sysx.lvmFree')],
                ['lv_count', t('sysx.lvmLogicalCount')],
              ]}
            />
            <Report
              title={t('sysx.lvmLogical')}
              rows={data.lvs}
              columns={[
                ['lv_path', t('sysx.lvmDevice')],
                ['vg_name', t('sysx.lvmVolumeGroup')],
                ['lv_size', t('sysx.storageSize')],
                ['lv_attr', t('common.status')],
              ]}
            />
          </>
        )}
      </CardContent>
    </Card>
  );
}
