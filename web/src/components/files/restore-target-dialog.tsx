import { useMemo, useState } from 'react';
import { ServerPathField } from '@/components/common/server-path-field';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useI18n } from '@/hooks/use-i18n';
import { reserveCopyName, validFileName } from './file-name';
import { useDestination } from './use-destination';
import { Spinner } from '@/components/ui/spinner';
import { isSnapshot } from './use-recovery-actions';
import type { FileVersion } from './types';

type Props = {
  row: FileVersion;
  busy: boolean;
  close: () => void;
  restore: (path: string, revision?: string) => Promise<boolean>;
};

export function RestoreTargetDialog({ row, busy, close, restore }: Props) {
  const { t } = useI18n();
  const separator = row.path.startsWith('/') ? '/' : '\\';
  const index = row.path.lastIndexOf(separator);
  const originalName = row.path.slice(index + 1);
  const [directory, setDirectory] = useState(
    row.path.slice(0, index === 2 && separator === '\\' ? 3 : index) || separator,
  );
  const [name, setName] = useState(() =>
    isSnapshot(row) ? reserveCopyName(originalName, new Set()) : originalName,
  );
  const target = directory.replace(/[\\/]+$/, '') + separator + name;
  const invalidName = !validFileName(name);
  const targets = useMemo(
    () => (invalidName ? [] : [{ name, is_dir: row.is_dir }]),
    [name, row.is_dir, invalidName],
  );
  const lookup = useDestination(directory.trim() ? directory : '', targets, 'copies');
  const suggestion = lookup.copies?.get(name);
  const occupied = !!lookup.list?.entries.length;
  const existing = lookup.list?.entries.find((entry) => entry.name === name);
  const revision = existing && !existing.is_dir && !row.is_dir ? existing.revision : undefined;
  const blocked = busy || !lookup.list || occupied;
  const issue = invalidName
    ? t('fs.fetchNameError')
    : !directory.trim()
      ? t('fs.missingParent')
      : lookup.error ||
        (revision ? t('fs.replaceTitle', { name }) : occupied ? t('fs.noOverwrite') : '');
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{t('fs.recoverTo')}</DialogTitle>
          <DialogDescription className="break-all">{row.path}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4 text-sm"
          onSubmit={(event) => {
            event.preventDefault();
            if (!blocked)
              void restore(target).then((done) => {
                if (done) close();
              });
          }}
        >
          <fieldset disabled={busy} className="min-w-0 space-y-3">
            <ServerPathField
              label={t('fsx.batchTargetDir')}
              value={directory}
              onChange={setDirectory}
              directory
            />
            <div className="space-y-1.5">
              <Label htmlFor="recovery-target-name">{t('common.name')}</Label>
              <Input
                id="recovery-target-name"
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="font-mono"
              />
            </div>
            <p className="break-all text-xs text-muted-foreground">
              {t('fs.targetPath')} · {target}
            </p>
            <div aria-live="polite">
              {lookup.busy && <Spinner className="size-4" />}
              {issue && (
                <p role="alert" className="text-sm break-all text-destructive">
                  {issue}
                </p>
              )}
              {suggestion && (
                <button
                  type="button"
                  className="mt-1 cursor-pointer text-left text-sm break-all text-primary hover:underline"
                  onClick={() => setName(suggestion)}
                >
                  {t('fs.queueAlternative', { name: suggestion })}
                </button>
              )}
            </div>
          </fieldset>
          <DialogFooter>
            {revision && (
              <Button
                type="button"
                disabled={busy}
                variant="destructive"
                onClick={() =>
                  void restore(target, revision).then((done) => {
                    if (done) close();
                  })
                }
              >
                {t('fs.replace')}
              </Button>
            )}
            <Button type="button" variant="outline" disabled={busy} onClick={close}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={blocked}>
              {t(isSnapshot(row) ? 'fs.copy' : 'fs.recover')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
