import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { FileHistoryDialog } from './file-history-dialog';
import { EditorReviewDialog, type EditorReview } from './editor-review-dialog';
import {
  ArrowsIn,
  ArrowsOut,
  FloppyDisk,
  DownloadSimple,
  ClockCounterClockwise,
  TextAlignLeft,
} from '@phosphor-icons/react';
import { toast } from 'sonner';
import { editorDefaults, editorPhrases } from '@/lib/editor/setup';
import { EditorView } from '@codemirror/view';
import { isolateHistory } from '@codemirror/commands';
import { Compartment } from '@codemirror/state';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import {
  changed,
  endingHistory,
  endingLabel,
  fileContent,
  fileDocument,
  lineEndings,
  parseDocument,
  setEndings,
  type FileDocument,
} from './line-endings';
import { editorLanguage } from '@/lib/editor/languages';
import { oneDark } from '@codemirror/theme-one-dark';
import { Button } from '@/components/ui/button';
import { DialogPresence, Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useI18n } from '@/hooks/use-i18n';
import { useTheme } from '@/hooks/use-theme';
import { formatBytes } from '@/lib/format';
import { api, apiRequest, ApiRequestError, errorMessage } from '@/lib/api';
import type { EditingFile } from './types';

export function FileEditorDialog({
  editing,
  onClose,
  onSaved,
}: {
  editing: EditingFile;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { locale, t } = useI18n();
  const translate = useEffectEvent(t);
  const { dark } = useTheme();
  const [theme] = useState(() => new Compartment());
  const [phrases] = useState(() => new Compartment());
  const [initial] = useState(() => parseDocument(editing.content));
  const [lineBreak, setLineBreak] = useState(() => endingLabel(initial.endings));
  const [wrap] = useState(() => new Compartment());
  const [wrapped, setWrapped] = useState(
    () => localStorage.getItem('armilore_editor_wrap') === '1',
  );
  const [compare, setCompare] = useState<string>();
  const [review, setReview] = useState<EditorReview>();
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const revision = useRef(editing.revision);
  const savedDoc = useRef<FileDocument>(initial);
  const [full, setFull] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [position, setPosition] = useState('1:1');
  useEffect(() => {
    const editor = new EditorView({
      parent: host.current!,
      doc: initial.doc,
      extensions: [
        editorDefaults(''),
        lineEndings.init(() => initial.endings),
        endingHistory,
        EditorView.clipboardInputFilter.of((text) => text.replaceAll('\r\n', '\n')),
        editorLanguage(editing.path),
        theme.of([]),
        phrases.of(editorPhrases(translate)),
        wrap.of([]),
        EditorView.updateListener.of((update) => {
          if (
            update.docChanged ||
            update.startState.field(lineEndings) !== update.state.field(lineEndings)
          ) {
            setDirty(changed(update.state, savedDoc.current));
            setLineBreak(endingLabel(update.state.field(lineEndings)));
          }
          if (update.docChanged || update.selectionSet) {
            const cursor = update.state.selection.main.head;
            const line = update.state.doc.lineAt(cursor);
            setPosition(`${line.number}:${cursor - line.from + 1}`);
          }
        }),
      ],
    });
    savedDoc.current = initial;
    view.current = editor;
    const from = editing.match?.from ?? editing.cursor;
    const to = editing.match?.to ?? from;
    if ((from > 0 || to > 0) && from >= 0 && to >= from && to <= editor.state.doc.length) {
      editor.dispatch({
        selection: { anchor: from, head: to },
        effects: EditorView.scrollIntoView(from, {
          y: editing.match ? 'center' : 'start',
          x: 'nearest',
        }),
      });
    }
    editor.focus();
    return () => {
      editor.destroy();
      view.current = null;
    };
  }, [editing, theme, wrap, initial, phrases]);
  useEffect(() => {
    view.current?.dispatch({ effects: phrases.reconfigure(editorPhrases(translate)) });
  }, [phrases, locale]);
  useEffect(() => {
    view.current?.dispatch({ effects: theme.reconfigure(dark ? oneDark : []) });
  }, [theme, dark, editing]);
  useEffect(() => {
    view.current?.dispatch({ effects: wrap.reconfigure(wrapped ? EditorView.lineWrapping : []) });
  }, [wrap, wrapped, editing]);
  useEffect(() => {
    if (!dirty && !busy) return;
    function warn(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = true;
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, busy]);
  function loadVersion(content: string) {
    const editor = view.current;
    if (!editor) return;
    const snapshot = parseDocument(content);
    editor.dispatch({
      changes: { from: 0, to: editor.state.doc.length, insert: snapshot.doc },
      annotations: isolateHistory.of('full'),
      effects: setEndings.of(snapshot.endings),
      selection: { anchor: 0 },
      scrollIntoView: true,
      userEvent: 'input.history',
    });
    setCompare(undefined);
    editor.focus();
  }
  function close() {
    if (busy || review || compare !== undefined) return;
    if (view.current && changed(view.current.state, savedDoc.current)) setReview('close');
    else onClose();
  }

  function downloadDraft() {
    const editor = view.current;
    if (!editor) return;
    const url = URL.createObjectURL(
      new Blob([fileContent(editor.state)], { type: 'text/plain;charset=utf-8' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = editing.path.split(/[\\/]/).pop() || 'draft.txt';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function resolveConflict(server: EditingFile, keepDraft: boolean) {
    const editor = view.current;
    if (!editor) return;
    // Save must still match the exact revision the user just reviewed.
    revision.current = server.revision;
    savedDoc.current = parseDocument(server.content);
    if (!keepDraft) {
      editor.dispatch({
        changes: { from: 0, to: editor.state.doc.length, insert: savedDoc.current.doc },
        annotations: isolateHistory.of('full'),
        effects: setEndings.of(savedDoc.current.endings),
        selection: { anchor: 0 },
        scrollIntoView: true,
        userEvent: 'input.reload',
      });
    }
    setDirty(changed(editor.state, savedDoc.current));
    setReview(undefined);
    editor.focus();
  }

  async function save(closeAfter = false) {
    if (!view.current || busy || !dirty || compare !== undefined || (review && !closeAfter)) return;
    setReview(undefined);
    const saved = view.current.state;
    const content = new Blob([fileContent(saved)], { type: 'text/plain;charset=UTF-8' });
    if (content.size > editing.edit_limit) {
      toast.error(t('fs.editLimit', { size: formatBytes(editing.edit_limit) }));
      return;
    }
    setBusy(true);
    try {
      const params = new URLSearchParams({ path: editing.path, revision: revision.current });
      const result = await apiRequest<{ revision: string }>('/files/edit?' + params, {
        method: 'PUT',
        headers: { 'Content-Type': content.type },
        body: content,
      });
      revision.current = result.revision;
      savedDoc.current = fileDocument(saved);
      const unchanged = view.current && !changed(view.current.state, savedDoc.current);
      setDirty(!unchanged);
      toast.success(t('common.changesSaved'));
      onSaved();
      if (closeAfter && unchanged) onClose();
    } catch (error) {
      if (error instanceof ApiRequestError && error.status === 409) {
        try {
          const server = await api.get<EditingFile>(
            '/files/read?path=' + encodeURIComponent(editing.path),
          );
          if (view.current) setReview({ server, draft: fileContent(view.current.state) });
        } catch (reloadError) {
          toast.error(errorMessage(reloadError));
        }
      } else toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) close();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        scrollable={false}
        onKeyDownCapture={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
            e.preventDefault();
            void save();
          }
        }}
        onEscapeKeyDown={(e) => {
          if (host.current?.querySelector('.cm-search')) e.preventDefault();
        }}
        className={`flex flex-col p-0 ${full ? 'h-dvh max-h-dvh w-screen max-w-none rounded-none' : 'h-[82dvh] max-w-[1160px]'}`}
      >
        <div className="flex h-[60px] shrink-0 items-center gap-2 border-b pl-5 pr-14">
          <DialogTitle title={editing.path} className="min-w-0 flex-1 truncate font-mono text-sm">
            {dirty ? '● ' : ''}
            {editing.path}
          </DialogTitle>
          <Button
            variant="ghost"
            size="icon-sm"
            title={t('fs.downloadDraft')}
            aria-label={t('fs.downloadDraft')}
            onClick={downloadDraft}
          >
            <DownloadSimple />
          </Button>
          <Button
            size="icon-sm"
            variant={wrapped ? 'secondary' : 'ghost'}
            aria-label={t('fs.wrap')}
            title={t('fs.wrap')}
            aria-pressed={wrapped}
            onClick={() => {
              setWrapped(!wrapped);
              localStorage.setItem('armilore_editor_wrap', wrapped ? '0' : '1');
            }}
          >
            <TextAlignLeft />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            title={t('fs.history')}
            aria-label={t('fs.history')}
            onClick={() => view.current && setCompare(fileContent(view.current.state))}
          >
            <ClockCounterClockwise />
            <span className="hidden sm:inline">{t('fs.history')}</span>
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            title={t(full ? 'fs.restore' : 'fs.expand')}
            aria-label={t(full ? 'fs.restore' : 'fs.expand')}
            onClick={() => setFull(!full)}
          >
            {full ? <ArrowsIn /> : <ArrowsOut />}
          </Button>
        </div>
        <div ref={host} className="min-h-0 flex-1 overflow-hidden" />
        <div className="flex flex-wrap items-center gap-2 border-t px-3 py-2.5">
          <span className="font-mono text-xs text-muted-foreground">
            {position}
            <span className="hidden sm:inline"> · UTF-8</span>
          </span>
          <NativeSelect
            size="sm"
            aria-label={t('fs.lineEndings')}
            title={t('fs.lineEndings')}
            wrapperClassName="mr-auto w-auto"
            className="font-mono text-xs"
            value={lineBreak}
            disabled={busy}
            onChange={(event) => {
              const editor = view.current;
              if (!editor) return;
              editor.dispatch({
                annotations: isolateHistory.of('full'),
                effects: setEndings.of(event.target.value === 'CRLF' ? 'CRLF' : 'LF'),
              });
              editor.focus();
            }}
          >
            {lineBreak === 'mixed' && (
              <NativeSelectOption value="mixed" disabled>
                {t('fs.mixedEol')}
              </NativeSelectOption>
            )}
            <NativeSelectOption value="LF">LF</NativeSelectOption>
            <NativeSelectOption value="CRLF">CRLF</NativeSelectOption>
          </NativeSelect>
          <Button variant="outline" size="sm" disabled={busy} onClick={close}>
            {t('common.close')}
          </Button>
          <Button size="sm" disabled={!dirty || busy} onClick={() => void save()}>
            <FloppyDisk />
            {t('common.save')}
            <kbd className="hidden text-xs opacity-70 sm:inline">Ctrl S</kbd>
          </Button>
        </div>
      </DialogContent>
      <DialogPresence>
        {review && (
          <EditorReviewDialog
            review={review}
            path={editing.path}
            onCancel={() => setReview(undefined)}
            onDiscard={onClose}
            onSave={() => void save(true)}
            onResolve={resolveConflict}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {compare !== undefined && (
          <FileHistoryDialog
            path={editing.path}
            current={compare}
            onClose={() => setCompare(undefined)}
            onApply={loadVersion}
          />
        )}
      </DialogPresence>
    </Dialog>
  );
}
