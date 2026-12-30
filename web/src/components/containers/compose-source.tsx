import { useEffect, useEffectEvent, useState, useRef } from 'react';
import { useTheme } from '@/hooks/use-theme';
import { editorDefaults, editorPhrases } from '@/lib/editor/setup';
import { Compartment } from '@codemirror/state';
import { EditorView, placeholder } from '@codemirror/view';
import { StreamLanguage } from '@codemirror/language';
import { yaml } from '@codemirror/legacy-modes/mode/yaml';
import { properties } from '@codemirror/legacy-modes/mode/properties';
import { oneDark } from '@codemirror/theme-one-dark';
import { useI18n } from '@/hooks/use-i18n';
export function Source({
  env,
  content,
  update,
  disabled,
}: {
  env: boolean;
  content: string;
  update: (text: string) => void;
  disabled: boolean;
}) {
  const { dark } = useTheme();
  const { locale, t } = useI18n();
  const translate = useEffectEvent(t);
  const [theme] = useState(() => new Compartment());
  const [editable] = useState(() => new Compartment());
  const [phrases] = useState(() => new Compartment());
  const view = useRef<EditorView | null>(null);
  const parent = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const editor = new EditorView({
      parent: parent.current!,
      doc: content,
      extensions: [
        editorDefaults(content),
        StreamLanguage.define(env ? properties : yaml),
        EditorView.contentAttributes.of({
          'aria-label': env ? '.env' : 'compose.yaml',
          spellcheck: 'false',
        }),
        placeholder(
          env
            ? 'APP_PORT=8080'
            : 'services:\n  web:\n    image: nginx:alpine\n    ports:\n      - "127.0.0.1:8080:80"',
        ),
        theme.of([]),
        editable.of([]),
        phrases.of(editorPhrases(translate)),
        EditorView.updateListener.of((change) => {
          if (change.docChanged) update(change.state.sliceDoc());
        }),
      ],
    });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = null;
    };
  }, [content, env, update, theme, editable, phrases]);
  useEffect(() => {
    view.current?.dispatch({ effects: phrases.reconfigure(editorPhrases(translate)) });
  }, [phrases, locale]);
  useEffect(() => {
    view.current?.dispatch({ effects: theme.reconfigure(dark ? oneDark : []) });
  }, [theme, dark, content]);
  useEffect(() => {
    view.current?.dispatch({ effects: editable.reconfigure(EditorView.editable.of(!disabled)) });
  }, [editable, disabled, content]);
  return (
    <div
      className="h-[clamp(13rem,44dvh,38rem)] min-w-0 overflow-hidden rounded-md border"
      ref={parent}
    />
  );
}
