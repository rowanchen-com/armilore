import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { AsyncButton } from '@/components/common/async-button';
import { showBatchFailures } from '@/components/common/batch-failures';
import { CollapsibleSection } from '@/components/common/form-section';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useRequestReview } from '@/hooks/use-request-review';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/hooks/use-i18n';
import { api } from '@/lib/api';
import type { FileEntry } from './types';

function validMode(mode: string) {
  return !mode || /^0?[0-7]{3}$/.test(mode);
}

function common<T>(values: T[]) {
  return values.every((value) => value === values[0]) ? values[0] : undefined;
}

function ModeField({
  folder,
  initial,
  mode,
  change,
}: {
  folder: boolean;
  initial?: string;
  mode: string;
  change: (mode: string) => void;
}) {
  const { t } = useI18n();
  const id = folder ? 'folder-mode' : 'file-mode';
  const number = mode || initial || '';
  const editable = !!number && validMode(number);
  const bits = Number.parseInt(number, 8);
  return (
    <fieldset className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Label className="min-w-20" htmlFor={id}>
          {t(folder ? 'fs.folderMode' : 'fs.fileMode')}
        </Label>
        <Input
          id={id}
          inputMode="numeric"
          aria-label={t('fs.octalMode')}
          className="h-8 w-28 font-mono text-sm"
          autoComplete="off"
          placeholder={initial ?? t('fs.unchanged')}
          maxLength={4}
          value={mode}
          onChange={(e) => change(e.target.value)}
          aria-invalid={!validMode(mode)}
        />
        <div className="flex gap-1">
          {(folder ? ['0755', '0750', '0700'] : ['0644', '0640', '0600']).map((preset) => (
            <Button
              key={preset}
              type="button"
              variant={mode === preset ? 'default' : 'outline'}
              size="xs"
              className="font-mono"
              onClick={() => change(mode === preset ? '' : preset)}
            >
              {preset}
            </Button>
          ))}
        </div>
      </div>
      {editable && (
        <div className="grid grid-cols-3 divide-x rounded-md border bg-muted/20 text-xs">
          {(
            [
              ['fs.chmodOwner', 6],
              ['fs.chmodGroup', 3],
              ['fs.chmodPublic', 0],
            ] as const
          ).map(([label, shift]) => (
            <div key={shift} className="min-w-0 space-y-1.5 p-2.5">
              <div className="font-medium">{t(label)}</div>
              {(
                [
                  ['fs.permRead', 4],
                  ['fs.permWrite', 2],
                  ['fs.permExec', 1],
                ] as const
              ).map(([perm, value]) => {
                const bit = value << shift;
                return (
                  <label key={value} className="flex cursor-pointer items-center gap-1.5">
                    <NativeInput
                      type="checkbox"
                      className="accent-primary"
                      checked={(bits & bit) !== 0}
                      onChange={() => change((bits ^ bit).toString(8).padStart(4, '0'))}
                    />
                    {t(perm)}
                  </label>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </fieldset>
  );
}

type BatchResult = {
  processed: number;
  failed: number;
  failures: { path: string; error: string }[];
};

export function PermissionDialog({
  items,
  onClose,
  onDone,
}: {
  items: FileEntry[];
  onClose: () => void;
  onDone: (failed: string[]) => Promise<void>;
}) {
  const { t } = useI18n();
  const saveButton = useRef<HTMLButtonElement>(null);
  const [mode, setMode] = useState('');
  const [fileMode, setFileMode] = useState('');
  const { review: accounts } = useRequestReview<{
    users: { name: string; uid: number }[];
    groups: { name: string; gid: number }[];
  }>('/toolbox/accounts', true);
  const [owner, setOwner] = useState('');
  const [group, setGroup] = useState('');
  const [recursive, setRecursive] = useState(false);
  const [saving, setSaving] = useState(false);
  const special = items.some((item) => !!(Number.parseInt(item.mode || '0', 8) & 0o7000));
  const directories = items.filter((e) => e.is_dir);
  const files = items.filter((e) => !e.is_dir);
  const valid = validMode(mode) && (!(recursive || files.length) || validMode(fileMode));
  // Omit unaffected selections. A directory-only choice must never grant
  // execute bits to files, including in a mixed selection.
  const changes = items.flatMap((entry) => {
    const recurse = recursive && entry.is_dir;
    const direct = entry.is_dir ? mode : fileMode;
    if (!direct && !group.trim() && !owner.trim() && !(recurse && fileMode)) return [];
    return [
      {
        path: entry.path,
        is_dir: entry.is_dir,
        mode: direct,
        owner: owner.trim(),
        group: group.trim(),
        recursive: recurse,
        file_mode: recurse ? fileMode : undefined,
      },
    ];
  });
  async function apply() {
    setSaving(true);
    try {
      const result = await api.post<BatchResult>('/files/ownership', changes);
      if (result.failed) {
        showBatchFailures(t, result.processed, result.failed, result.failures);
        if (!result.processed) {
          await onDone(result.failures.map((failure) => failure.path));
          return;
        }
      } else toast.success(t('common.changesSaved'));
      onClose();
      await onDone(result.failures.map((failure) => failure.path));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent className="max-w-xl" showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>{t('fsx.recursivePerms')}</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            saveButton.current?.click();
          }}
        >
          <fieldset disabled={saving} className="min-w-0 space-y-4">
            {items.length === 1 ? (
              <p className="break-all rounded-md border bg-muted/40 px-3 py-2 font-mono text-xs">
                {items[0].path}
              </p>
            ) : (
              <CollapsibleSection
                title={t('fsx.batchSelected', { count: items.length })}
                bodyClassName="p-3"
              >
                <ul className="max-h-28 space-y-1 overflow-auto break-all font-mono text-xs">
                  {items.map((entry) => (
                    <li key={entry.path}>{entry.path}</li>
                  ))}
                </ul>
              </CollapsibleSection>
            )}
            <div className="grid grid-cols-2 gap-3">
              {(
                [
                  ['fsx.ownerUser', common(items.map((e) => e.uid)), owner, setOwner],
                  ['fsx.ownerGroup', common(items.map((e) => e.gid)), group, setGroup],
                ] as const
              ).map(([label, id, value, change]) => (
                <div className="min-w-0 space-y-1.5" key={label}>
                  <Label htmlFor={label}>{t(label)}</Label>
                  <Input
                    className="font-mono"
                    id={label}
                    list={label + '-choices'}
                    autoComplete="off"
                    spellCheck={false}
                    value={value}
                    onChange={(e) => change(e.target.value)}
                    placeholder={id != null ? String(id) : t('fs.unchanged')}
                  />
                  <datalist id={label + '-choices'}>
                    {(label === 'fsx.ownerUser' ? accounts?.users : accounts?.groups)?.map(
                      (item) => (
                        <option key={item.name} value={item.name}>
                          {'uid' in item ? item.uid : item.gid}
                        </option>
                      ),
                    )}
                  </datalist>
                </div>
              ))}
            </div>
            {!!directories.length && (
              <>
                <label className="flex cursor-pointer items-center justify-between gap-2 text-sm select-none">
                  {t('fsx.recursive')}
                  <Switch checked={recursive} onCheckedChange={setRecursive} />
                </label>
                <ModeField
                  folder
                  initial={common(directories.map((e) => e.mode))}
                  mode={mode}
                  change={setMode}
                />
              </>
            )}
            {(!!files.length || recursive) && (
              <ModeField
                folder={false}
                initial={recursive ? undefined : common(files.map((e) => e.mode))}
                mode={fileMode}
                change={setFileMode}
              />
            )}
            <p className="text-sm text-muted-foreground">{t('fs.unchangedHint')}</p>
            {special && (
              <p role="alert" className="text-sm text-amber-800 dark:text-amber-300">
                {t('fs.specialMode')}
              </p>
            )}
            {!valid && (
              <p role="alert" className="text-sm text-destructive">
                {t('fs.badMode')}
              </p>
            )}
          </fieldset>
          <DialogFooter>
            <Button type="button" disabled={saving} variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <AsyncButton
              ref={saveButton}
              disabled={!valid || !changes.length}
              onClick={apply}
              confirm={
                recursive || items.length > 1 || special
                  ? {
                      title: t('fsx.recursivePerms'),
                      description: [
                        changes.length === 1
                          ? changes[0].path
                          : t('fsx.batchSelected', { count: changes.length }),
                        recursive ? t('fsx.recursive') : '',
                        special && t('fs.specialMode'),
                        mode && t('fs.folderMode') + ' ' + mode,
                        (recursive || !!files.length) &&
                          fileMode &&
                          t('fs.fileMode') + ' ' + fileMode,
                        owner.trim() && t('fsx.ownerUser') + ' ' + owner.trim(),
                        group.trim() && t('fsx.ownerGroup') + ' ' + group.trim(),
                      ]
                        .filter(Boolean)
                        .join(' · '),
                      confirmText: t('common.save'),
                      destructive: true,
                    }
                  : undefined
              }
            >
              {t('common.save')}
            </AsyncButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
