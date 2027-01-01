import { useState } from 'react';
import {
  ArrowCounterClockwise,
  ClockCounterClockwise,
  Eye,
  Plus,
  Trash,
} from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AppDialog } from './app-dialog';
import { DialogPresence } from '@/components/ui/dialog';
import { TextDiff } from '@/components/common/text-diff';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import type { AppSavedConfig, InstalledAppInstance } from '@/lib/apps/types';
import { compatibilityMessage } from '@/lib/apps/instances';
import { formatBytes, formatTimestamp } from '@/lib/format';

import { snapshotUrl, type Entry, type History } from '@/lib/apps/config-history';

type ComposeDraft = Pick<AppSavedConfig, 'params' | 'advanced' | 'docker_compose'>;

interface Preview {
  version: string;
  revision: string;
  archive_revision: string;
  problem: 'layout' | 'version' | 'same' | null;
  compose: ComposeDraft | null;
  files: { path: string; changed: boolean; before: string | null; after: string | null }[];
}

type Props = {
  instance: InstalledAppInstance;
  revision: string;
  disabled: boolean;
} & (
  | { mode: 'workbench'; onApplied: () => void }
  | { mode: 'compose'; onDraft: (draft: ComposeDraft) => void }
);

function Comparison({ preview }: { preview: Preview }) {
  const { t } = useI18n();
  const [selected, setSelected] = useState('');
  const [visible, setVisible] = useState(false);
  const files = preview.files;
  const current =
    files.find((f) => f.path === selected) ?? files.find((f) => f.changed) ?? files[0];
  if (!current) return null;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5">
        {files.map((file) => (
          <Button
            type="button"
            key={file.path}
            title={file.path}
            aria-pressed={file === current}
            size="sm"
            variant={file === current ? 'secondary' : 'outline'}
            className="max-w-full"
            onClick={() => {
              setSelected(file.path);
              setVisible(false);
            }}
          >
            <span className="truncate">{file.path.split('/').at(-1)}</span>
            {file.changed && <span className="text-primary">•</span>}
          </Button>
        ))}
      </div>
      <p className="break-all font-mono text-xs text-muted-foreground">{current.path}</p>
      {!current.changed ? (
        <p>{t('common.noDiff')}</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-muted-foreground">
              {t(
                current.before === null
                  ? 'apps.snap.onlySaved'
                  : current.after === null
                    ? 'apps.snap.onlyLive'
                    : 'apps.snap.direction',
              )}
            </span>
            <Button type="button" variant="outline" size="sm" onClick={() => setVisible(!visible)}>
              <Eye className="size-4" />
              {t(visible ? 'apps.snap.hide' : 'apps.snap.reveal')}
            </Button>
          </div>
          {visible && <TextDiff original={current.before ?? ''} modified={current.after ?? ''} />}
        </>
      )}
    </div>
  );
}

