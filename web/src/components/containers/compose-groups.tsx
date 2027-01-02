import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogBody,
  DialogHeader,
  DialogTitle,
  DialogPresence,
  DialogFooter,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { useConfirm } from '@/hooks/use-confirm';
import { errorMessage } from '@/lib/api';
import type { DockerRow } from '@/lib/docker/resources';
import type { GroupData, useComposeGroups } from './use-compose-groups';

type Controller = ReturnType<typeof useComposeGroups>;
export function ComposeGroups({
  controller,
  rows,
  reset,
}: {
  controller: Controller;
  rows: DockerRow[];
  reset: () => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const { review, error, refresh, save, current, select, isAdmin } = controller;
  if (!isAdmin) return null;
  if (error)
    return (
      <Button variant="outline" title={error} onClick={refresh}>
        {t('common.refresh')}
      </Button>
    );
  return (
    <>
      <NativeSelect
        aria-label={t('siteGroup.all')}
        wrapperClassName="w-40"
        value={current}
        disabled={!review}
        onChange={(e) => {
          select(e.target.value);
          reset();
        }}
      >
        <NativeSelectOption value="">{t('siteGroup.all')}</NativeSelectOption>
        <NativeSelectOption value="*">{t('siteGroup.none')}</NativeSelectOption>
        {review?.groups.names.map((n) => (
          <NativeSelectOption key={n} value={n}>
            {n}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <Button variant="outline" disabled={!review} onClick={() => setOpen(true)}>
        {t('siteGroup.manage')}
      </Button>
      <DialogPresence>
        {open && review && (
          <Editor
            initial={review.groups}
            rows={rows}
            save={save}
            close={() => {
              setOpen(false);
              refresh();
            }}
          />
        )}
      </DialogPresence>
    </>
  );
}

function Editor({
  initial,
  rows,
  save,
  close,
}: {
  initial: GroupData;
  rows: DockerRow[];
  save: Controller['save'];
  close: () => void;
}) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [groups, set] = useState(initial);
  const [newName, edit] = useState('');
  const [busy, lock] = useState(false);
  const valid = (n: string) => !!n.trim() && n.trim() !== '*' && !groups.names.includes(n.trim());
  const rename = (before: string, after: string) => {
    const assignments = { ...groups.assignments };
    for (const [key, name] of Object.entries(assignments)) {
      if (name !== before) continue;
      if (after) assignments[key] = after;
      else delete assignments[key];
    }
    set({
      names: groups.names.map((n) => (n === before ? after : n)).filter(Boolean),
      assignments,
    });
  };
  async function leave() {
    if (
      !busy &&
      ((groups === initial && !newName) ||
        (await confirm({ title: t('fs.discard'), destructive: true })))
    )
      close();
  }
  async function submit() {
    lock(true);
    try {
      await save(groups);
      toast.success(t('common.changesSaved'));
      close();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      lock(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) void leave();
      }}
    >
      <DialogContent drawer showCloseButton={!busy} aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>Compose · {t('siteGroup.manage')}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <fieldset disabled={busy} className="space-y-3 text-sm">
            <div className="flex items-center gap-2">
              <Input
                aria-label={t('siteGroup.name')}
                placeholder={t('siteGroup.name')}
                maxLength={64}
                value={newName}
                onChange={(e) => edit(e.target.value)}
              />
              <Button
                variant="outline"
                disabled={!valid(newName) || groups.names.length >= 100}
                onClick={() => {
                  set({ ...groups, names: [...groups.names, newName.trim()] });
                  edit('');
                }}
              >
                {t('common.create')}
              </Button>
            </div>
            {groups.names.map((name) => (
              <div key={name} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate" title={name}>
                  {name}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!valid(newName)}
                  onClick={() => {
                    rename(name, newName.trim());
                    edit('');
                  }}
                >
                  {t('containers.rename')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-destructive"
                  onClick={() => rename(name, '')}
                >
                  {t('common.delete')}
                </Button>
              </div>
            ))}
            <div className="divide-y border-t">
              {rows
                .map((r) => r.Name)
                .filter((n): n is string => !!n)
                .map((project) => (
                  <label key={project} className="flex items-center gap-2 py-2">
                    <span className="min-w-0 flex-1 truncate" title={project}>
                      {project}
                    </span>
                    <NativeSelect
                      wrapperClassName="w-44"
                      value={
                        Object.hasOwn(groups.assignments, project)
                          ? groups.assignments[project]
                          : ''
                      }
                      onChange={(e) => {
                        const assignments = { ...groups.assignments };
                        if (e.target.value) assignments[project] = e.target.value;
                        else delete assignments[project];
                        set({ ...groups, assignments });
                      }}
                    >
                      <NativeSelectOption value="">{t('siteGroup.none')}</NativeSelectOption>
                      {groups.names.map((n) => (
                        <NativeSelectOption key={n} value={n}>
                          {n}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </label>
                ))}
            </div>
          </fieldset>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => void leave()}>
            {t('common.cancel')}
          </Button>
          <Button disabled={busy || initial === groups || !!newName} onClick={() => void submit()}>
            {t('common.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
