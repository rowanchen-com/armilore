import { useCallback, useEffect, useState } from 'react';
import { Archive } from 'lucide-react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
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
import { api, errorMessage } from '@/lib/api';
import { formatBytes, formatTimestamp } from '@/lib/format';

interface BackupFile {
  name: string;
  size: number;
  modified: number;
}

export function BackupsPage() {
  const { t } = useI18n();
  const [dir, setDir] = useState('');
  const [working, setWorking] = useState(false);
  const [verified, setVerified] = useState('');
  const [items, setItems] = useState<BackupFile[]>([]);

  const load = useCallback(
    () =>
      api
        .get<{ dir: string; items: BackupFile[] }>('/backups')
        .then((res) => {
          setDir(res.dir);
          setItems(res.items || []);
        })
        .catch((err: unknown) => {
          toast.error(errorMessage(err));
        }),
    [],
  );

  useEffect(() => {
    void load();
  }, [load]);

  /** Verifies one archive when `name` is given; otherwise creates a new backup. */
  async function check(name?: string) {
    setWorking(true);
    try {
      if (name) {
        const { sha256 } = await api.post<{ sha256: string }>(
          '/backups/' + encodeURIComponent(name) + '/verify',
          {},
        );
        setVerified(name + ' · SHA-256 ' + sha256);
        toast.success(t('common.success'));
      } else {
        await api.post('/backups', {});
        await load();
        toast.success(t('common.success'));
      }
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setWorking(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>{t('nav.backups')}</CardTitle>
          <div className="mt-1 font-mono text-xs text-muted-foreground tabular-nums">{dir}</div>
          {verified && <code className="mt-2 block text-xs break-all">{verified}</code>}
        </div>
        <AsyncButton disabled={working} onClick={() => check()}>
          <Archive />
          {t('jobs.backup')}
        </AsyncButton>
      </CardHeader>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('backups.fileName')}</TableHead>
              <TableHead>{t('backups.size')}</TableHead>
              <TableHead>{t('backups.time')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.length === 0 ? (
              <TableRow>
                <TableCell colSpan={3} className="py-10 text-center text-muted-foreground">
                  {t('common.empty')}
                </TableCell>
              </TableRow>
            ) : (
              items.map((item) => (
                <TableRow key={item.name}>
                  <TableCell className="font-mono font-medium tabular-nums">
                    <AsyncButton
                      size="sm"
                      variant="ghost"
                      disabled={working}
                      onClick={() => check(item.name)}
                    >
                      {t('jobs.check')}
                    </AsyncButton>{' '}
                    {item.name}
                  </TableCell>
                  <TableCell className="font-mono tabular-nums">{formatBytes(item.size)}</TableCell>
                  <TableCell className="font-mono tabular-nums">
                    {formatTimestamp(item.modified)}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
