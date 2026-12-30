// Open nested sections before the browser focuses the invalid control.
export function revealInvalidField({ target }: { target: EventTarget }) {
  if (!(target instanceof HTMLElement)) return;
  let parent = target.closest('details');
  while (parent) {
    parent.open = true;
    parent = parent.parentElement?.closest('details') ?? null;
  }
}
