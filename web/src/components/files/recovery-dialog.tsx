import { useState } from 'react';
import { ArrowUUpLeft, File, Folder, FolderOpen, Trash } from '@phosphor-icons/react';
import { RefreshButton } from '@/components/common/refresh-button';
import { SearchField } from '@/components/common/search-field';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import {
  DialogPresence,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import { formatBytes, formatTimestamp } from '@/lib/format';
import { cn } from '@/lib/utils';
import { RecoveryPager } from './recovery-pager';
import { RestoreTargetDialog } from './restore-target-dialog';
import { isSnapshot, useRecoveryActions } from './use-recovery-actions';
import { useInspection } from './use-inspection';
import { useRecoveryPage } from './use-recovery-page';
import type { FileVersion, RecoveryKind } from './types';

const labels = {
  deleted: 'fs.trash',
  replaced: 'fs.replaced',
  history: 'fs.history',
} as const;
const kinds = Object.keys(labels) as RecoveryKind[];

function DirectoryUsage({ id }: { id: string }) {
  const { t } = useI18n();
  const { start, stop, progress, error, size, changed } = useInspection({ recoveryId: id });
  const count = progress ?? size;
  const partial = progress || count?.truncated ? '≥ ' : '';
  return (
    <div className="flex min-w-0 flex-col items-end gap-1 text-xs">
      <button
        type="button"
        disabled={changed}
        onClick={progress ? stop : start}
        className="flex cursor-pointer items-center gap-1 font-medium text-primary tabular-nums hover:underline"
        title={
          progress ? t('common.cancel') : size?.truncated ? t('fs.partial') : t('fs.sizeScope')
        }
      >
        {progress && <Spinner className="size-3" />}
        {count ? partial + formatBytes(count.bytes) : t('fsx.dirSize')}
        {progress && <span>{t('common.cancel')}</span>}
      </button>
      {count?.allocated != null && (
        <span className="text-muted-foreground tabular-nums">
          {t('fs.allocated')} {partial}
          {formatBytes(count.allocated)}
        </span>
      )}
      {!!count?.skipped && <span>{t('fs.sizeSkipped', { count: count.skipped })}</span>}
      {error && (
        <span role="alert" className="max-w-48 break-all text-destructive">
          {error}
        </span>
      )}
    </div>
  );
}

export function RecoveryDialog({
  onClose,
  onRestore,
}: {
  onClose: () => void;
  onRestore: () => void;
}) {
  const { t } = useI18n();
  const [filter, setFilter] = useState('');
  const [kind, setKind] = useState<RecoveryKind | ''>('');
  const [targets, setTargets] = useState<FileVersion[]>([]);
  const target = targets[0];
  const params = new URLSearchParams({ filter });
  if (kind) params.set('kind', kind);
  const view = useRecoveryPage('/files/recovery?' + params, filter ? 200 : 0);
  const { progress, run, selected, select, reset } = useRecoveryActions(
    view.refresh,
    onRestore,
    (row) => setTargets([row]),
    setTargets,
  );
  const rows = view.page?.entries ?? [];
  const checked = rows.filter((row) => selected.has(row.id)).length;
  const busy = !!progress;
  const counts = view.page?.counts;
  const all = counts ? kinds.reduce((sum, key) => sum + (counts[key] ?? 0), 0) : undefined;
  const chosen = [...selected.values()];
  const clear = kind === 'deleted' && !filter.trim() && !!rows.length;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy && !target) onClose();
      }}
    >
      <DialogContent
        drawer
        className="max-w-4xl"
        showCloseButton={!busy}
        scrollable={false}
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle>{t('fs.bin')}</DialogTitle>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden px-5 py-4 sm:px-6">
          <div className="flex flex-wrap items-center gap-2" inert={busy}>
            <NativeSelect
              aria-label={t('fs.bin')}
              wrapperClassName="w-fit max-w-full"
              value={kind}
              onChange={(e) => {
                reset();
                setKind(e.target.value as RecoveryKind | '');
              }}
            >
              <NativeSelectOption value="">
                {t('fs.allVersions')}
                {all === undefined ? '' : ' (' + all + ')'}
              </NativeSelectOption>
              {kinds.map((key) => (
                <NativeSelectOption value={key} key={key}>
                  {t(labels[key])}
                  {counts ? ' (' + (counts[key] ?? 0) + ')' : ''}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <SearchField
              label={t('fs.findRecovery')}
              className="min-w-32 flex-1 sm:w-auto"
              value={filter}
              onChange={(value) => {
                reset();
                setFilter(value);
              }}
            />
            <RefreshButton
              compact
              loading={view.loading}
              onClick={() => {
                reset();
                view.refresh();
              }}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm" inert={busy || view.loading}>
            <label className="flex cursor-pointer items-center gap-2 px-1">
              <NativeInput
                type="checkbox"
                className="accent-primary"
                disabled={!rows.length}
                checked={!!rows.length && checked === rows.length}
                ref={(input) => {
                  if (input) input.indeterminate = checked > 0 && checked < rows.length;
                }}
                onChange={(event) => select(rows, event.target.checked)}
              />
              {t('fs.selectPage')}
            </label>
            {selected.size ? (
              <>
                <span className="mr-auto text-muted-foreground">
                  {t('fsx.batchSelected', { count: selected.size })}
                </span>
                <Button size="sm" variant="outline" onClick={() => void run('restore', chosen)}>
                  <ArrowUUpLeft />
                  {t('fs.recover')}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="text-destructive"
                  onClick={() => void run('purge', chosen)}
                >
                  <Trash />
                  {t('fs.purge')}
                </Button>
                <Button size="sm" variant="ghost" onClick={reset}>
                  {t('common.cancel')}
                </Button>
              </>
            ) : (
              clear && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="ml-auto text-destructive"
                  onClick={() => void run('clear', [])}
                >
                  {t('fs.clearDeleted')}
                </Button>
              )
            )}
          </div>
          <div
            className="min-h-0 flex-auto overflow-y-auto overscroll-contain rounded-md border"
            inert={busy}
            aria-busy={view.loading || busy}
          >
            {view.loading ? (
              <div className="grid h-48 place-items-center">
                <Spinner className="size-5" />
              </div>
            ) : view.error ? (
              <p role="alert" className="p-6 text-center text-sm text-destructive">
                {view.error}
              </p>
            ) : !rows.length ? (
              <div className="grid h-48 place-items-center text-sm text-muted-foreground">
                {t('common.empty')}
              </div>
            ) : (
              <ul className="divide-y">
                {rows.map((row) => {
                  const picked = selected.has(row.id);
                  const Icon = row.is_dir ? Folder : File;
                  const name = row.path.split(/[\\/]/).at(-1);
                  return (
                    <li
                      key={row.id}
                      className={cn(
                        'flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 hover:bg-accent/40',
                        picked && 'bg-accent/60',
                      )}
                    >
                      <label className="flex min-w-0 flex-1 basis-56 cursor-pointer items-center gap-3">
                        <NativeInput
                          aria-label={row.path}
                          type="checkbox"
                          checked={picked}
                          className="accent-primary"
                          onChange={(event) => select([row], event.target.checked)}
                        />
                        <Icon className="size-5 shrink-0 text-muted-foreground" />
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium" title={name}>
                            {name}
                          </span>
                          <span
                            className="block truncate font-mono text-xs text-muted-foreground"
                            title={row.path}
                          >
                            {row.path}
                          </span>
                          <span className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground tabular-nums">
                            <span className="font-medium text-foreground">
                              {t(labels[row.kind])}
                            </span>
                            <span>{formatTimestamp(row.time)}</span>
                            <span title={row.id} className="font-mono">
                              #{row.id.slice(0, 8)}
                            </span>
                            <span>
                              {row.size === null ? t('fs.folder') : formatBytes(row.size)}
                            </span>
                          </span>
                        </span>
                      </label>
                      {row.is_dir && <DirectoryUsage id={row.id} />}
                      <div className="ml-auto flex items-center gap-1">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => void run('restore', [row])}
                        >
                          {t(isSnapshot(row) ? 'fs.copy' : 'fs.recover')}
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => setTargets([row])}>
                          <FolderOpen />
                          {t('fs.recoverTo')}
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="text-destructive"
                          title={t('fs.purge')}
                          aria-label={t('fs.purge') + ' · ' + name}
                          onClick={() => void run('purge', [row])}
                        >
                          <Trash />
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
        <DialogFooter className="flex-wrap justify-between">
          {progress ? (
            <div role="status" className="flex items-center gap-2 text-sm tabular-nums">
              <Spinner className="size-4" />
              {progress.total > 200 ? progress.done + ' / ' + progress.total : t('common.loading')}
            </div>
          ) : (
            <RecoveryPager view={view} />
          )}
          <Button variant="outline" disabled={busy} onClick={onClose}>
            {t('common.close')}
          </Button>
        </DialogFooter>
        <DialogPresence>
          {target && (
            <RestoreTargetDialog
              key={target.id}
              row={target}
              busy={busy}
              close={() => setTargets((rows) => rows.slice(1))}
              restore={(path, revision) => run('restore', [target], path, revision)}
            />
          )}
        </DialogPresence>
      </DialogContent>
    </Dialog>
  );
}
