import { createEvent, fireEvent, render, screen } from '@testing-library/react';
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
      <div className="xterm-accessibility"><div role="list"><div role="listitem" tabIndex={-1}>$ npm test</div></div></div>
    </div>
  </>;
}

const terminalFocused = vi.fn(async () => {});
const search = () => screen.getByRole('textbox', { name: 'Search' });
const shell = () => screen.getByRole('textbox', { name: 'Shell' });
/* Whether the press reaches the app menu, which takes what no one prevented. */
const reachesMenu = (target: Element, init: KeyboardEventInit) => {
  const press = createEvent.keyDown(target, init);
  /* happy-dom reads AltGraph from altKey, which AltGr leaves false. */
  if (init.modifierAltGraph) vi.spyOn(press as KeyboardEvent, 'getModifierState').mockImplementation(name => name === 'AltGraph');
  return fireEvent(target, press);
};
/* A letter's press on a US keyboard. */
const letter = (key: string): KeyboardEventInit => ({ key, code: `Key${key.toUpperCase()}`, keyCode: key.toUpperCase().charCodeAt(0) });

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
        expect(reachesMenu(target, { ...letter(key), ctrlKey: true }), key).toBe(false);
      }
    }
    expect(reachesMenu(shell(), { key: 'ц', code: 'KeyW', keyCode: 87, ctrlKey: true })).toBe(false);
    /* The terminal sees each key first. */
    expect(seen).toHaveBeenCalledTimes(keys.length + 1);
  });

  it.each([
    ['US', { key: 'c', code: 'KeyC' }], ['Dvorak', { key: 'c', code: 'KeyI' }], ['Russian', { key: 'с', code: 'KeyC' }],
  ])('leaves the browser its copy on Ctrl+C in the screen reader list alone, on a %s keyboard', (_, c) => {
    render(<Window />);
    expect(reachesMenu(screen.getByRole('listitem'), { ...c, keyCode: 67, ctrlKey: true })).toBe(true);
    expect(reachesMenu(shell(), { ...c, keyCode: 67, ctrlKey: true })).toBe(false);
  });

  it('leaves the menu the keys no terminal owns: zoom, Shift chords, AltGr and keys pressed elsewhere', () => {
    render(<Window />);
    for (const init of [{ key: '-', code: 'Minus' }, { key: '=', code: 'Equal' }, { key: '0', code: 'Digit0' }, { ...letter('R'), shiftKey: true },
      { key: '@', code: 'KeyQ', keyCode: 81, altKey: true }, { key: '@', code: 'KeyQ', keyCode: 81, modifierAltGraph: true },
      { key: ';', code: 'KeyZ', keyCode: 186 }]) {
      expect(reachesMenu(shell(), { ctrlKey: true, ...init }), init.key).toBe(true);
    }
    expect(reachesMenu(shell(), letter('w'))).toBe(true);
    expect(reachesMenu(search(), { ...letter('w'), ctrlKey: true })).toBe(true);
  });

  it.each([[true, false], [false, true]])('with the window buttons over the page: %s, F10 in a terminal reaches the menu: %s', (overlay, reaches) => {
    vi.spyOn(host, 'hasWindowButtonOverlay').mockReturnValue(overlay);
    render(<Window />);
    const f10 = { key: 'F10', code: 'F10', keyCode: 121 };
    expect(reachesMenu(shell(), f10)).toBe(reaches);
    expect(reachesMenu(screen.getByRole('listitem'), f10)).toBe(reaches);
    expect(reachesMenu(search(), f10)).toBe(true);
    expect(reachesMenu(shell(), { ...f10, shiftKey: true })).toBe(true);
  });

  it('still keeps the chords from the menu in a shell that takes no focus reports', () => {
    bridge.terminalFocused = undefined;
    render(<Window />);
    shell().focus();
    expect(reachesMenu(shell(), { ...letter('w'), ctrlKey: true })).toBe(false);
  });
});

it('changes nothing on a Mac', () => {
  vi.mocked(host.isMac).mockReturnValue(true);
  render(<Window />);
  shell().focus();
  expect(terminalFocused).not.toHaveBeenCalled();
  for (const held of [{ ctrlKey: true }, { metaKey: true }]) expect(reachesMenu(shell(), { ...letter('w'), ...held })).toBe(true);
});
