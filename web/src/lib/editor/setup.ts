import { basicSetup } from 'codemirror';
import { EditorView } from '@codemirror/view';
import { EditorState, type Extension } from '@codemirror/state';
import type { Translate } from '@/lib/i18n';

export function editorPhrases(t: Translate): Extension {
  return EditorState.phrases.of({
    close: t('common.close'),
    Find: t('editor.find'),
    Replace: t('editor.replace'),
    replace: t('editor.replace'),
    'replace all': t('editor.replaceAll'),
    next: t('editor.next'),
    previous: t('editor.previous'),
    all: t('editor.all'),
    'match case': t('fs.caseSensitive'),
    regexp: t('fs.regex'),
    'by word': t('editor.byWord'),
    'Go to line': t('editor.goToLine'),
    go: t('editor.go'),
    'replaced match on line $': t('editor.replacedLine', { line: '$' }),
    'replaced $ matches': t('editor.replacedCount', { count: '$' }),
    'current match': t('editor.currentMatch'),
    'on line': t('editor.onLine'),
    'Fold line': t('editor.foldLine'),
    'Unfold line': t('editor.unfoldLine'),
    'Folded lines': t('editor.folded'),
    'Unfolded lines': t('editor.unfolded'),
    to: t('editor.to'),
    'folded code': t('editor.foldedCode'),
    unfold: t('editor.unfoldLine'),
    Completions: t('editor.completions'),
    'Control character': t('common.controlCharacter'),
    'Selection deleted': t('common.selectionDeleted'),
  });
}

export function editorDefaults(content: string) {
  return [
    basicSetup,
    EditorState.lineSeparator.of(content.includes('\r\n') ? '\r\n' : '\n'),
    EditorView.theme({
      '&': { height: '100%' },
      '.cm-scroller': { fontFamily: 'var(--font-mono)', fontSize: '13px', lineHeight: '1.65' },
      '.cm-panels': {
        background: 'var(--card)',
        color: 'var(--foreground)',
        fontFamily: 'var(--font-sans)',
        fontSize: 'var(--font-size-sm)',
        borderColor: 'var(--border)',
      },
      '.cm-panel.cm-search': {
        padding: '6px 34px 6px 8px',
        maxHeight: '40dvh',
        overflowY: 'auto',
      },
      '.cm-panel .cm-textfield, .cm-panel .cm-button': {
        padding: '4px 8px',
        margin: '3px',
        maxWidth: 'calc(100% - 6px)',
        background: 'var(--background)',
        color: 'var(--foreground)',
        font: 'inherit',
        border: '1px solid var(--border)',
        borderRadius: '6px',
        textTransform: 'none',
      },
      '.cm-panel .cm-textfield': { borderColor: 'var(--input)' },
      '.cm-panel .cm-button:hover': { background: 'var(--accent)' },
      '.cm-panel input:focus-visible, .cm-panel button:focus-visible': {
        outline: '2px solid var(--ring)',
        outlineOffset: '1px',
      },
      '.cm-panel.cm-search label': { display: 'inline-flex', alignItems: 'center', gap: '4px' },
      '.cm-panel.cm-search button[name=close]': {
        top: '8px',
        right: '6px',
        color: 'var(--foreground)',
        fontSize: '18px',
      },
    }),
  ];
}
