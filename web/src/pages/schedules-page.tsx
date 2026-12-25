import { useCallback, useEffect, useId, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { StatusBadge } from '@/components/status-badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';

interface ScheduleItem {
  id?: number;
  name: string;
  expression: string;
  action: string;
  enabled: boolean;
  retain: number;
  next?: number;
  last_run?: number;
  last_status?: string;
  last_output?: string;
}

/** Job actions the editor offers; each has a `jobs.<action>` label. */
const JOB_ACTIONS = ['backup', 'verify'] as const;
type JobAction = (typeof JOB_ACTIONS)[number];

function isJobAction(action: string): action is JobAction {
  return (JOB_ACTIONS as readonly string[]).includes(action);
}

const newJob = (): ScheduleItem => ({
  name: '',
  expression: '0 3 * * *',
  action: 'backup',
  retain: 0,
  enabled: true,
});

export function SchedulesPage() {
  const { t } = useI18n();
  const fieldId = useId();
  const [items, setItems] = useState<ScheduleItem[]>([]);
  const [draft, edit] = useState<ScheduleItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(
    () =>
      api
        .get<ScheduleItem[]>('/schedules', true)
        .then((list) => {
          setItems(list);
          setError('');
        })
        .catch((e: unknown) => setError(errorMessage(e))),
    [],
  );

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      if (!document.hidden) void load();
    }, 10000);
    return () => clearInterval(timer);
  }, [load]);

  /** One job action at a time. Run and delete are confirmed by their buttons first. */
  async function perform(row: ScheduleItem, op: 'save' | 'remove' | 'run') {
    if (busy) return;
    setBusy(true);
    try {
      if (op === 'remove') await api.delete('/schedules/' + row.id);
      else if (op === 'run') {
        const task = await api.post<{ id: number }>('/schedules/' + row.id + '/run', {});
        toast.success(t('jobs.queued') + ' #' + task.id);
      } else {
        const { id, name, expression, action, enabled, retain } = row;
        await api.post('/schedules', { id, name, expression, action, enabled, retain });
        edit(null);
      }
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function saveDraft(item: ScheduleItem) {
    setSavingDraft(true);
    try {
      await perform(item, 'save');
    } finally {
      setSavingDraft(false);
    }
  }

  const nameId = `${fieldId}-name`;
  const expressionId = `${fieldId}-expression`;
  const retainId = `${fieldId}-retain`;
  const enabledId = `${fieldId}-enabled`;

  return (
    <Card>
      <CardHeader className="flex-wrap gap-3">
        <div>
          <CardTitle>{t('nav.schedules')}</CardTitle>
          <p className="mt-2 text-xs text-muted-foreground">{t('jobs.hint')}</p>
        </div>
        <Button onClick={() => edit(newJob())}>
          <Plus />
          {t('common.create')}
        </Button>
      </CardHeader>
      <CardContent className="p-0">
        {error && (
          <p role="alert" className="px-5 text-destructive">
            {error}
          </p>
        )}
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('common.name')}</TableHead>
              <TableHead>{t('jobs.cron')}</TableHead>
              <TableHead>{t('jobs.next')}</TableHead>
              <TableHead>{t('jobs.last')}</TableHead>
              <TableHead className="text-right">{t('common.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!items.length && (
              <TableRow>
                <TableCell colSpan={5} className="py-10 text-center">
                  {t('common.empty')}
                </TableCell>
              </TableRow>
            )}
            {items.map((row) => (
              <TableRow key={row.id}>
                <TableCell>
                  <strong>{row.name}</strong>
                  <div className="text-xs text-muted-foreground">
                    {isJobAction(row.action) ? t(`jobs.${row.action}`) : row.action}
                  </div>
                </TableCell>
                <TableCell>
                  <code>{row.expression}</code>
                </TableCell>
                <TableCell>{row.next ? formatTimestamp(row.next) : t('common.disabled')}</TableCell>
                <TableCell>
                  {row.last_run && <div className="text-xs">{formatTimestamp(row.last_run)}</div>}
                  {row.last_status ? (
                    <details>
                      <summary className="cursor-pointer">
                        <StatusBadge status={row.last_status} />
                      </summary>
                      <div className="max-w-xs break-all whitespace-normal">{row.last_output}</div>
                    </details>
                  ) : (
                    '—'
                  )}
                </TableCell>
                <TableCell>
                  <div className="flex justify-end gap-1">
                    <AsyncButton
                      variant="ghost"
                      size="sm"
                      disabled={busy || row.last_status === 'running'}
                      confirm={{
                        title: t('jobs.runTitle', { name: row.name }),
                        confirmText: t('jobs.run'),
                      }}
                      onClick={() => perform(row, 'run')}
                    >
                      {t('jobs.run')}
                    </AsyncButton>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        edit({ ...row, action: isJobAction(row.action) ? row.action : 'backup' })
                      }
                    >
                      {t('common.edit')}
                    </Button>
                    <AsyncButton
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() => perform({ ...row, enabled: !row.enabled }, 'save')}
                    >
                      {t(row.enabled ? 'jobs.pause' : 'jobs.resume')}
                    </AsyncButton>
                    <AsyncButton
                      variant="ghost"
                      size="icon-sm"
                      disabled={busy}
                      aria-label={t('common.delete')}
                      title={t('common.delete')}
                      confirm={{
                        title: t('jobs.removeTitle', { name: row.name }),
                        description: t('jobs.removeDesc'),
                        confirmText: t('common.delete'),
                        destructive: true,
                      }}
                      onClick={() => perform(row, 'remove')}
                    >
                      <Trash2 className="text-destructive" />
                    </AsyncButton>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
      <Dialog open={!!draft} onOpenChange={(open) => !open && edit(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('nav.schedules')}</DialogTitle>
          </DialogHeader>
          {draft && (
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                void saveDraft(draft);
              }}
            >
              <div className="space-y-1.5">
                <Label htmlFor={nameId}>{t('common.name')}</Label>
                <Input
                  id={nameId}
                  required
                  value={draft.name}
                  onChange={(e) => edit({ ...draft, name: e.target.value })}
                />
              </div>
              <Tabs value={draft.action} onValueChange={(action) => edit({ ...draft, action })}>
                <TabsList>
                  {JOB_ACTIONS.map((action) => (
                    <TabsTrigger key={action} value={action}>
                      {t(`jobs.${action}`)}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
              <div className="space-y-1.5">
                <Label htmlFor={expressionId}>{t('jobs.cron')}</Label>
                <Input
                  id={expressionId}
                  value={draft.expression}
                  required
                  onChange={(e) => edit({ ...draft, expression: e.target.value })}
                />
              </div>
              {draft.action === 'backup' && (
                <div className="space-y-1.5">
                  <Label htmlFor={retainId}>{t('jobs.retain')}</Label>
                  <Input
                    id={retainId}
                    type="number"
                    min={0}
                    max={365}
                    value={draft.retain}
                    onChange={(e) => edit({ ...draft, retain: Number(e.target.value) })}
                  />
                </div>
              )}
              <div className="flex items-center gap-2">
                <input
                  id={enabledId}
                  type="checkbox"
                  checked={draft.enabled}
                  onChange={(e) => edit({ ...draft, enabled: e.target.checked })}
                />
                <Label htmlFor={enabledId}>{t('common.enabled')}</Label>
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => edit(null)}>
                  {t('common.cancel')}
                </Button>
                <Button type="submit" disabled={busy} aria-busy={savingDraft || undefined}>
                  {savingDraft && <Spinner />}
                  {t('common.save')}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
