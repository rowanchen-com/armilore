import { useEffect, useRef, useState } from 'react';
import { ArrowsIn, ArrowsOut, FloppyDisk } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { basicSetup } from 'codemirror';
import { EditorView } from '@codemirror/view';
import { Compartment, EditorState } from '@codemirror/state';
import { StreamLanguage } from '@codemirror/language';
import { javascript } from '@codemirror/lang-javascript';
import { html } from '@codemirror/lang-html';
import { php } from '@codemirror/lang-php';
import { css } from '@codemirror/lang-css';
import { json } from '@codemirror/lang-json';
import { sql } from '@codemirror/lang-sql';
import { markdown } from '@codemirror/lang-markdown';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { nginx } from '@codemirror/legacy-modes/mode/nginx';
import { properties } from '@codemirror/legacy-modes/mode/properties';
import { yaml } from '@codemirror/legacy-modes/mode/yaml';
import { toml } from '@codemirror/legacy-modes/mode/toml';
import { python } from '@codemirror/legacy-modes/mode/python';
import { rust } from '@codemirror/legacy-modes/mode/rust';
import { oneDark } from '@codemirror/theme-one-dark';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { useTheme } from '@/hooks/use-theme';
import { api, errorMessage } from '@/lib/api';
import type { EditingFile } from './types';

function language(path: string) {
  const ext = path.split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'php':
    case 'phtml':
      return php();
    case 'html':
    case 'htm':
    case 'vue':
      return html();
    case 'js':
    case 'mjs':
    case 'cjs':
    case 'ts':
    case 'jsx':
    case 'tsx':
      return javascript({ typescript: ext.startsWith('t'), jsx: ext.endsWith('x') });
    case 'css':
      return css();
    case 'json':
      return json();
    case 'sql':
      return sql();
    case 'md':
      return markdown();
    case 'sh':
    case 'bash':
    case 'bashrc':
    case 'zshrc':
      return StreamLanguage.define(shell);
    case 'yml':
    case 'yaml':
      return StreamLanguage.define(yaml);
    case 'toml':
      return StreamLanguage.define(toml);
    case 'py':
      return StreamLanguage.define(python);
    case 'rs':
      return StreamLanguage.define(rust);
    case 'conf':
      if (path.includes('nginx') || path.includes('openresty')) return StreamLanguage.define(nginx);
      return StreamLanguage.define(properties);
    case 'env':
    case 'ini':
    case 'service':
    case 'properties':
      return StreamLanguage.define(properties);
    default:
      return [];
  }
}

export function FileEditorDialog({
  editing,
  onClose,
  onSaved,
}: {
  editing: EditingFile;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const { dark } = useTheme();
  const [theme] = useState(() => new Compartment());
  const confirm = useConfirm();
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const baseline = useRef(editing);
  const [full, setFull] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [position, setPosition] = useState('1:1');
  useEffect(() => {
    const editor = new EditorView({
      parent: host.current!,
      doc: editing.content,
      extensions: [
        basicSetup,
        language(editing.path),
        theme.of([]),
        EditorState.lineSeparator.of(editing.content.includes('\r\n') ? '\r\n' : '\n'),
        EditorView.theme({
          '&': { height: '100%' },
          '.cm-scroller': { fontFamily: 'var(--font-mono)', fontSize: '13px', lineHeight: '1.65' },
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) setDirty(true);
          if (update.docChanged || update.selectionSet) {
            const cursor = update.state.selection.main.head;
            const line = update.state.doc.lineAt(cursor);
            setPosition(`${line.number}:${cursor - line.from + 1}`);
          }
        }),
      ],
    });
    view.current = editor;
    editor.focus();
    return () => {
      editor.destroy();
      view.current = null;
    };
  }, [editing, theme]);
  useEffect(() => {
    view.current?.dispatch({ effects: theme.reconfigure(dark ? oneDark : []) });
  }, [theme, dark, editing]);
  async function close() {
    if (busy) return;
    if (
      dirty &&
      view.current?.state.sliceDoc() !== baseline.current.content &&
      !(await confirm({
        title: t('fs.discard'),
        confirmText: t('fs.discardConfirm'),
        destructive: true,
      }))
    )
      return;
    onClose();
  }
  async function save() {
    if (!view.current || busy || !dirty) return;
    const content = view.current.state.sliceDoc();
    setBusy(true);
    try {
      const result = await api.post<{ revision: string }>('/files/edit', {
        action: 'save',
        path: editing.path,
        content,
        revision: baseline.current.revision,
      });
      baseline.current = { path: editing.path, content, revision: result.revision };
      setDirty(view.current?.state.sliceDoc() !== content);
      toast.success(t('common.save'));
      onSaved();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) void close();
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
            title={t(full ? 'fs.restore' : 'fs.expand')}
            aria-label={t(full ? 'fs.restore' : 'fs.expand')}
            onClick={() => setFull(!full)}
          >
            {full ? <ArrowsIn /> : <ArrowsOut />}
          </Button>
        </div>
        <div ref={host} className="min-h-0 flex-1 overflow-hidden" />
        <div className="flex items-center gap-3 border-t px-4 py-2.5">
          <span className="mr-auto font-mono text-xs text-muted-foreground">
            {position} · UTF-8 · {editing.content.includes('\r\n') ? 'CRLF' : 'LF'}
          </span>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void close()}>
            {t('common.close')}
          </Button>
          <Button size="sm" disabled={!dirty || busy} onClick={() => void save()}>
            <FloppyDisk />
            {t('common.save')}
            <kbd className="hidden text-xs opacity-70 sm:inline">Ctrl S</kbd>
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
