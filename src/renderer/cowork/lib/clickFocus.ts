/* The attribute that keeps keyboard focus on a button a mouse clicks inside
   the element that carries it. A view whose keys reach it only while focus
   is inside it, as Cmd-S reaches the Library page in Edit, sets it: App.jsx's
   blur after a mouse click drops focus to the document's body, outside every
   view. App.jsx names the attribute itself, in one condition of that
   effect, and App.keepsClickFocus.test.js pins that condition. */
export const KEEPS_CLICK_FOCUS = 'data-keeps-click-focus';

/*
 * Mirrors App.jsx's blur after a mouse click, for a harness or a test that
 * mounts a view without App, such as e2e/library-reader/main.tsx and
 * PageEditor.test.tsx. After a mouse click on a button, drops its keyboard
 * focus a frame later, so a stray Space or Enter doesn't press it again.
 * Keyboard use, Tab then Enter or Space, keeps focus, since no mouseup comes
 * with it, and a button inside an element that carries KEEPS_CLICK_FOCUS
 * keeps focus too. Answers the call that stops it. App.jsx keeps its own
 * effect, so a change to one belongs in the other.
 */
export function blurButtonsAfterMouseClick(doc: Document = document): () => void {
  const onMouseUp = (event: MouseEvent) => {
    const button = event.target instanceof Element ? event.target.closest<HTMLElement>('button, [role="button"]') : null;
    if (!button || button.matches('input, textarea, select, [contenteditable="true"]')) return;
    if (button.closest(`[${KEEPS_CLICK_FOCUS}]`)) return;
    requestAnimationFrame(() => button.blur());
  };
  doc.addEventListener('mouseup', onMouseUp, true);
  return () => doc.removeEventListener('mouseup', onMouseUp, true);
}
