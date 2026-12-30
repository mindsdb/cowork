/** What a popup's `finalFocus` answers as it closes: `target`, unless a dialog
 * that a pick in the popup opened already has the focus. Base UI moves the
 * focus only once the popup's close animation ends, which would take it from
 * the dialog. */
export function focusAfterPopup(target: HTMLElement | null): HTMLElement | null | false {
  const dialog = document.activeElement?.closest('[aria-modal="true"]');
  return dialog && !dialog.contains(target) ? false : target;
}
