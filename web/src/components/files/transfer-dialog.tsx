import { useState } from 'react';
import { CollapsibleSection } from '@/components/common/form-section';
import { ServerPathField } from '@/components/common/server-path-field';
import { TransferConflicts } from './transfer-conflicts';
import { useConfirm } from '@/hooks/use-confirm';
import { toast } from 'sonner';
import { checkedTask } from '@/lib/tasks/upload';
import type { SubmittedTask } from '@/lib/tasks/status';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useTransferPlan, type FileTransfer } from './use-transfer-plan';

interface Props {
  transfer: FileTransfer;
  directory: string;
  onClose: () => void;
  onQueued: (task: SubmittedTask, directory: string) => void;
}

export function TransferDialog({ transfer, directory, onClose, onQueued }: Props) {
  const { t } = useI18n();
  const { action, items, from } = transfer;
  const [pending, setPending] = useState(false);
  const confirm = useConfirm();
  const plan = useTransferPlan(transfer, directory);
  const { single, target, destination, names, replacements, ready, error, conflicts } = plan;

  async function run() {
    if (plan.blocked || pending || !destination) return;
    setPending(true);
    try {
      if (
        replacements.size &&
        !(await confirm({
          title: t('fs.queueReplaceAll', { count: replacements.size }),
          description: t('fs.transferReplaceHint', { path: destination }),
          confirmText: t('fs.replace'),
          destructive: true,
        }))
      )
        return;
      const result = await api.post<SubmittedTask>('/files/batch', {
        action,
        background: true,
        paths: ready.map((row) => row.path),
        revisions: Object.fromEntries(ready.map((row) => [row.path, row.revision])),
        target_dir: destination,
        target_names: Object.fromEntries(names),
        replacements: Object.fromEntries(replacements),
        confirm: !!replacements.size,
      });
      onQueued(checkedTask(result, t), destination);
    } catch (err) {
      toast.error(errorMessage(err));
      plan.refresh();
    } finally {
      setPending(false);
    }
  }
  const title = single
    ? t(action === 'copy' ? 'fs.copyTo' : 'fs.moveTo')
    : t(action === 'copy' ? 'fsx.batchCopy' : 'fsx.batchMove');
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DialogContent showCloseButton={!pending} className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {title}
            {!single && ' · ' + items.length}
          </DialogTitle>
          <DialogDescription className="break-all">
            {single ? single.path : t('fs.source') + ' · ' + from}
          </DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="min-w-0 space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void run();
          }}
        >
          <div className="min-w-0 space-y-3 text-sm">
            <fieldset disabled={pending} className="min-w-0 space-y-3">
              <ServerPathField
                label={t('fsx.batchTargetDir')}
                initial={directory}
                shortcuts={directory === from ? [directory] : [directory, from]}
                directory
                value={target}
                onChange={plan.changeTarget}
              />
              {single && (
                <div className="space-y-1.5">
                  <Label htmlFor="transfer-name">{t('common.name')}</Label>
                  <Input
                    id="transfer-name"
                    className="font-mono"
                    value={plan.candidate}
                    aria-invalid={plan.invalidName}
                    onChange={(event) => plan.changeName(event.target.value)}
                    onPaste={(event) => {
                      const text = event.clipboardData.getData('text/plain');
                      if (!text.startsWith('/') || text.endsWith('/') || text.includes('\n'))
                        return;
                      event.preventDefault();
                      const split = text.lastIndexOf('/');
                      plan.changeTarget(text.slice(0, split) || '/');
                      plan.changeName(text.slice(split + 1));
                    }}
                  />
                </div>
              )}
              <div aria-live="polite">
                {plan.busy && (
                  <p role="status" className="flex items-center gap-2 text-muted-foreground">
                    <Spinner className="size-4" />
                    {t('common.loading')}
                  </p>
                )}
                {error && (
                  <p className="flex items-center gap-2 break-all text-destructive" role="alert">
                    {error}
                    {plan.canRefresh && (
                      <Button variant="outline" type="button" size="xs" onClick={plan.refresh}>
                        {t('common.refresh')}
                      </Button>
                    )}
                  </p>
                )}
              </div>
            </fieldset>
            {!!conflicts.size && !!destination && !plan.locationError && (
              <TransferConflicts plan={plan} single={!!single} disabled={pending} />
            )}
            {!single && (
              <CollapsibleSection
                title={t('fs.transferSelected', { count: ready.length, total: items.length })}
                open={transfer.retryNames ? true : undefined}
                bodyClassName="px-3 py-1"
              >
                <ul className="max-h-[24dvh] divide-y overflow-y-auto text-sm">
                  {items.map((row) => (
                    <li key={row.path} className="flex min-w-0 items-center gap-2 py-1.5">
                      <span className="min-w-0 flex-1 truncate" title={row.path}>
                        {row.name}
                      </span>
                      {(conflicts.has(row.path) || names.has(row.path)) && (
                        <span
                          className="min-w-0 max-w-[55%] truncate text-muted-foreground"
                          title={names.get(row.path)}
                        >
                          {names.get(row.path) ??
                            (replacements.has(row.path) ? t('fs.replace') : t('fs.queueSkipped'))}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </CollapsibleSection>
            )}
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">{t('fs.transferHint')}</p>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={plan.blocked || pending}>
              {pending && <Spinner className="size-4" />}
              {replacements.size > 0
                ? t('fs.transferReview', { count: replacements.size })
                : single
                  ? t('common.confirm')
                  : title + ' (' + ready.length + ')'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
