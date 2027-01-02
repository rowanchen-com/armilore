import { useState } from 'react';
import { ArrowRight, Scroll } from '@phosphor-icons/react';
import { useI18n } from '@/hooks/use-i18n';
import { useConfirm } from '@/hooks/use-confirm';
import { errorMessage } from '@/lib/api';
import type { AppPackage, InstalledAppInstance } from '@/lib/apps/types';
import {
  hasUpdate,
  setIgnored,
  submitUpdates,
  updateKey,
  updateTitle,
  type UpdateItem,
} from '@/lib/apps/updates';
import { AppDialog } from './app-dialog';
import { useUpdateTasks } from './use-update-tasks';
import { StatusBadge } from '@/components/common/status-badge';
import { TaskActions } from '@/components/tasks/task-actions';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Spinner } from '@/components/ui/spinner';

type Props = {
  ignoredOnly: boolean;
  installed: InstalledAppInstance[];
  apps: AppPackage[];
  backupDefault: boolean;
  onClose: () => void;
  onUpdated: () => Promise<void>;
  onReview: (id: number) => void;
  onLog: (id: number, title: string) => void;
};

function UpdateLabel({ item }: { item: UpdateItem }) {
  return (
    <div className="min-w-0">
      <div className="break-all font-medium">{updateTitle(item)}</div>
      <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-sm tabular-nums">
        <span className="text-muted-foreground">{item.update.current}</span>
        <ArrowRight className="size-3.5 text-muted-foreground" aria-hidden />
        <span>{item.update.version}</span>
      </div>
    </div>
  );
}

