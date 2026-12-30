import { useEffect, useEffectEvent } from 'react';

type Shortcut = (() => void) | false | undefined;
type Shortcuts = Record<string, Shortcut>;

function canUseFiles(event: Event) {
  if (
    event.defaultPrevented ||
    document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]')
  )
    return false;
  return !(
    event.target instanceof Element &&
    event.target.closest(
      'input:not([type="checkbox"]),textarea,select,[contenteditable="true"],[role="textbox"]',
    )
  );
}

export function useFileShortcuts(
  active: boolean,
  keys: Shortcuts,
  upload: (data: DataTransfer) => void,
) {
  const keydown = useEffectEvent((event: KeyboardEvent) => {
    if (!active || event.repeat || event.isComposing || !canUseFiles(event)) return;
    if (
      event.key === 'Enter' &&
      !event.altKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      event.target instanceof Element &&
      event.target.closest('a,button')
    )
      return;
    if (
      (event.ctrlKey || event.metaKey) &&
      event.key.toLowerCase() === 'c' &&
      window.getSelection()?.toString()
    )
      return;
    const prefix = event.altKey ? 'Alt+' : event.ctrlKey || event.metaKey ? 'Mod+' : '';
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    const invoke = keys[prefix + (event.shiftKey ? 'Shift+' : '') + key];
    if (!invoke) return;
    event.preventDefault();
    invoke();
  });
  const paste = useEffectEvent((event: ClipboardEvent) => {
    if (!active || !canUseFiles(event)) return;
    const data = event.clipboardData;
    if (!data?.files.length) return;
    event.preventDefault();
    upload(data);
  });
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      keydown(event);
    }
    function onPaste(event: ClipboardEvent) {
      paste(event);
    }
    document.addEventListener('keydown', onKey);
    document.addEventListener('paste', onPaste);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('paste', onPaste);
    };
  }, []);
}
