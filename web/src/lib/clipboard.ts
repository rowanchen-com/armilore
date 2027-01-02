/**
 * Copies `text` to the clipboard and reports whether it worked.
 *
 * The Clipboard API only exists in secure contexts, and the panel is often opened over plain
 * HTTP (`http://<ip>:<port>`), so a hidden textarea with `document.execCommand('copy')` is the
 * fallback.
 */
export async function copyText(text: string): Promise<boolean> {
  if (window.isSecureContext && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Denied (for example the document lost focus); try the alternate path below.
    }
  }
  return copyWithTextarea(text);
}

function copyWithTextarea(text: string): boolean {
  const previousFocus = document.activeElement;
  // A modal dialog traps focus, so the helper must live inside it to receive the selection.
  const host = previousFocus?.closest('[role="dialog"], [role="alertdialog"]') ?? document.body;
  const selection = document.getSelection();
  const previousRanges = selection
    ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index))
    : [];

  const textarea = document.createElement('textarea');
  textarea.id = 'armilore-clipboard-fallback';
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.setAttribute('aria-hidden', 'true');
  textarea.tabIndex = -1;
  Object.assign(textarea.style, {
    position: 'fixed',
    top: '0',
    left: '0',
    width: '1px',
    height: '1px',
    opacity: '0',
    pointerEvents: 'none',
    // 16px keeps iOS Safari from zooming in when the field takes focus.
    fontSize: '16px',
  });
  host.appendChild(textarea);

  let copied = false;
  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  } finally {
    textarea.remove();
    if (previousFocus instanceof HTMLElement) previousFocus.focus({ preventScroll: true });
    if (selection) {
      selection.removeAllRanges();
      for (const range of previousRanges) selection.addRange(range);
    }
  }
  return copied;
}
