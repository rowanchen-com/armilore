import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { oneDark } from '@codemirror/theme-one-dark';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useI18n } from '@/hooks/use-i18n';
import { useTheme } from '@/hooks/use-theme';
import { useConfirm } from '@/hooks/use-confirm';
import { editorDefaults, editorPhrases } from '@/lib/editor/setup';
import { editorLanguage } from '@/lib/editor/languages';
import { errorMessage } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import type { ContainerEntry } from '@/lib/docker/files';
import type { Client } from './use-directory';

type Props = {
  entry: ContainerEntry;
  client: Client;
  close: () => void;
  saved: () => void;
  download: () => void;
};
type Source = Awaited<ReturnType<Client['read']>>;
const LIMIT = 1024 * 1024;

export function ContainerFileEditor({ entry, client, close, saved, download }: Props) {
  const { locale, t } = useI18n();
  const translate = useEffectEvent(t);
  const { dark } = useTheme();
  const confirm = useConfirm();
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const [theme] = useState(() => new Compartment());
  const [phrases] = useState(() => new Compartment());
  const [source, setSource] = useState<Source>();
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const readonly = !source || source.truncated || source.binary || entry.protected;
  useEffect(() => {
    if (source) return;
    const controller = new AbortController();
    const { signal } = controller;
    client
      .read(entry, signal)
      .then((value) => {
        if (!signal.aborted) setSource(value);
      })
      .catch((err) => {
        if (!signal.aborted) setError(errorMessage(err));
      });
    return () => controller.abort();
  }, [client, entry, attempt, source]);
  useEffect(() => {
    if (!source || source.binary || !host.current) return;
    const editor = new EditorView({
      doc: source.text,
      parent: host.current,
      extensions: [
        editorDefaults(source.text),
        editorLanguage(entry.path),
        theme.of([]),
        phrases.of(editorPhrases(translate)),
        EditorState.readOnly.of(readonly),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) setDirty(!update.state.doc.eq(original));
        }),
      ],
    });
    const original = editor.state.doc;
    view.current = editor;
    editor.focus();
    return () => {
      view.current = null;
      editor.destroy();
    };
  }, [source, entry.path, readonly, theme, phrases]);
  useEffect(() => {
    view.current?.dispatch({ effects: phrases.reconfigure(editorPhrases(translate)) });
  }, [phrases, locale]);
  useEffect(() => {
    view.current?.dispatch({ effects: theme.reconfigure(dark ? oneDark : []) });
  }, [source, dark, theme]);

  async function discard() {
    if (!dirty) return true;
    return confirm({
      title: t('fs.discard'),
      description: entry.path,
      confirmText: t('fs.discardConfirm'),
      destructive: true,
    });
  }
  async function save() {
    if (!source || readonly || !dirty || !view.current || saving) return;
    const text = view.current.state.sliceDoc();
    if (new TextEncoder().encode(text).length > LIMIT) {
      toast.error(t('containers.filesSaveLimit', { size: formatBytes(LIMIT) }));
      return;
    }
    if (
      entry.mounted &&
      !(await confirm({
        title: t('common.save'),
        description: entry.path + '\n' + t('containers.filesMounted'),
        confirmText: t('common.save'),
      }))
    )
      return;
    setSaving(true);
    try {
      await client.save(entry, text, source.digest);
      toast.success(t('common.changesSaved'));
      saved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={async (value) => {
        if (!value && !saving && (await discard())) close();
      }}
    >
      <DialogContent
        scrollable={false}
        className="flex h-[84dvh] max-w-6xl flex-col gap-3"
        showCloseButton={!saving}
        onKeyDown={(event) => {
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
            event.preventDefault();
            void save();
          }
        }}
      >
        <DialogTitle className="truncate pr-9 font-mono text-sm" title={entry.path}>
          {entry.path}
          {dirty ? ' *' : ''}
        </DialogTitle>
        {error && (
          <div className="flex items-center gap-2 break-all text-sm text-destructive" role="alert">
            {error}
            {!source && (
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  setError('');
                  setAttempt((n) => n + 1);
                }}
              >
                {t('containers.retry')}
              </Button>
            )}
          </div>
        )}
        {!source && !error && <p role="status">{t('common.loading')}</p>}
        {source?.binary ? (
          <p>{t('fs.downloadHint')}</p>
        ) : (
          <>
            {source?.truncated && (
              <p className="text-sm text-muted-foreground">
                {t('containers.filesPreviewLimit', { size: formatBytes(LIMIT) })}
              </p>
            )}
            <div
              inert={saving}
              className="min-h-0 min-w-0 flex-1 overflow-hidden rounded-md border"
              ref={host}
            />
          </>
        )}
        <div className="mt-auto flex shrink-0 flex-wrap items-center justify-end gap-2">
          <span className="mr-auto text-xs text-muted-foreground">
            {formatBytes(entry.size)}
            {source && !source.binary && ' · UTF-8'}
          </span>
          <Button variant="outline" disabled={saving || dirty} onClick={download}>
            {t('fs.download')}
          </Button>
          <Button
            variant="outline"
            disabled={saving}
            onClick={async () => {
              if (await discard()) close();
            }}
          >
            {t('common.close')}
          </Button>
          {!readonly && (
            <Button disabled={!dirty || saving} onClick={() => void save()}>
              {t('common.save')}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
