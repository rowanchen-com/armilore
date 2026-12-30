import { invertedEffects } from '@codemirror/commands';
import { StateEffect, StateField, Text, type EditorState } from '@codemirror/state';

// Keep LF-only documents in the editor so column and search offsets are stable.
// Uniform files need a single flag. Only mixed files store one code per break.
type Endings = 'LF' | 'CRLF' | { breaks: string };
export type FileDocument = { doc: Text; endings: Endings };

function classify(breaks: string): Endings {
  if (!breaks.includes('C')) return 'LF';
  if (!breaks.includes('L')) return 'CRLF';
  return { breaks };
}

export function detectEndings(text: string): Endings {
  if (!text.includes('\r\n')) return 'LF';
  if (!/(^|[^\r])\n/.test(text)) return 'CRLF';
  return classify(
    text
      .replace(/[^\r\n]+|\r(?!\n)/g, '')
      .replaceAll('\r\n', 'C')
      .replaceAll('\n', 'L'),
  );
}

export function endingLabel(endings: Endings) {
  return typeof endings === 'string' ? endings : 'mixed';
}

export const setEndings = StateEffect.define<Endings>();

export const lineEndings = StateField.define<Endings>({
  create: () => 'LF',
  update(old, transaction) {
    // A grouped undo replays effects from newest to oldest.
    const restore = transaction.effects.findLast((effect) => effect.is(setEndings));
    if (restore) return restore.value;
    if (typeof old === 'string' || !transaction.docChanged) return old;
    const { doc } = transaction.startState;
    const pieces: string[] = [];
    let index = 0;
    transaction.changes.iterChanges((from, to, _fromB, _toB, insert) => {
      const start = doc.lineAt(from).number - 1;
      const end = doc.lineAt(to).number - 1;
      const added = insert.lines - 1;
      if (end - start === added) return;
      // Unchanged separators follow their lines. New ones inherit the local style.
      const style = old.breaks[start] ?? old.breaks[start - 1] ?? 'L';
      pieces.push(
        old.breaks.slice(index, start),
        old.breaks.slice(start, end).slice(0, added).padEnd(added, style),
      );
      index = end;
    });
    if (!pieces.length) return old;
    pieces.push(old.breaks.slice(index));
    return classify(pieces.join(''));
  },
});

// CodeMirror records text edits but has no knowledge of the original
// separators. Preserve them across undo, redo and history replacements.
export const endingHistory = invertedEffects.of((transaction) => {
  const before = transaction.startState.field(lineEndings);
  if (
    transaction.effects.some((effect) => effect.is(setEndings)) ||
    (typeof before !== 'string' && transaction.docChanged)
  ) {
    return [setEndings.of(before)];
  }
  return [];
});

export function parseDocument(content: string): FileDocument {
  return { doc: Text.of(content.split(/\r?\n/)), endings: detectEndings(content) };
}

export function fileDocument(state: EditorState): FileDocument {
  return { doc: state.doc, endings: state.field(lineEndings) };
}

export function fileContent(state: EditorState): string {
  const { doc, endings } = fileDocument(state);
  if (typeof endings === 'string')
    return doc.sliceString(0, doc.length, endings === 'LF' ? '\n' : '\r\n');
  let index = 0;
  return doc.toString().replace(/\n/g, () => (endings.breaks[index++] === 'C' ? '\r\n' : '\n'));
}

export function changed(state: EditorState, saved: FileDocument): boolean {
  if (!state.doc.eq(saved.doc)) return true;
  const endings = state.field(lineEndings);
  if (state.doc.lines === 1 || endings === saved.endings) return false;
  return (
    typeof endings === 'string' ||
    typeof saved.endings === 'string' ||
    endings.breaks !== saved.endings.breaks
  );
}
