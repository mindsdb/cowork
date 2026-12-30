import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const bridge = vi.hoisted(() => ({ terminalFocused: vi.fn(async () => {}) as undefined | ((focused: boolean) => Promise<void>) }));
vi.mock('../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../platform/host')>(), factoryWorkspace: bridge,
}));

import { host } from '../../platform/host';
import { useTerminalKeys } from './useTerminalKeys';

/* A terminal as xterm draws it, with the list it draws for a screen reader. */
function Window() {
  useTerminalKeys();
  return <>
    <input aria-label="Search" />
    <div className="xterm">
      <textarea aria-label="Shell" />
      <div role="list"><div role="listitem" tabIndex={-1}>$ npm test</div></div>
    </div>
  </>;
}

const terminalFocused = vi.fn(async () => {});
const search = () => screen.getByRole('textbox', { name: 'Search' });
const shell = () => screen.getByRole('textbox', { name: 'Shell' });
/* Whether the press reaches the app menu, which takes what no one prevented. */
const reachesMenu = (target: Element, init: KeyboardEventInit) => fireEvent.keyDown(target, init);

beforeEach(() => {
  vi.spyOn(host, 'isMac').mockReturnValue(false);
  bridge.terminalFocused = terminalFocused.mockClear();
});
afterEach(() => { vi.restoreAllMocks(); });

describe('off a Mac', () => {
  it('tells desktop main each time a terminal takes focus and loses it, and that none has it once the window goes', () => {
    const view = render(<Window />);
    search().focus();
    expect(terminalFocused).not.toHaveBeenCalled();
    shell().focus();
    screen.getByRole('listitem').focus();
    expect(terminalFocused.mock.calls).toEqual([[true]]);
    search().focus();
    expect(terminalFocused.mock.calls).toEqual([[true], [false]]);
    shell().focus();
    view.unmount();
    expect(terminalFocused.mock.calls).toEqual([[true], [false], [true], [false]]);
  });

  it('follows a terminal that takes focus from nothing and loses it to nothing', () => {
    render(<Window />);
    shell().focus();
    expect(terminalFocused.mock.calls).toEqual([[true]]);
    shell().blur();
    expect(terminalFocused.mock.calls).toEqual([[true], [false]]);
  });

  it('keeps every letter chord xterm left alone from the menu, in its input and in its screen reader list', () => {
    render(<Window />);
    const seen = vi.fn();
    shell().addEventListener('keydown', seen);
    /* Close, Quit, Reload, Minimize, paste and undo. */
    const keys = ['w', 'q', 'r', 'm', 'v', 'z'];
    for (const key of keys) {
      for (const target of [shell(), screen.getByRole('listitem')]) {
        expect(reachesMenu(target, { key, code: `Key${key.toUpperCase()}`, ctrlKey: true }), key).toBe(false);
      }
    }
    expect(reachesMenu(shell(), { key: 'ц', code: 'KeyW', ctrlKey: true })).toBe(false);
    /* The terminal sees each key first. */
    expect(seen).toHaveBeenCalledTimes(keys.length + 1);
  });

  it('leaves the menu the keys no terminal owns: zoom, Shift chords, AltGr and keys pressed elsewhere', () => {
    render(<Window />);
    for (const init of [{ key: '-', code: 'Minus' }, { key: '=', code: 'Equal' }, { key: '0', code: 'Digit0' }, { key: 'R', code: 'KeyR', shiftKey: true },
      { key: '@', code: 'KeyQ', altKey: true }]) {
      expect(reachesMenu(shell(), { ctrlKey: true, ...init }), init.key).toBe(true);
    }
    expect(reachesMenu(shell(), { key: 'w', code: 'KeyW' })).toBe(true);
    expect(reachesMenu(search(), { key: 'w', code: 'KeyW', ctrlKey: true })).toBe(true);
  });

  it('still keeps the chords from the menu in a shell that takes no focus reports', () => {
    bridge.terminalFocused = undefined;
    render(<Window />);
    shell().focus();
    expect(reachesMenu(shell(), { key: 'w', code: 'KeyW', ctrlKey: true })).toBe(false);
  });
});

it('changes nothing on a Mac', () => {
  vi.mocked(host.isMac).mockReturnValue(true);
  render(<Window />);
  shell().focus();
  expect(terminalFocused).not.toHaveBeenCalled();
  for (const held of [{ ctrlKey: true }, { metaKey: true }]) expect(reachesMenu(shell(), { key: 'w', code: 'KeyW', ...held })).toBe(true);
});
