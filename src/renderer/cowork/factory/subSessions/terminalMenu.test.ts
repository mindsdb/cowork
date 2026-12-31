import type { Terminal } from '@xterm/xterm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { watchTerminalMenu } from './terminalMenu';

afterEach(() => { document.body.replaceChildren(); });

function terminal({ text = 'store closed', offered = true, mac = true } = {}) {
  const root = document.createElement('div');
  const screen = root.appendChild(document.createElement('div'));
  screen.className = 'xterm-screen';
  screen.getBoundingClientRect = () => new DOMRect(100, 200, 800, 240);
  document.body.append(root);
  const reached = vi.fn();
  for (const kind of ['mousedown', 'mouseup', 'contextmenu']) screen.addEventListener(kind, reached);
  const term = { cols: 80, rows: 24, hasSelection: () => text !== '', getSelection: () => text, buffer: { active: { viewportY: 50 } },
    getSelectionPosition: () => ({ start: { x: 10, y: 53 }, end: { x: 22, y: 53 } }) } as unknown as Terminal;
  const open = vi.fn();
  const stop = watchTerminalMenu(term, root, { mac, offered: () => offered, open });
  const send = (kind: string, init: MouseEventInit = {}) => {
    const event = new MouseEvent(kind, { bubbles: true, cancelable: true, clientX: 300, clientY: 240, ...init });
    screen.dispatchEvent(event);
    return event;
  };
  return { open, reached, send, stop };
}

describe('a right-click in the Terminal', () => {
  it('opens on the selection, at its line, and keeps the press from the program', () => {
    const { open, reached, send } = terminal();
    send('mousedown', { button: 2 });
    expect(send('contextmenu', { button: 2 }).defaultPrevented).toBe(true);
    expect(reached).not.toHaveBeenCalled();
    const [{ text, selection, pointer }] = open.mock.calls[0];
    expect(text).toBe('store closed');
    expect([selection.left, selection.top, selection.height]).toEqual([200, 230, 10]);
    expect([pointer.x, pointer.y]).toEqual([300, 240]);
  });

  it.each([['with nothing selected', { text: '' }], ['where the agent takes no session', { offered: false }]])('leaves it to the terminal %s', (_name, given) => {
    const { open, reached, send } = terminal(given);
    send('mousedown', { button: 2 });
    expect(send('contextmenu', { button: 2 }).defaultPrevented).toBe(false);
    expect(reached).toHaveBeenCalledTimes(2);
    expect(open).not.toHaveBeenCalled();
  });

  it('keeps Ctrl and a click from the program on a Mac alone, and stops with its view', () => {
    const mac = terminal();
    mac.send('mousedown', { button: 0, ctrlKey: true });
    expect(mac.reached).not.toHaveBeenCalled();
    mac.send('mousedown', { button: 0 });
    expect(mac.reached).toHaveBeenCalledOnce();
    mac.stop();
    mac.send('contextmenu');
    expect(mac.open).not.toHaveBeenCalled();
    const other = terminal({ mac: false });
    other.send('mousedown', { button: 0, ctrlKey: true });
    expect(other.reached).toHaveBeenCalledOnce();
  });
});