export function InstalledUpdates({
  ignoredOnly,
  installed,
  apps,
  backupDefault,
  onClose,
  onUpdated,
  onReview,
  onLog,
}: Props) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [backup, setBackup] = useState(backupDefault);
  const [pending, setPending] = useState('');
  const [checked, setChecked] = useState<string[]>([]);
  const [failed, setFailed] = useState<Record<string, string>>({});
  const tasks = useUpdateTasks();
  const { receipts } = tasks;
  const submitted = new Set(receipts.map((r) => updateKey(r.item)));
  const rows = installed
    .filter(hasUpdate)
    .filter((item) => item.update.ignored === ignoredOnly && !submitted.has(updateKey(item)));
  const active = rows.filter((item) => !item.update.ignored);
  const ignored = rows.filter((item) => item.update.ignored);
  const busy = new Set([
    ...apps.filter((item) => item.running_task_id).map((item) => item.id),
    ...installed.filter((item) => item.running_task_id).map((item) => item.package),
  ]);
  const eligible = active.filter(
    (item) => item.update.batch && item.can_operate && !busy.has(item.package),
  );
  const restorable = ignored.filter((item) => !busy.has(item.package));
  const selected = eligible.filter((item) => checked.includes(updateKey(item)));
  // The backend reserves a package for the duration of a task, even with multiple instances.
  const selectedByPackage = new Map(selected.map((item) => [item.package, updateKey(item)]));
  const firstByPackage = new Map(selectedByPackage);
  for (const item of eligible) {
    if (!firstByPackage.has(item.package)) firstByPackage.set(item.package, updateKey(item));
  }
  const allChecked = firstByPackage.size > 0 && firstByPackage.size === selected.length;
  const submitting = !!pending;

  async function toggleIgnored(items: UpdateItem[]) {
    if (submitting || !items.length) return;
    setPending(items.length === 1 ? updateKey(items[0]) : 'restore');
    try {
      const results: Record<string, string> = {};
      for (const item of items) {
        const key = updateKey(item);
        try {
          await setIgnored(item);
          results[key] = '';
        } catch (err) {
          results[key] = errorMessage(err);
        }
      }
      setChecked((prev) => prev.filter((k) => results[k] !== ''));
      setFailed((prev) => ({ ...prev, ...results }));
      await onUpdated();
    } finally {
      setPending('');
    }
  }

  async function submit() {
    if (!selected.length || submitting) return;
    const count = selected.length;
    setPending('batch');
    try {
      if (
        !(await confirm({
          title: t('apps.submitUpdates', { count }),
          description: [
            t('apps.upgradeWarn'),
            ...selected.map(
              (item) => `${updateTitle(item)} · ${item.update.current} → ${item.update.version}`,
            ),
            backup ? t('apps.upgradeBackupHint') : t('apps.skipBackup'),
          ].join('\n'),
          confirmText: t('apps.confirmUpgrade'),
          destructive: true,
        }))
      )
        return;
      const result = await submitUpdates(selected, backup);
      tasks.addReceipts(result.receipts);
      setFailed(result.failures);
      setChecked(Object.keys(result.failures));
      await onUpdated();
    } finally {
      setPending('');
    }
  }

  return (
    <AppDialog
      title={t(ignoredOnly ? 'apps.ignoredUpdates' : 'apps.updates')}
      busy={submitting}
      onClose={onClose}
    >
      <div className="min-h-0 overflow-y-auto overscroll-contain px-5 py-2">
        {active.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 py-1">
            <span className="font-medium">
              {t('apps.updateAvailable', { count: active.length })}
            </span>
            {eligible.length > 0 && (
              <Button
                variant="ghost"
                size="sm"
                disabled={submitting}
                onClick={() => setChecked(allChecked ? [] : [...firstByPackage.values()])}
              >
                {allChecked ? t('apps.clearSelection') : t('apps.selectUpdates')}
              </Button>
            )}
          </div>
        )}
        {eligible.length > firstByPackage.size && (
          <p className="mb-2 text-sm text-muted-foreground">{t('apps.oneUpdatePerPackage')}</p>
        )}
        {[...active, ...ignored].map((item) => {
          const key = updateKey(item);
          const selectedKey = selectedByPackage.get(item.package);
          const occupied = busy.has(item.package);
          const isIgnored = item.update.ignored;
          const manual = !item.update.batch;
          const disabled = occupied || !item.can_operate || submitting;
          return (
            <div
              key={key}
              className="flex flex-wrap items-center gap-3 border-b py-3 last:border-0"
            >
              <label className="flex min-w-0 flex-1 basis-52 items-center gap-3">
                {!isIgnored && (
                  <NativeInput
                    type="checkbox"
                    className="size-4 shrink-0 accent-primary"
                    checked={selectedKey === key}
                    disabled={disabled || manual || (!!selectedKey && selectedKey !== key)}
                    onChange={(e) =>
                      setChecked(
                        e.target.checked
                          ? [...selected.map(updateKey), key]
                          : checked.filter((k) => k !== key),
                      )
                    }
                  />
                )}
                <UpdateLabel item={item} />
              </label>
              <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
                {isIgnored && <Badge variant="secondary">{t('apps.ignoredUpdate')}</Badge>}
                {occupied ? (
                  <Badge variant="info">
                    <Spinner aria-hidden className="size-3.5" />
                    {t('apps.status.busy')}
                  </Badge>
                ) : (
                  <>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={submitting}
                      onClick={() => void toggleIgnored([item])}
                    >
                      {pending === key && <Spinner />}
                      {t(isIgnored ? 'apps.showUpdate' : 'apps.ignoreUpdate')}
                    </Button>
                    {!isIgnored && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={disabled}
                        onClick={() => onReview(item.install_id)}
                      >
                        {t(manual ? 'apps.manualUpdate' : 'apps.updateOptions')}
                      </Button>
                    )}
                  </>
                )}
              </div>
              {failed[key] && (
                <p role="alert" className="w-full break-words text-destructive">
                  {failed[key]}
                </p>
              )}
            </div>
          );
        })}
        {receipts.length > 0 && (
          <section className="py-2" aria-live="polite">
            <p className="font-medium">{t('apps.updateSubmitted', { count: receipts.length })}</p>
            {tasks.loadError && (
              <p role="alert" className="flex flex-wrap items-center gap-2 text-destructive">
                {tasks.loadError}
                <Button variant="ghost" size="sm" onClick={() => void tasks.refreshNow()}>
                  {t('common.refresh')}
                </Button>
              </p>
            )}
            {receipts.map(({ item, task }) => {
              const state = tasks.states.get(task);
              const missing = tasks.checked.has(task) && !state;
              const title = t('apps.upgradeModalTitle', { app: updateTitle(item) });
              return (
                <div
                  key={task}
                  className="flex flex-wrap items-center justify-between gap-2 border-b py-3 last:border-0"
                >
                  <UpdateLabel item={item} />
                  <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                    {state ? (
                      <>
                        <StatusBadge status={state.cancelling ? 'cancelling' : state.status} />
                        {state.status === 'running' && state.progress != null && (
                          <span className="font-mono tabular-nums">{state.progress}%</span>
                        )}
                        {!submitting && (
                          <TaskActions
                            task={state}
                            onChange={async () => {
                              await Promise.all([tasks.refreshNow(), onUpdated()]);
                            }}
                            onViewRetry={(id) => {
                              tasks.addReceipts([{ item, task: id }]);
                              onLog(id, title);
                            }}
                          />
                        )}
                      </>
                    ) : missing ? (
                      <span className="text-muted-foreground">{t('apps.updateHistoryGone')}</span>
                    ) : (
                      !tasks.loadError && <Spinner />
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={submitting || missing}
                      onClick={() => onLog(task, title)}
                    >
                      <Scroll className="size-4" /> #{task} · {t('apps.openLogs')}
                    </Button>
                  </div>
                </div>
              );
            })}
          </section>
        )}
        {!rows.length && !receipts.length && (
          <p className="py-6 text-center text-muted-foreground">{t('common.empty')}</p>
        )}
        {eligible.length > 0 && (
          <div className="space-y-1.5 border-t py-3">
            <label className="flex items-center gap-2 font-medium">
              <NativeInput
                className="size-4 accent-primary"
                type="checkbox"
                checked={backup}
                disabled={submitting}
                onChange={(e) => setBackup(e.target.checked)}
              />
              {t('apps.upgradeBackup')}
            </label>
            <p className="text-sm leading-relaxed text-muted-foreground">
              {t('apps.batchUpdateHint')}
            </p>
          </div>
        )}
      </div>
      <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t px-5 py-3">
        <Button variant="outline" disabled={submitting} onClick={onClose}>
          {t('common.close')}
        </Button>
        {restorable.length > 1 && (
          <Button disabled={submitting} onClick={() => void toggleIgnored(restorable)}>
            {pending === 'restore' && <Spinner />}
            {t('apps.restoreReminders', { count: restorable.length })}
          </Button>
        )}
        {eligible.length > 0 && (
          <Button disabled={submitting || !selected.length} onClick={() => void submit()}>
            {pending === 'batch' && <Spinner />}
            {t('apps.submitUpdates', { count: selected.length })}
          </Button>
        )}
      </footer>
    </AppDialog>
  );
}
