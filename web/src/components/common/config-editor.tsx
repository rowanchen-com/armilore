import { useEffect, useEffectEvent, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { StreamLanguage } from '@codemirror/language';
import { properties } from '@codemirror/legacy-modes/mode/properties';
import { yaml } from '@codemirror/legacy-modes/mode/yaml';
import { nginx } from '@codemirror/legacy-modes/mode/nginx';
import { json } from '@codemirror/lang-json';
import { cn } from '@/lib/utils';
import { oneDark } from '@codemirror/theme-one-dark';
import { editorDefaults, editorPhrases } from '@/lib/editor/setup';
import { useTheme } from '@/hooks/use-theme';
import { useI18n } from '@/hooks/use-i18n';

export interface ConfigEditorHandle {
  replaceText: (text: string) => void;
}

// Recreate the undo history only when the parent changes the saved revision.
export default function ConfigEditor({
  ref,
  className,
  id,
  syntax,
  readOnly = false,
  initial,
  onChange,
}: {
  ref?: Ref<ConfigEditorHandle>;
  className?: string;
  id?: string;
  syntax: 'nginx' | 'ini' | 'plain' | 'json' | 'yaml';
  readOnly?: boolean;
  initial: string;
  onChange: (value: string) => void;
}) {
  const { dark } = useTheme();
  const { locale, t } = useI18n();
  const translate = useEffectEvent(t);
  const notify = useEffectEvent(onChange);
  const [language] = useState(() => new Compartment());
  const [access] = useState(() => new Compartment());
  const [theme] = useState(() => new Compartment());
  const [phrases] = useState(() => new Compartment());
  const [content] = useState(initial);
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  useImperativeHandle(
    ref,
    () => ({
      replaceText(text: string) {
        const editor = view.current;
        if (!editor || editor.state.readOnly) return;
        editor.dispatch({
          changes: { from: 0, to: editor.state.doc.length, insert: text },
          selection: { anchor: 0 },
          scrollIntoView: true,
          userEvent: 'input.format',
        });
        editor.focus();
      },
    }),
    [],
  );
  useEffect(() => {
    const editor = new EditorView({
      parent: host.current!,
      doc: content,
      extensions: [
        editorDefaults(content),
        language.of([]),
        access.of([]),
        theme.of([]),
        phrases.of(editorPhrases(translate)),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) notify(update.state.sliceDoc());
        }),
      ],
    });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = null;
    };
  }, [content, theme, language, access, phrases]);
  useEffect(() => {
    view.current?.dispatch({ effects: phrases.reconfigure(editorPhrases(translate)) });
  }, [phrases, locale]);
  useEffect(() => {
    const extension =
      syntax === 'nginx'
        ? StreamLanguage.define(nginx)
        : syntax === 'ini'
          ? StreamLanguage.define(properties)
          : syntax === 'yaml'
            ? StreamLanguage.define(yaml)
            : syntax === 'json'
              ? json()
              : [];
    view.current?.dispatch({ effects: language.reconfigure(extension) });
  }, [language, syntax]);
  useEffect(() => {
    view.current?.dispatch({
      effects: access.reconfigure([
        id ? EditorView.contentAttributes.of({ id, 'aria-labelledby': id + '-label' }) : [],
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
      ]),
    });
  }, [access, readOnly, id]);
  useEffect(() => {
    view.current?.dispatch({ effects: theme.reconfigure(dark ? oneDark : []) });
  }, [theme, dark]);
  return (
    <div
      ref={host}
      className={cn('h-[42dvh] min-h-48 overflow-hidden rounded-md border', className)}
    />
  );
}
