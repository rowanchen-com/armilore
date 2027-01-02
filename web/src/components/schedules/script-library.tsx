import { useState, useEffect, useCallback } from 'react';
import { toast } from 'sonner';
import { api, errorMessage } from '@/lib/api';
import type { MessageKey } from '@/lib/i18n';
import { useI18n } from '@/hooks/use-i18n';
import { useConfirm } from '@/hooks/use-confirm';
import { Button } from '@/components/ui/button';
import { NativeInput } from '@/components/ui/native-input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogBody,
  DialogHeader,
  DialogTitle,
  DialogContent,
  DialogFooter,
  DialogPresence,
} from '@/components/ui/dialog';

type Entry = { id: number; revision: number; name: string };
const path = '/schedules/library';
const builtins: [MessageKey, string][] = [
  ['jobs.log_cleanup', 'journalctl --vacuum-time=14d'],
  ['jobs.dropCaches', 'sync && echo 3 > /proc/sys/vm/drop_caches'],
  ['jobs.tmpfiles', 'systemd-tmpfiles --clean'],
  [
    'jobs.syncTime',
    'if command -v chronyc >/dev/null; then\n  chronyc -a makestep\nelse\n  timedatectl set-ntp true\nfi',
  ],
  ['dk.pruneImages', 'docker image prune -f'],
  ['dk.pruneContainers', 'docker container prune -f'],
  ['containers.pruneCache', 'docker builder prune -f'],
  ['dk.pruneNetworks', 'docker network prune -f'],
];
function useLibrary() {
  const [items, setItems] = useState<Entry[]>([]);
  const refresh = useCallback(async () => {
    try {
      setItems(await api.get<Entry[]>(path, true));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }, []);
  useEffect(() => {
    void api
      .get<Entry[]>(path, true)
      .then(setItems)
      .catch((e) => toast.error(errorMessage(e)));
  }, []);
  return { items, refresh };
}
function read(entry: Entry) {
  return api.post<string>(path, { action: 'read', id: entry.id, revision: entry.revision });
}
export function ScriptPicker({
  insert,
  filled,
}: {
  insert: (body: string) => void;
  filled: boolean;
}) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const { items } = useLibrary();
  const [loading, setLoading] = useState(false);
  async function pick(value: string) {
    if (!value) return;
    setLoading(true);
    try {
      const entry = items.find((item) => String(item.id) === value);
      const body = entry ? await read(entry) : builtins.find(([key]) => key === value)?.[1];
      if (body && (!filled || (await confirm({ title: t('jobs.template'), description: body }))))
        insert(body);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }
  return (
    <NativeSelect
      aria-label={t('jobs.template')}
      disabled={loading}
      value=""
      onChange={(e) => void pick(e.target.value)}
    >
      <NativeSelectOption value="">{t('jobs.template')}</NativeSelectOption>
      {builtins.map(([key]) => (
        <NativeSelectOption key={key} value={key}>
          {t(key)}
        </NativeSelectOption>
      ))}
      {items.map((item) => (
        <NativeSelectOption key={item.id} value={String(item.id)}>
          {item.name}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}

export function ScriptLibrary({ onRun }: { onRun: (task: { id: number; title: string }) => void }) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const { items, refresh } = useLibrary();
  const [draft, setDraft] = useState<{
    name: string;
    body: string;
    id?: number;
    revision?: number;
  }>();
  const [busy, setBusy] = useState(false);
  async function handle(action: 'save' | 'delete' | 'run' | 'edit', entry?: Entry) {
    setBusy(true);
    try {
      if (action === 'edit' && entry) {
        setDraft({ ...entry, body: await read(entry) });
        return;
      }
      if (action === 'save') {
        await api.post(path, { ...draft, action });
        setDraft(undefined);
      } else if (entry) {
        const running = action === 'run';
        if (
          !(await confirm({
            title: t(running ? 'jobs.run' : 'common.delete') + ' · ' + entry.name,
            description: running ? t('jobs.shellHint') : undefined,
            destructive: true,
            typeToConfirm: running ? entry.name : undefined,
          }))
        )
          return;
        const result = await api.post<{ id: number }>(path, {
          action,
          id: entry.id,
          revision: entry.revision,
          confirm: entry.name,
        });
        if (running) onRun({ id: result.id, title: entry.name });
      }
      await refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="space-y-3 p-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{t('jobs.shellHint')}</p>
        <Button disabled={busy} onClick={() => setDraft({ name: '', body: '' })}>
          {t('common.create')}
        </Button>
      </div>
      <div className="divide-y rounded-lg border">
        {!items.length && (
          <p className="p-6 text-center text-muted-foreground">{t('common.empty')}</p>
        )}
        {items.map((item) => (
          <div key={item.id} className="flex flex-wrap items-center gap-2 p-3">
            <strong className="mr-auto break-all text-sm">{item.name}</strong>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void handle('edit', item)}
            >
              {t('common.edit')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void handle('run', item)}
            >
              {t('jobs.run')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="text-destructive"
              disabled={busy}
              onClick={() => void handle('delete', item)}
            >
              {t('common.delete')}
            </Button>
          </div>
        ))}
      </div>
      <DialogPresence>
        {draft && (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open && !busy) setDraft(undefined);
            }}
          >
            <DialogContent drawer showCloseButton={!busy}>
              <DialogHeader>
                <DialogTitle>{t('jobs.library')}</DialogTitle>
              </DialogHeader>
              <DialogBody>
                <div className="space-y-4">
                  <NativeInput
                    aria-label={t('common.name')}
                    placeholder={t('common.name')}
                    value={draft.name}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  />
                  <ScriptPicker
                    filled={!!draft.body}
                    insert={(body) => setDraft((old) => old && { ...old, body })}
                  />
                  <Textarea
                    spellCheck={false}
                    aria-label={t('jobs.shell')}
                    value={draft.body}
                    className="min-h-72 font-mono"
                    onChange={(e) => setDraft({ ...draft, body: e.target.value })}
                  />
                  <p className="text-sm text-muted-foreground">{t('jobs.shellHint')}</p>
                </div>
              </DialogBody>
              <DialogFooter>
                <Button
                  disabled={busy || !draft.name.trim() || !draft.body.trim()}
                  onClick={() => void handle('save')}
                >
                  {t('common.save')}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </DialogPresence>
    </section>
  );
}