export function ConfigHistory(props: Props) {
  const { instance, revision, disabled } = props;
  const { t } = useI18n();
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [history, setHistory] = useState<History>();
  const [selection, setSelection] = useState<{ entry: Entry; preview: Preview }>();
  const url = '/apps/installed/' + instance.install_id + '/snapshots';
  const listUrl = url + '?kind=' + props.mode;
  const compose = props.mode === 'compose';
  const preview = selection?.preview;
  const stale = preview && (revision !== preview.revision || instance.version !== preview.version);
  const reason = stale
    ? t('apps.snap.stale')
    : preview?.problem
      ? t(`apps.snap.${preview.problem}`)
      : compose
        ? compatibilityMessage(t, instance.unavailable)
        : '';
  const action = t(compose ? 'apps.snap.useDraft' : 'apps.snap.apply');

  function close() {
    setOpen(false);
    setHistory(undefined);
    setSelection(undefined);
    setError('');
  }
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  async function refresh() {
    setHistory(await api.get<History>(listUrl, true));
  }
  async function create() {
    await api.post(listUrl, {}, true);
    toast.success(t('common.snapshotCreated'));
    await refresh();
  }
  async function remove(entry: Entry) {
    if (
      !(await confirm({
        title: t('apps.snap.delete'),
        description:
          instance.name + ' · ' + formatTimestamp(entry.created_at) + ' · ' + entry.version,
        destructive: true,
        confirmText: t('common.delete'),
      }))
    )
      return;
    await api.delete(snapshotUrl(entry), true);
    await refresh();
  }
  async function inspect(entry: Entry) {
    const data = await api.get<Preview>(url + '/' + entry.name, true);
    if (data.archive_revision !== entry.revision) throw new Error(t('apps.snap.stale'));
    setSelection({ entry, preview: data });
  }
  async function apply() {
    if (!selection || reason || disabled) return;
    const { preview, entry } = selection;
    if (
      !(await confirm({
        title: action + ' · ' + instance.name,
        description:
          formatTimestamp(entry.created_at) +
          ' · ' +
          entry.version +
          '\n' +
          t(compose ? 'apps.snap.draftConfirm' : 'apps.snap.confirm'),
        confirmText: action,
        destructive: !compose,
      }))
    )
      return;
    if (props.mode === 'compose') {
      if (!preview.compose) throw new Error(t('apps.snap.layout'));
      props.onDraft(preview.compose);
    } else {
      const result = await api.post<{ reload_pending: boolean }>(
        `/apps/installed/${instance.install_id}/workbench/restore`,
        {
          target: {
            version: preview.version,
            revision: preview.revision,
          },
          name: entry.name,
          archive_revision: preview.archive_revision,
        },
        true,
      );
      toast.success(t(result.reload_pending ? 'apps.workbench.savedStopped' : 'common.success'));
      props.onApplied();
    }
    close();
  }
  return (
    <>
      <Button
        type="button"
        variant="outline"
        disabled={disabled || busy}
        onClick={() => {
          setOpen(true);
          void run(refresh);
        }}
      >
        <ClockCounterClockwise className="size-4" />
        {t('apps.snap.title')}
      </Button>
      <DialogPresence>
        {open && (
          <AppDialog
            title={t('apps.snap.title') + ' · ' + instance.name}
            busy={busy}
            onClose={close}
            actions={busy ? <Spinner /> : undefined}
          >
            <div className="min-h-0 space-y-4 overflow-y-auto px-5 py-4">
              {error && (
                <p role="alert" className="break-words text-destructive">
                  {error}
                </p>
              )}
              {selection ? (
                <div className="space-y-4">
                  <p className="font-medium">
                    {formatTimestamp(selection.entry.created_at)} · {selection.entry.version} ·{' '}
                    {t(`apps.snap.${selection.entry.origin}`)}
                  </p>
                  {reason && (
                    <p role="status" className="rounded-md border bg-muted px-3 py-2">
                      {reason}
                    </p>
                  )}
                  {compose && !reason && (
                    <p className="text-muted-foreground">{t('apps.snap.draftNote')}</p>
                  )}
                  <Comparison preview={selection.preview} />
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void run(refresh)}
                    >
                      <ArrowCounterClockwise className="size-4" />
                      {t('common.refresh')}
                    </Button>
                    <Button type="button" disabled={busy} onClick={() => void run(create)}>
                      <Plus className="size-4" />
                      {t('apps.snap.create')}
                    </Button>
                  </div>
                  <p className="text-muted-foreground">{t('apps.snap.scope')}</p>
                  {!!history?.unavailable && (
                    <p role="status">
                      {t('apps.snap.unavailable', { count: history.unavailable })}
                    </p>
                  )}
                  {history?.entries.length === 0 && (
                    <p className="py-6 text-center text-muted-foreground">{t('common.empty')}</p>
                  )}
                  <ul className="divide-y">
                    {history?.entries.map((entry) => (
                      <li key={entry.name} className="flex flex-wrap items-center gap-2 py-3">
                        <div className="min-w-0 flex-1 basis-48">
                          <p className="break-all font-medium">
                            {formatTimestamp(entry.created_at)} · {entry.version}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {t(`apps.snap.${entry.origin}`)}
                            {entry.task_id ? ' #' + entry.task_id : ''} · {formatBytes(entry.size)}{' '}
                            · {t('apps.snap.files', { count: entry.files })}
                          </p>
                        </div>
                        <Button
                          type="button"
                          disabled={busy}
                          size="sm"
                          variant="outline"
                          onClick={() => void run(() => inspect(entry))}
                        >
                          {t('apps.snap.compare')}
                        </Button>
                        <Button
                          type="button"
                          disabled={busy}
                          size="icon"
                          variant="ghost"
                          aria-label={t('common.delete') + ' ' + formatTimestamp(entry.created_at)}
                          onClick={() => void run(() => remove(entry))}
                        >
                          <Trash className="size-4" />
                        </Button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
            <footer className="flex flex-wrap items-center justify-end gap-2 border-t px-5 py-3">
              {selection && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setSelection(undefined);
                    setError('');
                  }}
                >
                  {t('apps.snap.list')}
                </Button>
              )}
              {!selection ? (
                <Button type="button" variant="outline" disabled={busy} onClick={close}>
                  {t('common.close')}
                </Button>
              ) : (
                <Button
                  type="button"
                  disabled={busy || disabled || !!reason}
                  onClick={() => void run(apply)}
                >
                  {action}
                </Button>
              )}
            </footer>
          </AppDialog>
        )}
      </DialogPresence>
    </>
  );
}
