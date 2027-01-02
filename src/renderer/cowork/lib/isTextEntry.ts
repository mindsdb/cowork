/** Whether `el` takes typed text, so focusing it brings up the keyboard. */
export function isTextEntry(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement) || el === document.body) return false;
  if (el.isContentEditable) return true;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
  if (!(el instanceof HTMLInputElement)) return false;
  const type = (el.getAttribute('type') || 'text').toLowerCase();
  const noKeyboard = ['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'];
  return !noKeyboard.includes(type) && !el.readOnly && !el.disabled;
}
