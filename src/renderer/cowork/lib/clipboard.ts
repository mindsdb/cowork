// Copy-to-clipboard helper with a robust fallback chain.
//
// `navigator.clipboard.writeText()` is the modern API but requires a
// secure context AND user activation — both technically true in
// Electron, but in practice the renderer's effective origin (file://
// / app:// in some configs) makes it return "Document is not focused"
// or fail silently. The legacy `document.execCommand('copy')` always
// works inside Electron because it doesn't require any permissions
// gate. We try modern first, fall back on any failure.
//
// Returns true on success, false if both paths failed.

export async function copyText(value: unknown): Promise<boolean> {
  if (value == null) return false;
  const text = String(value);
  if (!text) return false;

  // Path 1 — modern Clipboard API.
  try {
    if (typeof navigator !== 'undefined'
        && navigator.clipboard
        && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through
  }

  /* Path 2 — execCommand via a hidden textarea. Has to be in the DOM
     and focused for the browser to consider this a user-initiated copy.
     It goes beside the focused element, and focus goes back there after:
     a Copy button in a popover keeps its focus, and the focus never leaves
     the popover, which would stop Tab from reaching the popover's buttons. */
  try {
    if (typeof document === 'undefined') return false;
    const ta = document.createElement('textarea');
    ta.value = text;
    // Off-screen but selectable; readonly avoids virtual keyboard pop.
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.left = '0';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    const focused = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement
      : null;
    if (focused?.parentNode) focused.parentNode.insertBefore(ta, focused.nextSibling);
    else document.body.appendChild(ta);
    const sel = document.getSelection();
    const prevRange = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
    ta.focus({ preventScroll: true });
    ta.select();
    ta.setSelectionRange(0, text.length);
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    focused?.focus({ preventScroll: true });
    // Restore the user's prior selection so we don't disturb anything.
    if (prevRange && sel) {
      try { sel.removeAllRanges(); sel.addRange(prevRange); } catch {}
    }
    return ok;
  } catch {
    return false;
  }
}

// Put `text` as text/plain and `html` as text/html on the clipboard, so a
// paste keeps formatting where the target takes HTML. Same fallback chain as
// copyText: the Clipboard API first, then execCommand('copy'), whose `copy`
// event a one-off listener fills (it fires with no selection too). Text alone
// is the last resort. Returns true when either path wrote.
export async function copyRich({ text, html }: { text: string; html: string }): Promise<boolean> {
  if (!text) return false;
  try {
    if (typeof ClipboardItem === 'function' && typeof navigator !== 'undefined' && navigator.clipboard?.write) {
      await navigator.clipboard.write([new ClipboardItem({
        'text/plain': new Blob([text], { type: 'text/plain' }),
        'text/html': new Blob([html], { type: 'text/html' }),
      })]);
      return true;
    }
  } catch {
    // fall through
  }
  if (typeof document !== 'undefined') {
    let wrote = false;
    const fill = (e: ClipboardEvent) => {
      if (!e.clipboardData) return;
      e.preventDefault();
      // Before any page `copy` handler, which would put the selection back.
      e.stopImmediatePropagation();
      e.clipboardData.setData('text/plain', text);
      e.clipboardData.setData('text/html', html);
      wrote = true;
    };
    window.addEventListener('copy', fill, true);
    try {
      document.execCommand('copy');
    } catch {
      // fall through
    } finally {
      window.removeEventListener('copy', fill, true);
    }
    if (wrote) return true;
  }
  return copyText(text);
}

// A selection that runs to the end of a block — a triple-click, or a drag
// past the last word — ends at the start of whatever block follows, and
// Chromium serializes every block boundary it crossed as a trailing newline.
// Copying a message should copy the message, so this `copy` handler drops
// that trailing whitespace. A selection without any leaves the default copy.
export function trimCopiedSelection(event: {
  preventDefault(): void;
  clipboardData: DataTransfer | null;
  currentTarget: EventTarget | null;
}): void {
  const selection = typeof window !== 'undefined' ? window.getSelection() : null;
  if (!selection || selection.isCollapsed || !event?.clipboardData) return;
  const text = selection.toString();
  const trimmed = text.replace(/\s+$/, '');
  if (!trimmed || trimmed === text) return;
  event.preventDefault();
  event.clipboardData.setData('text/plain', trimmed);
  // Keep the rich copy so a paste into a doc still gets lists and emphasis.
  const holder = document.createElement('div');
  for (let i = 0; i < selection.rangeCount; i += 1) {
    holder.appendChild(cloneRangeInContext(selection.getRangeAt(i), event.currentTarget));
  }
  event.clipboardData.setData('text/html', holder.innerHTML);
}

// `cloneContents()` leaves out the range's common ancestor, so a selection
// inside one <strong> loses the bold, and one spanning <li>s loses its <ul>.
// Re-wrap the fragment in shallow clones of each ancestor up to `boundary`,
// skipping the layout divs and spans and dropping the app's own styling.
function cloneRangeInContext(range: Range, boundary: EventTarget | null): Node {
  let content: Node = range.cloneContents();
  let node: Node | null = range.commonAncestorContainer;
  if (node.nodeType !== Node.ELEMENT_NODE) node = node.parentNode;
  const root = boundary instanceof Node ? boundary : null;
  // Inside `root`, every ancestor is an element.
  while (node instanceof Element && node !== root && root?.contains(node)) {
    if (node.tagName !== 'DIV' && node.tagName !== 'SPAN') {
      const wrapper = node.cloneNode(false) as Element;
      ['class', 'style', 'id'].forEach((name) => wrapper.removeAttribute(name));
      wrapper.appendChild(content);
      content = wrapper;
    }
    node = node.parentNode;
  }
  return content;
}
