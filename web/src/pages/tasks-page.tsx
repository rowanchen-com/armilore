import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { api } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';

interface TaskRow {
  id: number;
  package: string;
  action: string;
  target: string;
  status: string;
  output: string;
  created_at: number;
}

export function TasksPage() {
  const { t } = useI18n();
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [detail, setDetail] = useState<TaskRow | null>(null);

  useEffect(() => {
    const load = () =>
      api
        .get<TaskRow[]>('/tasks', true)
        .then((r) => {
          setTasks(r || []);
          setDetail((current) =>
            current ? r?.find((row) => row.id === current.id) || current : null,
          );
        })
        .catch((e: unknown) => toast.error(String(e)));
    void load();
    const timer = window.setInterval(() => {
      if (!document.hidden) void load();
    }, 5000);
    return () => clearInterval(timer);
  }, []);

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>{t('nav.tasks')}</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('tasks.id')}</TableHead>
                <TableHead>{t('tasks.packageTarget')}</TableHead>
                <TableHead>{t('tasks.action')}</TableHead>
                <TableHead>{t('common.status')}</TableHead>
                <TableHead>{t('common.created')}</TableHead>
                <TableHead className="text-right">{t('common.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tasks.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                    {t('common.empty')}
                  </TableCell>
                </TableRow>
              ) : (
                tasks.map((tk) => (
                  <TableRow key={tk.id}>
                    <TableCell className="font-mono tabular-nums">#{tk.id}</TableCell>
                    <TableCell className="font-medium">{tk.package || tk.target || '—'}</TableCell>
                    <TableCell className="font-mono tabular-nums">{tk.action}</TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          tk.status === 'success'
                            ? 'success'
                            : tk.status === 'failed'
                              ? 'destructive'
                              : 'default'
                        }
                      >
                        {tk.status}
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono tabular-nums">
                      {formatTimestamp(tk.created_at)}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button variant="outline" size="sm" onClick={() => setDetail(tk)}>
                        {t('tasks.log')}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={!!detail} onOpenChange={(o) => !o && setDetail(null)}>
        <DialogContent className="max-w-[680px]">
          <DialogHeader>
            <DialogTitle>
              {t('tasks.detailTitle', {
                id: detail?.id ?? '',
                name: detail?.package || detail?.action || '',
              })}
            </DialogTitle>
          </DialogHeader>
          <pre className="max-h-[380px] overflow-auto rounded-md border bg-muted p-4 font-mono text-xs whitespace-pre-wrap tabular-nums">
            {detail?.output || t('tasks.noOutput')}
          </pre>
        </DialogContent>
      </Dialog>
    </>
  );
}
