/*
 * A right-click on text selected in an agent's Terminal, read before the
 * terminal takes it: a press of that button would drop the selection, or
 * reach the agent's program as a mouse press.
 */
import type { Terminal } from '@xterm/xterm';

export interface TerminalMenuAt {
  text: string;
  /* The selected lines' box and the pointer, in the window. */
  selection: DOMRect;
  pointer: DOMRect;
}

function selectionRect(term: Terminal, root: HTMLElement): DOMRect | null {
  const at = term.getSelectionPosition();
  const screen = root.querySelector('.xterm-screen')?.getBoundingClientRect();
  if (!at || !screen) return null;
  const top = term.buffer.active.viewportY;
  const row = (line: number) => screen.top + Math.max(0, Math.min(line - top, term.rows)) * (screen.height / term.rows);
  const left = at.start.y === at.end.y ? at.start.x * (screen.width / term.cols) : 0;
  return new DOMRect(screen.left + left, row(at.start.y), screen.width - left, row(at.end.y + 1) - row(at.start.y));
}

/* Calls `open` for a right-click on a selection while `offered`. Returns its cleanup. */
export function watchTerminalMenu(term: Terminal, root: HTMLElement, { mac, offered, open }: {
  mac: boolean;
  offered: () => boolean;
  open: (at: TerminalMenuAt) => void;
}): () => void {
  const takes = () => offered() && term.hasSelection() && term.getSelection().trim() !== '';
  const press = (event: MouseEvent) => {
    if ((event.button === 2 || (mac && event.button === 0 && event.ctrlKey)) && takes()) event.stopPropagation();
  };
  const menu = (event: MouseEvent) => {
    if (!takes()) return;
    const selection = selectionRect(term, root);
    if (!selection) return;
    /* Keeps desktop main's own menu from opening too. */
    event.preventDefault();
    event.stopPropagation();
    open({ text: term.getSelection().trim(), selection, pointer: new DOMRect(event.clientX, event.clientY, 0, 0) });
  };
  const presses = ['mousedown', 'mouseup'] as const;
  for (const kind of presses) root.addEventListener(kind, press, true);
  root.addEventListener('contextmenu', menu, true);
  return () => {
    for (const kind of presses) root.removeEventListener(kind, press, true);
    root.removeEventListener('contextmenu', menu, true);
  };
}
