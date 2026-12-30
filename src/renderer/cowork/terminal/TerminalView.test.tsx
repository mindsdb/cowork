import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ILinkHandler } from '@xterm/xterm';
import type { TerminalChunk, TerminalPage } from '../../../shared/factory-launch';

type KeyHandler = (event: KeyboardEvent) => boolean;

const xterm = vi.hoisted(() => ({
  written: [] as string[],
  /* Each write's data and each resize, in order. */
  drawn: [] as string[],
  options: {} as Record<string, unknown>,
  /* The class's localizable strings, which the view sets before it builds a
     terminal. */
  strings: { promptLabel: '', tooMuchOutput: '' },
  /* The last terminal's key handler and data handler. */
  keyHandler: null as ((event: KeyboardEvent) => boolean) | null,
  onData: null as ((data: string) => void) | null,
  focus: vi.fn(),
  blur: vi.fn(),
  selection: '',
  /* The columns the fit addon measures. */
  fitCols: 80,
  failToOpen: false,
  /* Holds each write's callback in `held` until the test calls it. */
  holdWrites: false,
  held: [] as Array<() => void>,
  /* The click handler the last web-links addon was built with. */
  webLink: null as ((event: MouseEvent, uri: string) => void) | null,
}));

const { KEY_DATA, CURSOR_QUERY, CURSOR_ANSWER, WHEEL_DOWN, MOVE_REPORT } = vi.hoisted(() => ({
  /* What xterm sends the process for a key its handler lets through. */
  KEY_DATA: { Escape: '\x1b', Tab: '\t', Enter: '\r' } as Record<string, string>,
  /* A cursor position query, and xterm's answer to it. */
  CURSOR_QUERY: '\x1b[6n',
  CURSOR_ANSWER: '\x1b[1;1R',
  /* What xterm sends a program in the alternate buffer for a wheel down,
     and its SGR report of a mouse move with no button held. */
  WHEEL_DOWN: '\x1b[B',
  MOVE_REPORT: '\x1b[<35;1;1M',
}));

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    static strings = xterm.strings;
    cols = 80;
    rows = 24;
    options: Record<string, unknown>;
    textarea: HTMLTextAreaElement | undefined;
    keyHandler: KeyHandler | null = null;
    dataHandler: ((data: string) => void) | null = null;
    /* Like xterm, it sends nothing for the key after a lone AltGr. */
    dropsNextKey = false;
    constructor(options: Record<string, unknown>) {
      if (xterm.failToOpen) throw new Error('xterm failed to load');
      this.options = { ...options };
      xterm.options = this.options;
    }
    loadAddon(addon: { term?: unknown }) { addon.term = this; }
    /* Like xterm, it reads keys in a textarea inside the container, and a
       key its handler lets through reaches onData. */
    open(container: HTMLElement) {
      const textarea = document.createElement('textarea');
      container.appendChild(textarea);
      this.textarea = textarea;
      textarea.addEventListener('keydown', (event) => {
        if (!this.keyHandler?.(event)) return;
        const dropped = this.dropsNextKey;
        this.dropsNextKey = event.key === 'AltGraph';
        if (dropped) return;
        const data = KEY_DATA[event.key] ?? (event.key.length === 1 ? event.key : '');
        if (data) this.dataHandler?.(data);
      });
      /* Like xterm over a program in the alternate buffer, a wheel sends
         arrow keys through onData, and the wheel stops there. Like xterm
         with mouse reporting on, a mouse move sends a report. */
      textarea.addEventListener('wheel', (event) => {
        this.dataHandler?.(WHEEL_DOWN);
        event.stopPropagation();
      });
      textarea.addEventListener('mousemove', () => { this.dataHandler?.(MOVE_REPORT); });
    }
    focus() { xterm.focus(); }
    blur() { xterm.blur(); }
    attachCustomKeyEventHandler(handler: KeyHandler) {
      this.keyHandler = handler;
      xterm.keyHandler = handler;
    }
    onData(handler: (data: string) => void) {
      this.dataHandler = handler;
      xterm.onData = handler;
    }
    input(data: string) { this.dataHandler?.(data); }
    hasSelection() { return xterm.selection !== ''; }
    getSelection() { return xterm.selection; }
    /* Like xterm, it parses a write later, answers a cursor position query
       through onData while it parses, then calls the write's callback. */
    write(data: string, callback?: () => void) {
      xterm.written.push(data);
      xterm.drawn.push(data);
      if (xterm.holdWrites) {
        if (callback) xterm.held.push(callback);
        return;
      }
      queueMicrotask(() => {
        if (data.includes(CURSOR_QUERY)) this.dataHandler?.(CURSOR_ANSWER);
        callback?.();
      });
    }
    resize(cols: number, rows: number) {
      this.cols = cols;
      this.rows = rows;
      xterm.drawn.push(`resize ${cols}x${rows}`);
    }
    reset() { xterm.drawn.push('reset'); }
    dispose() {}
  },
}));
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    term: { cols: number } | undefined;
    fit() { if (this.term) this.term.cols = xterm.fitCols; }
  },
}));
vi.mock('@xterm/addon-web-links', () => ({
  WebLinksAddon: class {
    constructor(handler: (event: MouseEvent, uri: string) => void) { xterm.webLink = handler; }
  },
}));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));

import { host } from '../../platform/host';
import { terminalKeyAction, TerminalView, type TerminalSource } from './TerminalView';
import { PROMPT_ICON_FONTS } from './terminalFont';

function page(items: TerminalChunk[], nextSeq: number): TerminalPage {
  return { items, firstSeq: items[0]?.seq ?? nextSeq, nextSeq, status: 'running', exitCode: null };
}

function source(initial: TerminalPage) {
  const listeners = new Set<(chunk: TerminalChunk) => void>();
  return {
    listeners,
    page: vi.fn(async () => initial),
    subscribe: vi.fn((listener: (chunk: TerminalChunk) => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    }),
    write: vi.fn(),
    resize: vi.fn(),
  } satisfies TerminalSource & { listeners: Set<(chunk: TerminalChunk) => void> };
}

function key(init: Partial<KeyboardEvent> & { key: string }): KeyboardEvent {
  return { type: 'keydown', code: '', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...init } as unknown as KeyboardEvent;
}

/* Presses a key in the terminal's textarea, as the browser does. */
function press(view: { container: HTMLElement }, init: KeyboardEventInit & { key: string }): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  /* happy-dom reads AltGraph from altKey, which AltGr leaves false. */
  if (init.modifierAltGraph) vi.spyOn(event, 'getModifierState').mockImplementation(name => name === 'AltGraph');
  view.container.querySelector('.screen textarea')!.dispatchEvent(event);
  return event;
}

/* Focus moves into the terminal from `from`, or from no element when null. */
function focusInto(view: { container: HTMLElement }, from: HTMLElement | null) {
  const textarea = view.container.querySelector<HTMLTextAreaElement>('.screen textarea')!;
  from?.focus();
  textarea.dispatchEvent(new FocusEvent('focusin', { bubbles: true, relatedTarget: from }));
  textarea.focus();
}

/* Mounts two views of one process, as both panes of the split show an
   agent: the left one sizes the process, and the right one neither sizes it
   nor takes focus. The right view mounts once the left has opened, since two
   views that load xterm in the same tick can get the real module past the
   mock. */
async function renderSplit(terminal: TerminalSource) {
  const left = <TerminalView key="left" source={terminal} label="left" className="screen left" processKey="agent" />;
  const right = <TerminalView key="right" source={terminal} label="right" className="screen right" processKey="agent" focusOnReady={false} sizesProcess={false} />;
  const view = render(<>{left}</>);
  await waitFor(() => expect(view.container.querySelectorAll('.screen:not([inert]) textarea')).toHaveLength(1));
  view.rerender(<>{left}{right}</>);
  await waitFor(() => expect(view.container.querySelectorAll('.screen:not([inert]) textarea')).toHaveLength(2));
  return { view, right };
}

beforeEach(() => {
  /* The keys below are a Mac's, unless a test says otherwise. */
  vi.spyOn(host, 'isMac').mockReturnValue(true);
  xterm.written = [];
  xterm.drawn = [];
  xterm.strings.promptLabel = '';
  xterm.strings.tooMuchOutput = '';
  xterm.keyHandler = null;
  xterm.onData = null;
  xterm.focus.mockClear();
  xterm.blur.mockClear();
  xterm.selection = '';
  xterm.fitCols = 80;
  xterm.failToOpen = false;
  xterm.holdWrites = false;
  xterm.held = [];
  xterm.webLink = null;
});

describe('terminalKeyAction, both ways', () => {
  /* Keys from macOS Terminal and xterm.js's own bindings: the chords that
     must reach the window, and the keys the shell must keep. */
  it.each([
    ['Cmd+K opens search', { key: 'k', metaKey: true }, false, 'window'],
    ['Cmd+T opens a tab', { key: 't', metaKey: true }, false, 'window'],
    ['Cmd+J hides the panel', { key: 'j', metaKey: true }, false, 'window'],
    ['Cmd+B hides the side bar', { key: 'b', metaKey: true }, false, 'window'],
    ['Cmd+N starts work', { key: 'n', metaKey: true }, false, 'window'],
    ['Cmd+V pastes through the browser', { key: 'v', metaKey: true }, false, 'window'],
    ['Cmd+C with nothing selected', { key: 'c', metaKey: true }, false, 'window'],
    ['Cmd+Esc leaves', { key: 'Escape', metaKey: true }, false, 'leave'],
    ['Cmd+C copies a selection', { key: 'c', metaKey: true }, true, 'copy'],
    ['Ctrl+C interrupts even with a selection', { key: 'C', ctrlKey: true }, true, 'terminal'],
  ] as const)('%s', (_name, init, selection, expected) => {
    expect(terminalKeyAction(key(init), selection)).toBe(expected);
  });

  it.each([
    ['Tab completes', { key: 'Tab' }],
    ['Esc reaches the shell', { key: 'Escape' }],
    ['Ctrl+C interrupts', { key: 'c', ctrlKey: true }],
    ['Ctrl+R searches history', { key: 'r', ctrlKey: true }],
    ['Ctrl+D ends input', { key: 'd', ctrlKey: true }],
    ['Cmd+A selects all in the terminal', { key: 'a', metaKey: true }],
    ['a letter', { key: 'x' }],
    ['Shift+Tab', { key: 'Tab', shiftKey: true }],
    ['Option+B moves a word', { key: 'b', altKey: true }],
    ['Enter', { key: 'Enter' }],
  ] as const)('%s stays in the terminal', (_name, init) => {
    expect(terminalKeyAction(key(init), false)).toBe('terminal');
  });

  it.each([
    ['Ctrl+Shift+C copies a selection', { key: 'C', ctrlKey: true, shiftKey: true }, true, 'copy'],
    ['Ctrl+Shift+C with nothing selected', { key: 'C', ctrlKey: true, shiftKey: true }, false, 'terminal'],
    ['Ctrl+C interrupts even with a selection', { key: 'c', ctrlKey: true }, true, 'terminal'],
    ['Ctrl+Shift+Esc leaves', { key: 'Escape', ctrlKey: true, shiftKey: true }, false, 'leave'],
    ['Esc reaches the shell', { key: 'Escape' }, false, 'terminal'],
    ['Ctrl+Esc reaches the shell', { key: 'Escape', ctrlKey: true }, false, 'terminal'],
    ['Ctrl+Alt+Shift+C, which AltGr types', { key: 'C', ctrlKey: true, altKey: true, shiftKey: true }, true, 'terminal'],
    ['Ctrl+` hides the panel', { key: '`', code: 'Backquote', ctrlKey: true }, false, 'window'],
    ['Ctrl+Shift+` opens a tab', { key: '~', code: 'Backquote', ctrlKey: true, shiftKey: true }, false, 'window'],
    ['a backtick', { key: '`', code: 'Backquote' }, false, 'terminal'],
    ['Ctrl+W deletes a word', { key: 'w', ctrlKey: true }, false, 'terminal'],
    ['Ctrl+J is a line break', { key: 'j', ctrlKey: true }, false, 'terminal'],
    ['Ctrl+T reaches the shell', { key: 't', ctrlKey: true }, false, 'terminal'],
    ['Ctrl+Shift+C on a Russian keyboard copies', { key: 'С', code: 'KeyC', ctrlKey: true, shiftKey: true }, true, 'copy'],
    ['Ctrl+Shift+C on Dvorak, where C is elsewhere, copies', { key: 'C', code: 'KeyI', ctrlKey: true, shiftKey: true }, true, 'copy'],
    ["Ctrl+Shift with the key at C's place on Dvorak", { key: 'J', code: 'KeyC', ctrlKey: true, shiftKey: true }, true, 'terminal'],
  ] as const)('off a Mac: %s', (_name, init, selection, expected) => {
    expect(terminalKeyAction(key(init), selection, false)).toBe(expected);
  });

  it('keeps the Ctrl keys of other computers for the process on a Mac', () => {
    expect(terminalKeyAction(key({ key: 'C', ctrlKey: true, shiftKey: true }), true, true)).toBe('terminal');
    expect(terminalKeyAction(key({ key: 'Escape', ctrlKey: true, shiftKey: true }), false, true)).toBe('terminal');
    expect(terminalKeyAction(key({ key: '`', code: 'Backquote', ctrlKey: true }), false, true)).toBe('terminal');
  });
});

describe('TerminalView', () => {
  it('opens a URL in the output and a printed hyperlink in the browser on a click, and a file: link nowhere', async () => {
    const openExternal = vi.spyOn(host, 'openExternal').mockResolvedValue(undefined);
    try {
      render(<TerminalView source={source(page([], 0))} label="zsh · cowork" className="screen" />);
      await waitFor(() => expect(xterm.webLink).not.toBeNull());
      const click = new MouseEvent('click');
      const range = { start: { x: 1, y: 1 }, end: { x: 1, y: 1 } };
      const hyperlink = xterm.options.linkHandler as ILinkHandler;
      xterm.webLink!(click, 'https://github.com/mindsdb/cowork/pull/1');
      hyperlink.activate(click, 'https://github.com/mindsdb/cowork/pull/2', range);
      xterm.webLink!(click, 'file:///etc/passwd');
      hyperlink.activate(click, 'file:///etc/passwd', range);
      expect(openExternal.mock.calls).toEqual([['https://github.com/mindsdb/cowork/pull/1'], ['https://github.com/mindsdb/cowork/pull/2']]);
    } finally {
      openExternal.mockRestore();
    }
  });

  it('draws the preface, the buffered page, then what arrived meanwhile past its last seq', async () => {
    const terminal = source(page([], 0));
    terminal.page.mockImplementation(async () => {
      for (const listener of terminal.listeners) listener({ seq: 2, data: 'b' });
      return page([{ seq: 1, data: 'a' }, { seq: 2, data: 'b' }], 2);
    });
    render(<TerminalView source={terminal} label="zsh · cowork" className="screen" preface="New shell in ~/cowork." />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    act(() => { for (const listener of terminal.listeners) listener({ seq: 3, data: 'c' }); });
    expect(xterm.written).toEqual(['\x1b[2mNew shell in ~/cowork.\x1b[0m\r\n', 'a', 'b', 'c']);
  });

  it("draws once a chunk past the page's last seq that arrived while the page was read", async () => {
    const terminal = source(page([], 0));
    terminal.page.mockImplementation(async () => {
      for (const listener of terminal.listeners) listener({ seq: 3, data: 'c' });
      return page([{ seq: 1, data: 'a' }, { seq: 2, data: 'b' }], 2);
    });
    render(<TerminalView source={terminal} label="zsh" className="screen" />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    act(() => { for (const listener of terminal.listeners) listener({ seq: 4, data: 'd' }); });
    expect(xterm.written).toEqual(['a', 'b', 'c', 'd']);
  });

  it('returns focus on Cmd+Esc to the element that had it, and the process gets no keystroke', async () => {
    const terminal = source(page([], 0));
    const view = render(<div><button type="button">Work items</button><TerminalView source={terminal} label="zsh" className="screen" /></div>);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    const before = view.getByRole('button', { name: 'Work items' });
    focusInto(view, before);

    const event = press(view, { key: 'Escape', metaKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(before);
    expect(terminal.write).not.toHaveBeenCalled();
    /* The mock passes a key the handler lets through to the process. */
    press(view, { key: 'Escape' });
    expect(terminal.write).toHaveBeenCalledWith('\x1b');
  });

  it('off a Mac, copies a selection on Ctrl+Shift+C and returns focus on Ctrl+Shift+Esc, with no keystroke to the process', async () => {
    vi.mocked(host.isMac).mockReturnValue(false);
    const writeText = vi.fn(async () => {});
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    try {
      const terminal = source(page([], 0));
      const view = render(<div><button type="button">Work items</button><TerminalView source={terminal} label="zsh" className="screen" /></div>);
      await waitFor(() => expect(xterm.onData).not.toBeNull());
      const before = view.getByRole('button', { name: 'Work items' });
      focusInto(view, before);
      xterm.selection = 'npm test';
      press(view, { key: 'C', ctrlKey: true, shiftKey: true });
      expect(writeText).toHaveBeenCalledExactlyOnceWith('npm test');
      expect(press(view, { key: 'Escape', ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(before);
      expect(terminal.write).not.toHaveBeenCalled();
    } finally {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('off a Mac, sends the Ctrl chord xterm drops after a lone AltGr, once, and leaves a character it waits for to xterm', async () => {
    vi.mocked(host.isMac).mockReturnValue(false);
    const terminal = source(page([], 0));
    const view = render(<TerminalView source={terminal} label="zsh" className="screen factory-agent__terminal" />);
    await waitFor(() => expect(view.container.querySelector('.screen:not([inert]) textarea')).not.toBeNull());
    press(view, { key: 'AltGraph', code: 'AltRight' });
    expect(press(view, { key: 'w', code: 'KeyW', keyCode: 87, ctrlKey: true }).defaultPrevented).toBe(true);
    expect(terminal.write.mock.calls).toEqual([['\x17']]);
    press(view, { key: 'AltGraph', code: 'AltRight' });
    press(view, { key: 'ц', code: 'KeyW', keyCode: 87, ctrlKey: true });
    expect(terminal.write.mock.calls).toEqual([['\x17'], ['\x17']]);

    press(view, { key: 'AltGraph', code: 'AltRight' });
    expect(press(view, { key: '@', code: 'KeyQ', keyCode: 81 }).defaultPrevented).toBe(false);
    press(view, { key: 'AltGraph', code: 'AltRight' });
    press(view, { key: 'C', code: 'KeyC', keyCode: 67, ctrlKey: true, shiftKey: true });
    expect(terminal.write).toHaveBeenCalledTimes(2);

    /* On a Mac Ctrl+W stays xterm's alone. */
    vi.mocked(host.isMac).mockReturnValue(true);
    press(view, { key: 'AltGraph', code: 'AltRight' });
    expect(press(view, { key: 'w', code: 'KeyW', keyCode: 87, ctrlKey: true }).defaultPrevented).toBe(false);
    expect(terminal.write).toHaveBeenCalledTimes(2);
  });

  /* xterm sends nothing for a Ctrl chord whose keyCode is no letter's, nor for
     the key after AltGr. The keyCodes are Chromium's on Linux. */
  it.each([
    ['Ctrl+; on Dvorak', { key: ';', code: 'KeyZ', keyCode: 186 }],
    ["Ctrl+' on Dvorak", { key: "'", code: 'KeyQ', keyCode: 222 }],
    ['Ctrl+; on Colemak', { key: ';', code: 'KeyP', keyCode: 186 }],
    ['Ctrl+. on bepo', { key: '.', code: 'KeyV', keyCode: 190 }],
    ['Ctrl+@ on German, typed with AltGr', { key: '@', code: 'KeyQ', keyCode: 81, modifierAltGraph: true }],
  ])('off a Mac, sends no control character for %s', async (_name, init) => {
    vi.mocked(host.isMac).mockReturnValue(false);
    const terminal = source(page([], 0));
    const view = render(<TerminalView source={terminal} label="zsh" className="screen factory-agent__terminal" />);
    await waitFor(() => expect(view.container.querySelector('.screen:not([inert]) textarea')).not.toBeNull());
    press(view, { key: 'AltGraph', code: 'AltRight' });
    expect(press(view, { ...init, ctrlKey: true }).defaultPrevented).toBe(false);
    expect(terminal.write).not.toHaveBeenCalled();
  });

  it("off a Mac, sends no control character for bepo's dead circumflex at Y's place", async () => {
    vi.mocked(host.isMac).mockReturnValue(false);
    const terminal = source(page([], 0));
    const view = render(<TerminalView source={terminal} label="zsh" className="screen factory-agent__terminal" />);
    await waitFor(() => expect(view.container.querySelector('.screen:not([inert]) textarea')).not.toBeNull());
    press(view, { key: 'Dead', code: 'KeyY', keyCode: 89, ctrlKey: true });
    expect(terminal.write).not.toHaveBeenCalled();
  });

  it('off a Mac, copies text selected in the screen reader list on Ctrl+Shift+C, and leaves Ctrl+C there to the browser', async () => {
    vi.mocked(host.isMac).mockReturnValue(false);
    const writeText = vi.fn(async () => {});
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    try {
      const view = render(<TerminalView source={source(page([], 0))} label="zsh" className="screen" />);
      await waitFor(() => expect(view.container.querySelector('.screen:not([inert]) textarea')).not.toBeNull());
      const row = view.container.querySelector('.screen')!.appendChild(document.createElement('div'));
      const copies = (init: KeyboardEventInit) => {
        writeText.mockClear();
        const free = fireEvent.keyDown(row, { key: 'C', code: 'KeyC', keyCode: 67, ctrlKey: true, shiftKey: true, ...init });
        return { free, copied: writeText.mock.calls };
      };
      expect(copies({})).toEqual({ free: true, copied: [] });
      xterm.selection = 'npm test';
      expect(copies({})).toEqual({ free: false, copied: [['npm test']] });
      expect(copies({ key: 'С' })).toEqual({ free: false, copied: [['npm test']] });
      expect(copies({ key: 'c', shiftKey: false })).toEqual({ free: true, copied: [] });
      /* On a Mac the browser copies on Cmd+C. */
      vi.mocked(host.isMac).mockReturnValue(true);
      expect(copies({ key: 'c', shiftKey: false, ctrlKey: false, metaKey: true })).toEqual({ free: true, copied: [] });
    } finally {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('keeps Cmd+Esc from window Escape handlers and lets other Cmd chords reach them', async () => {
    const view = render(<TerminalView source={source(page([], 0))} label="zsh" className="screen" />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    const seen: string[] = [];
    const onWindowKey = (event: KeyboardEvent) => { seen.push(`${event.metaKey ? 'Cmd+' : ''}${event.key}`); };
    window.addEventListener('keydown', onWindowKey);
    try {
      press(view, { key: 'Escape', metaKey: true });
      press(view, { key: 'k', metaKey: true });
      expect(seen).toEqual(['Cmd+k']);
    } finally {
      window.removeEventListener('keydown', onWindowKey);
    }
  });

  it('leaves the terminal on Cmd+Esc when focus last came from no element', async () => {
    const view = render(<div><button type="button">Work items</button><TerminalView source={source(page([], 0))} label="zsh" className="screen" /></div>);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    const before = view.getByRole('button', { name: 'Work items' });
    focusInto(view, before);
    focusInto(view, null);
    press(view, { key: 'Escape', metaKey: true });
    expect(document.activeElement).not.toBe(before);
    expect(xterm.blur).toHaveBeenCalled();
  });

  it('leaves the terminal on Cmd+Esc when the element that had focus refuses it', async () => {
    const view = render(<div><button type="button">Work items</button><TerminalView source={source(page([], 0))} label="zsh" className="screen" /></div>);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    const before = view.getByRole('button', { name: 'Work items' });
    focusInto(view, before);
    before.focus = () => {};
    press(view, { key: 'Escape', metaKey: true });
    expect(xterm.blur).toHaveBeenCalled();
  });

  it('keeps where focus came from when focus comes back with the window, and forgets it on a later move from no element', async () => {
    const view = render(<div><button type="button">Work items</button><TerminalView source={source(page([], 0))} label="zsh" className="screen" /></div>);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    const before = view.getByRole('button', { name: 'Work items' });
    focusInto(view, before);
    window.dispatchEvent(new FocusEvent('focus'));
    focusInto(view, null);
    press(view, { key: 'Escape', metaKey: true });
    expect(document.activeElement).toBe(before);
    expect(xterm.blur).not.toHaveBeenCalled();

    focusInto(view, before);
    window.dispatchEvent(new FocusEvent('focus'));
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    focusInto(view, null);
    press(view, { key: 'Escape', metaKey: true });
    expect(document.activeElement).not.toBe(before);
    expect(xterm.blur).toHaveBeenCalled();
  });

  it('returns Cmd+Esc to the element its holder keeps when the view mounts again, and writes each origin back', async () => {
    const holder: { current: HTMLElement | null } = { current: null };
    const terminal = source(page([], 0));
    const layout = (run: number) => (
      <div>
        <button type="button">Composer</button>
        <TerminalView key={run} source={terminal} label="zsh" className="screen" returnFocusRef={holder} />
      </div>
    );
    const view = render(layout(1));
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    const composer = view.getByRole('button', { name: 'Composer' });
    focusInto(view, composer);
    expect(holder.current).toBe(composer);

    xterm.onData = null;
    view.rerender(layout(2));
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    /* The old view took focus with it, so focus comes into the new one from
       no element, as when the panel focuses a restarted tab. */
    view.container.querySelector<HTMLTextAreaElement>('.screen textarea')!.focus();
    press(view, { key: 'Escape', metaKey: true });
    expect(document.activeElement).toBe(composer);
    expect(holder.current).toBeNull();
  });

  it("drops xterm's answers to queries in the replay, and passes on its answers to live output", async () => {
    const terminal = source(page([{ seq: 1, data: `fish ${CURSOR_QUERY}` }], 1));
    render(<TerminalView source={terminal} label="zsh" className="screen" />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    await act(async () => {});
    expect(xterm.written).toEqual([`fish ${CURSOR_QUERY}`]);
    expect(terminal.write).not.toHaveBeenCalled();

    act(() => { for (const listener of terminal.listeners) listener({ seq: 2, data: CURSOR_QUERY }); });
    await waitFor(() => expect(terminal.write).toHaveBeenCalledWith(CURSOR_ANSWER));
  });

  it('takes focus, its focus function and the ready call only once the replay is drawn, and passes on keys typed after it', async () => {
    xterm.holdWrites = true;
    const terminal = source(page([{ seq: 1, data: 'fish ' }], 1));
    const onReady = vi.fn();
    const focusRef: { current: (() => void) | null } = { current: null };
    const view = render(<TerminalView source={terminal} label="zsh" className="screen" onReady={onReady} focusRef={focusRef} />);
    await waitFor(() => expect(xterm.held).toHaveLength(1));
    expect(xterm.focus).not.toHaveBeenCalled();
    expect(focusRef.current).toBeNull();
    expect(onReady).not.toHaveBeenCalled();

    await act(async () => { xterm.held.shift()!(); });
    expect(xterm.focus).toHaveBeenCalledTimes(1);
    expect(focusRef.current).not.toBeNull();
    expect(onReady).toHaveBeenCalledExactlyOnceWith({ interrupted: false });
    press(view, { key: 'x' });
    expect(terminal.write).toHaveBeenCalledWith('x');
  });

  it("passes on xterm's answers in a replay from the run's first output when it answers startup queries", async () => {
    const terminal = source(page([{ seq: 1, data: `fish ${CURSOR_QUERY}` }], 1));
    render(<TerminalView source={terminal} label="zsh" className="screen" answersStartupQueries />);
    await waitFor(() => expect(terminal.write).toHaveBeenCalledWith(CURSOR_ANSWER));
  });

  it("passes on xterm's answer to a startup query that arrived while an empty page was read", async () => {
    const terminal = source(page([], 0));
    terminal.page.mockImplementation(async () => {
      for (const listener of terminal.listeners) listener({ seq: 1, data: CURSOR_QUERY });
      return page([], 0);
    });
    render(<TerminalView source={terminal} label="zsh" className="screen" answersStartupQueries />);
    await waitFor(() => expect(terminal.write).toHaveBeenCalledWith(CURSOR_ANSWER));
  });

  it("drops xterm's answers in a replay whose start the buffer cut, even when it answers startup queries", async () => {
    const terminal = source(page([{ seq: 5, data: `fish ${CURSOR_QUERY}` }], 5));
    render(<TerminalView source={terminal} label="zsh" className="screen" answersStartupQueries />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    await act(async () => {});
    expect(xterm.written).toEqual([`fish ${CURSOR_QUERY}`]);
    expect(terminal.write).not.toHaveBeenCalled();
  });

  it("calls onReady after xterm's write callback returns, and reports a throw from it through onError", async () => {
    xterm.holdWrites = true;
    const onReady = vi.fn(() => { throw new Error('onReady failed'); });
    const onError = vi.fn();
    render(<TerminalView source={source(page([{ seq: 1, data: 'fish ' }], 1))} label="zsh" className="screen" onReady={onReady} onError={onError} />);
    await waitFor(() => expect(xterm.held).toHaveLength(1));
    const endReplay = xterm.held.shift()!;
    expect(() => endReplay()).not.toThrow();
    expect(onReady).not.toHaveBeenCalled();
    await act(async () => {});
    expect(onReady).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'onReady failed' }));
  });

  it('stays inert, so it takes no focus and no keys, until the replay is drawn', async () => {
    xterm.holdWrites = true;
    const terminal = source(page([{ seq: 1, data: 'fish ' }], 1));
    const view = render(<TerminalView source={terminal} label="zsh" className="screen" focusOnReady={false} />);
    await waitFor(() => expect(xterm.held).toHaveLength(1));
    const screenElement = view.container.querySelector<HTMLElement>('.screen')!;
    const textarea = screenElement.querySelector('textarea')!;
    expect(screenElement.inert).toBe(true);
    textarea.focus();
    expect(document.activeElement).not.toBe(textarea);

    await act(async () => { xterm.held.shift()!(); });
    expect(screenElement.inert).toBe(false);
    textarea.focus();
    expect(document.activeElement).toBe(textarea);
    press(view, { key: 'x' });
    expect(terminal.write).toHaveBeenCalledWith('x');
  });

  it('lets the screen take focus again when a new source fails to open mid-replay', async () => {
    xterm.holdWrites = true;
    const onError = vi.fn();
    const view = render(<TerminalView source={source(page([{ seq: 1, data: 'fish ' }], 1))} label="zsh" className="screen" onError={onError} />);
    await waitFor(() => expect(xterm.held).toHaveLength(1));
    const screenElement = view.container.querySelector<HTMLElement>('.screen')!;
    expect(screenElement.inert).toBe(true);
    xterm.failToOpen = true;
    view.rerender(<TerminalView source={source(page([], 0))} label="zsh" className="screen" onError={onError} />);
    await waitFor(() => expect(onError).toHaveBeenCalled());
    expect(screenElement.inert).toBe(false);
  });

  it.each([
    ['focus moves', (button: HTMLElement) => { button.focus(); }],
    ['a key is pressed', (button: HTMLElement) => { fireEvent.keyDown(button, { key: 'k', metaKey: true }); }],
    ['the pointer is pressed', (button: HTMLElement) => { fireEvent.pointerDown(button); }],
  ])('leaves focus where it is when %s outside the view during the replay', async (_name, moveOn) => {
    xterm.holdWrites = true;
    const onReady = vi.fn();
    const focusRef: { current: (() => void) | null } = { current: null };
    const view = render(<div><button type="button">Search</button><TerminalView source={source(page([{ seq: 1, data: 'fish ' }], 1))} label="zsh" className="screen" onReady={onReady} focusRef={focusRef} /></div>);
    await waitFor(() => expect(xterm.held).toHaveLength(1));
    moveOn(view.getByRole('button', { name: 'Search' }));

    await act(async () => { xterm.held.shift()!(); });
    expect(xterm.focus).not.toHaveBeenCalled();
    expect(onReady).toHaveBeenCalledExactlyOnceWith({ interrupted: true });
    expect(focusRef.current).not.toBeNull();
  });

  /* A work item's document beside its terminal keeps the caret when the
     agent relaunches and its terminal opens again. */
  it.each([
    ['a text field', <textarea key="field" aria-label="Field" />],
    ['an editable document', <div key="field" role="textbox" aria-label="Field" contentEditable suppressContentEditableWarning tabIndex={0} />],
  ])('leaves focus in %s outside the view that held it before the view opened', async (_name, field) => {
    xterm.holdWrites = true;
    const onReady = vi.fn();
    const view = render(<div>{field}</div>);
    view.getByRole('textbox', { name: 'Field' }).focus();
    view.rerender(<div>{field}<TerminalView source={source(page([{ seq: 1, data: 'fish ' }], 1))} label="zsh" className="screen" onReady={onReady} /></div>);
    await waitFor(() => expect(xterm.held).toHaveLength(1));

    await act(async () => { xterm.held.shift()!(); });
    expect(onReady).toHaveBeenCalledOnce();
    expect(xterm.focus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(view.getByRole('textbox', { name: 'Field' }));
  });

  it('takes focus after the window comes back during the replay and gives focus back to an element', async () => {
    xterm.holdWrites = true;
    const onReady = vi.fn();
    const view = render(<div><button type="button">Composer</button><TerminalView source={source(page([{ seq: 1, data: 'fish ' }], 1))} label="zsh" className="screen" onReady={onReady} /></div>);
    await waitFor(() => expect(xterm.held).toHaveLength(1));
    window.dispatchEvent(new FocusEvent('focus'));
    view.getByRole('button', { name: 'Composer' }).focus();

    await act(async () => { xterm.held.shift()!(); });
    expect(xterm.focus).toHaveBeenCalledTimes(1);
    expect(onReady).toHaveBeenCalledExactlyOnceWith({ interrupted: false });
  });

  it('takes focus after a press on one of its own ancestors during the replay, where a press on the inert terminal lands', async () => {
    xterm.holdWrites = true;
    const onReady = vi.fn();
    const view = render(<div className="pane"><TerminalView source={source(page([{ seq: 1, data: 'fish ' }], 1))} label="zsh" className="screen" onReady={onReady} /></div>);
    await waitFor(() => expect(xterm.held).toHaveLength(1));
    fireEvent.pointerDown(view.container.querySelector('.pane')!);

    await act(async () => { xterm.held.shift()!(); });
    expect(xterm.focus).toHaveBeenCalledTimes(1);
    expect(onReady).toHaveBeenCalledExactlyOnceWith({ interrupted: false });
  });

  it('passes on live answers only from the view that sizes the process, and keys from a view that holds focus', async () => {
    const terminal = source(page([], 0));
    const { view } = await renderSplit(terminal);
    act(() => { for (const listener of terminal.listeners) listener({ seq: 1, data: CURSOR_QUERY }); });
    await waitFor(() => expect(terminal.write).toHaveBeenCalledWith(CURSOR_ANSWER));
    await act(async () => {});
    expect(terminal.write).toHaveBeenCalledOnce();

    const right = view.container.querySelector<HTMLTextAreaElement>('.right textarea')!;
    right.focus();
    right.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true }));
    expect(terminal.write).toHaveBeenLastCalledWith('x');
  });

  it('passes on live answers from a lone view of its process that neither sizes it nor holds focus', async () => {
    const terminal = source(page([], 0));
    render(<TerminalView source={terminal} label="zsh" className="screen" processKey="agent" focusOnReady={false} sizesProcess={false} />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    act(() => { for (const listener of terminal.listeners) listener({ seq: 1, data: CURSOR_QUERY }); });
    await waitFor(() => expect(terminal.write).toHaveBeenCalledWith(CURSOR_ANSWER));
  });

  it('passes on live answers from the view left once the other view of its process unmounts', async () => {
    const terminal = source(page([], 0));
    const { view, right } = await renderSplit(terminal);
    view.rerender(<>{right}</>);
    act(() => { for (const listener of terminal.listeners) listener({ seq: 1, data: CURSOR_QUERY }); });
    await waitFor(() => expect(terminal.write).toHaveBeenCalledWith(CURSOR_ANSWER));
    await act(async () => {});
    expect(terminal.write).toHaveBeenCalledOnce();
  });

  it.each([
    ['a wheel', (target: Element) => { fireEvent.wheel(target, { deltaY: 100 }); }, WHEEL_DOWN],
    ['a mouse move', (target: Element) => { fireEvent.mouseMove(target); }, MOVE_REPORT],
  ])('passes on input from %s over a view that neither sizes its process nor holds focus, and drops its live answers after', async (_name, move, input) => {
    const terminal = source(page([], 0));
    const { view } = await renderSplit(terminal);
    move(view.container.querySelector('.right textarea')!);
    expect(terminal.write.mock.calls).toEqual([[input]]);

    act(() => { for (const listener of terminal.listeners) listener({ seq: 1, data: CURSOR_QUERY }); });
    await waitFor(() => expect(terminal.write).toHaveBeenLastCalledWith(CURSOR_ANSWER));
    await act(async () => {});
    expect(terminal.write.mock.calls).toEqual([[input], [CURSOR_ANSWER]]);
  });

  it("writes the preface's text without its control characters", async () => {
    const terminal = source(page([], 0));
    render(<TerminalView source={terminal} label="zsh" className="screen" preface={`New shell in ~/a${CURSOR_QUERY}\u009b6n\u0007b.`} />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    await act(async () => {});
    expect(xterm.written).toEqual(['\x1b[2mNew shell in ~/a[6n6nb.\x1b[0m\r\n']);
    expect(terminal.write).not.toHaveBeenCalled();
  });

  it('takes input when the buffered page fails to load', async () => {
    const terminal = source(page([], 0));
    terminal.page.mockRejectedValue(new Error('The host is gone.'));
    const view = render(<TerminalView source={terminal} label="zsh" className="screen" />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    press(view, { key: 'x' });
    expect(terminal.write).toHaveBeenCalledWith('x');
  });

  it('reports a terminal that fails to open', async () => {
    xterm.failToOpen = true;
    const onError = vi.fn();
    render(<TerminalView source={source(page([], 0))} label="zsh" className="screen" onError={onError} />);
    await waitFor(() => expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'xterm failed to load' })));
  });

  it("replays each chunk at the pty's size when the program wrote it, then fits and sizes the process", async () => {
    const terminal = source(page([
      { seq: 1, data: 'a', size: { cols: 120, rows: 32 } },
      { seq: 2, data: 'b', size: { cols: 60, rows: 32 } },
      { seq: 3, data: 'c', size: { cols: 60, rows: 32 } },
      { seq: 4, data: 'd' },
      { seq: 5, data: 'e', size: { cols: 120, rows: 20 } },
    ], 5));
    render(<TerminalView source={terminal} label="zsh" className="screen" />);
    await waitFor(() => expect(terminal.resize).toHaveBeenCalled());
    expect(xterm.drawn).toEqual(['resize 120x32', 'a', 'resize 60x32', 'b', 'c', 'd', 'resize 120x20', 'e']);
    expect(terminal.resize.mock.calls).toEqual([[80, 20]]);
  });

  it('holds a resize in the replay until xterm has parsed the chunk before it', async () => {
    xterm.holdWrites = true;
    const terminal = source(page([{ seq: 1, data: 'a', size: { cols: 60, rows: 24 } }, { seq: 2, data: 'b', size: { cols: 120, rows: 24 } }], 2));
    render(<TerminalView source={terminal} label="zsh" className="screen" />);
    await waitFor(() => expect(xterm.held).toHaveLength(1));
    expect(xterm.drawn).toEqual(['resize 60x24', 'a']);
    await act(async () => { xterm.held.shift()!(); });
    await waitFor(() => expect(xterm.drawn).toEqual(['resize 60x24', 'a', 'resize 120x24', 'b']));
    expect(terminal.resize).not.toHaveBeenCalled();
    await act(async () => { xterm.held.shift()!(); });
    await waitFor(() => expect(terminal.resize.mock.calls).toEqual([[80, 24]]));
  });

  it('neither fits nor sizes the process while it is hidden, and does once it shows', async () => {
    const terminal = source(page([{ seq: 1, data: 'a', size: { cols: 120, rows: 32 } }], 1));
    const shown = (hidden: boolean, sizesProcess: boolean) => <div hidden={hidden}>
      <TerminalView source={terminal} label="zsh" className="screen" sizesProcess={sizesProcess} />
    </div>;
    const view = render(shown(true, true));
    await waitFor(() => expect(view.container.querySelector('.screen[inert]')).toBeNull());
    expect(terminal.resize).not.toHaveBeenCalled();
    view.rerender(shown(false, false));
    view.rerender(shown(false, true));
    await waitFor(() => expect(terminal.resize.mock.calls).toEqual([[80, 32]]));
  });

  describe('a hidden view', () => {
    /* Renders the view in a pane the test hides and shows, and gives back
       the resize callbacks, which run when a shown pane takes its size. */
    function hideable(terminal: ReturnType<typeof source>, { answersStartupQueries = false } = {}) {
      const observed: ResizeObserverCallback[] = [];
      vi.stubGlobal('ResizeObserver', class {
        constructor(callback: ResizeObserverCallback) { observed.push(callback); }
        observe() {}
        unobserve() {}
        disconnect() {}
      });
      const pane = (hidden: boolean) => <div hidden={hidden}><TerminalView source={terminal} label="Claude Code" className="screen" answersStartupQueries={answersStartupQueries} /></div>;
      const view = render(pane(false));
      return {
        hide: () => view.rerender(pane(true)),
        show: () => {
          view.rerender(pane(false));
          act(() => { for (const callback of observed) callback([], {} as ResizeObserver); });
        },
        send: (chunk: TerminalChunk) => act(() => { for (const listener of terminal.listeners) listener(chunk); }),
      };
    }

    afterEach(() => { vi.unstubAllGlobals(); });

    it('draws no live output while hidden, and draws what it missed, in order, when it shows again', async () => {
      const terminal = source(page([{ seq: 1, data: 'a' }], 1));
      const pane = hideable(terminal);
      await waitFor(() => expect(xterm.onData).not.toBeNull());
      pane.hide();
      pane.send({ seq: 2, data: 'b' });
      pane.send({ seq: 3, data: 'c' });
      expect(xterm.written).toEqual(['a']);
      terminal.page.mockImplementation(async () => page([{ seq: 2, data: 'b' }, { seq: 3, data: 'c' }], 3));
      pane.show();
      await waitFor(() => expect(xterm.written).toEqual(['a', 'b', 'c']));
      expect(terminal.page).toHaveBeenLastCalledWith(1);
      pane.send({ seq: 4, data: 'd' });
      expect(xterm.written).toEqual(['a', 'b', 'c', 'd']);
    });

    it('draws a chunk that arrives while it reads what it missed after the missed chunks, and only once', async () => {
      const terminal = source(page([{ seq: 1, data: 'a' }], 1));
      const pane = hideable(terminal);
      await waitFor(() => expect(xterm.onData).not.toBeNull());
      pane.hide();
      pane.send({ seq: 2, data: 'b' });
      terminal.page.mockImplementation(async () => {
        for (const listener of terminal.listeners) listener({ seq: 3, data: 'c' });
        for (const listener of terminal.listeners) listener({ seq: 2, data: 'b' });
        return page([{ seq: 2, data: 'b' }], 2);
      });
      pane.show();
      await waitFor(() => expect(xterm.written).toEqual(['a', 'b', 'c']));
    });

    it('starts over from the oldest chunk the buffer holds when the buffer dropped some it missed', async () => {
      const terminal = source(page([{ seq: 1, data: 'a' }], 1));
      const pane = hideable(terminal);
      await waitFor(() => expect(xterm.onData).not.toBeNull());
      pane.hide();
      pane.send({ seq: 7, data: 'g' });
      terminal.page.mockImplementation(async () => page([{ seq: 5, data: 'e' }, { seq: 6, data: 'f' }, { seq: 7, data: 'g' }], 7));
      pane.show();
      await waitFor(() => expect(xterm.written).toEqual(['a', 'e', 'f', 'g']));
      expect(xterm.drawn.slice(xterm.drawn.indexOf('a') + 1).filter(step => !step.startsWith('resize'))).toEqual(['reset', 'e', 'f', 'g']);
    });

    it.each([
      ['a view that drops the answers in its first replay', false],
      ["a view that answers the run's startup queries", true],
    ])("drops xterm's answers to queries in the output it missed, since the process asked them while it was hidden: %s", async (_, answersStartupQueries) => {
      const terminal = source(page([{ seq: 1, data: 'a' }], 1));
      const pane = hideable(terminal, { answersStartupQueries });
      await waitFor(() => expect(xterm.onData).not.toBeNull());
      pane.hide();
      pane.send({ seq: 2, data: CURSOR_QUERY });
      terminal.page.mockImplementation(async () => page([{ seq: 2, data: CURSOR_QUERY }], 2));
      pane.show();
      await waitFor(() => expect(xterm.written).toEqual(['a', CURSOR_QUERY]));
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(terminal.write).not.toHaveBeenCalledWith(CURSOR_ANSWER);
    });

    it('tries again at its next show when reading what it missed fails', async () => {
      const terminal = source(page([{ seq: 1, data: 'a' }], 1));
      const pane = hideable(terminal);
      await waitFor(() => expect(xterm.onData).not.toBeNull());
      pane.hide();
      pane.send({ seq: 2, data: 'b' });
      terminal.page.mockImplementation(async () => { throw new Error('main is busy'); });
      pane.show();
      await waitFor(() => expect(terminal.page).toHaveBeenCalledTimes(2));
      expect(xterm.written).toEqual(['a']);
      terminal.page.mockImplementation(async () => page([{ seq: 2, data: 'b' }], 2));
      pane.hide();
      pane.show();
      await waitFor(() => expect(xterm.written).toEqual(['a', 'b']));
    });
  });

  it('sizes the process only at the size its pane settles on after it shows, never a size held for one frame', async () => {
    const observed: ResizeObserverCallback[] = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: ResizeObserverCallback) { observed.push(callback); }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    try {
      const terminal = source(page([{ seq: 1, data: 'a', size: { cols: 80, rows: 32 } }], 1));
      const shown = (hidden: boolean) => <div hidden={hidden}>
        <TerminalView source={terminal} label="zsh" className="screen" sizesProcess={!hidden} />
      </div>;
      const view = render(shown(false));
      await waitFor(() => expect(terminal.resize.mock.calls).toEqual([[80, 32]]));
      view.rerender(shown(true));
      xterm.fitCols = 50;
      view.rerender(shown(false));
      xterm.fitCols = 120;
      act(() => { for (const callback of observed) callback([], {} as ResizeObserver); });
      await waitFor(() => expect(terminal.resize.mock.calls).toEqual([[80, 32], [120, 32]]));
      await new Promise(resolve => setTimeout(resolve, 150));
      expect(terminal.resize.mock.calls).toEqual([[80, 32], [120, 32]]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('refits and resizes the process when a language change brings a new font', async () => {
    const terminal = source(page([], 0));
    render(<TerminalView source={terminal} label="zsh" className="screen" />);
    await waitFor(() => expect(terminal.resize).toHaveBeenLastCalledWith(80, 24));
    try {
      document.body.style.setProperty('--font-mono', '"Noto Sans Mono CJK JP", monospace');
      xterm.fitCols = 96;
      document.documentElement.lang = 'ja';
      await waitFor(() => expect(xterm.options.fontFamily).toBe(`"Noto Sans Mono CJK JP", monospace, ${PROMPT_ICON_FONTS}`));
      await waitFor(() => expect(terminal.resize).toHaveBeenLastCalledWith(96, 24));
    } finally {
      document.body.style.removeProperty('--font-mono');
      document.documentElement.removeAttribute('lang');
    }
  });

  it('lets go of its observers, its focus listeners and its focus function when it unmounts', async () => {
    const focusRef: { current: (() => void) | null } = { current: null };
    const view = render(<TerminalView source={source(page([], 0))} label="zsh" className="screen" focusRef={focusRef} />);
    await waitFor(() => expect(focusRef.current).not.toBeNull());
    const resizeDisconnect = vi.spyOn(ResizeObserver.prototype, 'disconnect');
    const themeDisconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
    const removed = vi.spyOn(view.container.querySelector('.screen')!, 'removeEventListener');
    const windowRemoved = vi.spyOn(window, 'removeEventListener');
    try {
      view.unmount();
      expect(resizeDisconnect).toHaveBeenCalled();
      expect(themeDisconnect).toHaveBeenCalled();
      expect(removed).toHaveBeenCalledWith('focusin', expect.any(Function));
      expect(removed).toHaveBeenCalledWith('wheel', expect.any(Function), true);
      expect(removed).toHaveBeenCalledWith('mousemove', expect.any(Function), true);
      expect(windowRemoved).toHaveBeenCalledWith('focus', expect.any(Function));
      expect(focusRef.current).toBeNull();
    } finally {
      resizeDisconnect.mockRestore();
      themeDisconnect.mockRestore();
      windowRemoved.mockRestore();
    }
  });

  it('names the terminal as a group', async () => {
    const view = render(<TerminalView source={source(page([], 0))} label="zsh · cowork" className="screen" />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    expect(view.getByRole('group', { name: 'zsh · cowork' })).toBeTruthy();
  });

  it('leaves the terminal on Cmd+Esc when no element had focus before it', async () => {
    const terminal = source(page([], 0));
    render(<TerminalView source={terminal} label="zsh" className="screen" />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    expect(xterm.keyHandler?.(key({ key: 'Escape', metaKey: true }))).toBe(false);
    expect(xterm.blur).toHaveBeenCalled();
  });

  it('hands Tab and Esc to the shell and lets Cmd chords through to the window', async () => {
    const terminal = source(page([], 0));
    render(<TerminalView source={terminal} label="zsh" className="screen" />);
    await waitFor(() => expect(xterm.keyHandler).not.toBeNull());
    expect(xterm.keyHandler?.(key({ key: 'Tab' }))).toBe(true);
    expect(xterm.keyHandler?.(key({ key: 'Escape' }))).toBe(true);
    const search = key({ key: 'k', metaKey: true });
    expect(xterm.keyHandler?.(search)).toBe(false);
    expect(search.preventDefault).not.toHaveBeenCalled();
  });

  it('keeps Tab and Shift+Tab from moving focus out with screen reader mode on, and hands them to the shell', async () => {
    const terminal = source(page([], 0));
    const view = render(<TerminalView source={terminal} label="zsh" className="screen" screenReaderMode />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    expect(xterm.options.screenReaderMode).toBe(true);
    const tab = press(view, { key: 'Tab' });
    const shiftTab = press(view, { key: 'Tab', shiftKey: true });
    expect(tab.defaultPrevented).toBe(true);
    expect(shiftTab.defaultPrevented).toBe(true);
    expect(terminal.write.mock.calls).toEqual([['\t'], ['\t']]);
  });

  it('turns screen reader mode on in an open terminal', async () => {
    const terminal = source(page([], 0));
    const view = render(<TerminalView source={terminal} label="zsh" className="screen" />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    expect(xterm.options.screenReaderMode).toBe(false);
    view.rerender(<TerminalView source={terminal} label="zsh" className="screen" screenReaderMode />);
    expect(xterm.options.screenReaderMode).toBe(true);
  });

  it('builds the terminal with screen reader mode off and turns it on once the replay is drawn', async () => {
    xterm.holdWrites = true;
    render(<TerminalView source={source(page([{ seq: 1, data: 'fish ' }], 1))} label="zsh" className="screen" screenReaderMode />);
    await waitFor(() => expect(xterm.held).toHaveLength(1));
    expect(xterm.options.screenReaderMode).toBe(false);
    await act(async () => { xterm.held.shift()!(); });
    expect(xterm.options.screenReaderMode).toBe(true);
  });

  it('applies a screen reader change made during the replay only once the replay is drawn', async () => {
    xterm.holdWrites = true;
    const terminal = source(page([{ seq: 1, data: 'fish ' }], 1));
    const view = render(<TerminalView source={terminal} label="zsh" className="screen" />);
    await waitFor(() => expect(xterm.held).toHaveLength(1));
    view.rerender(<TerminalView source={terminal} label="zsh" className="screen" screenReaderMode />);
    expect(xterm.options.screenReaderMode).toBe(false);
    await act(async () => { xterm.held.shift()!(); });
    expect(xterm.options.screenReaderMode).toBe(true);
  });

  it('hands xterm the family --font-mono names, never the CSS variable its canvas cannot resolve, then the prompt icon fonts', async () => {
    document.body.style.setProperty('--font-mono', '"JetBrains Mono", Menlo, monospace');
    try {
      render(<TerminalView source={source(page([], 0))} label="zsh" className="screen" />);
      await waitFor(() => expect(xterm.onData).not.toBeNull());
      expect(xterm.options.fontFamily).toBe(`"JetBrains Mono", Menlo, monospace, ${PROMPT_ICON_FONTS}`);
    } finally {
      document.body.style.removeProperty('--font-mono');
    }
  });

  it('draws 13 px text in taller rows', async () => {
    render(<TerminalView source={source(page([], 0))} label="zsh" className="screen" />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    expect(xterm.options.fontSize).toBe(13);
    expect(xterm.options.lineHeight).toBe(1.22);
  });

  it('has xterm raise any color below WCAG AA contrast, as the light theme needs', async () => {
    render(<TerminalView source={source(page([], 0))} label="zsh" className="screen" />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    expect(xterm.options.minimumContrastRatio).toBe(4.5);
  });

  it("takes xterm's input label and screen reader notice from the catalog", async () => {
    render(<TerminalView source={source(page([], 0))} label="zsh" className="screen" />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    expect(xterm.strings).toEqual({
      promptLabel: 'Terminal input',
      tooMuchOutput: 'Too much output to announce, navigate to rows manually to read',
    });
  });

  it('draws output in --ink-2 and the cursor in --ink', async () => {
    document.body.style.setProperty('--ink', '#F2F6FF');
    document.body.style.setProperty('--ink-2', '#C7D2E5');
    try {
      render(<TerminalView source={source(page([], 0))} label="zsh" className="screen" />);
      await waitFor(() => expect(xterm.onData).not.toBeNull());
      expect(xterm.options.theme).toMatchObject({ foreground: '#C7D2E5', cursor: '#F2F6FF' });
    } finally {
      document.body.style.removeProperty('--ink');
      document.body.style.removeProperty('--ink-2');
    }
  });

  it("draws an agent Terminal's output in --ink, through a theme change too", async () => {
    document.body.style.setProperty('--ink', '#F2F6FF');
    document.body.style.setProperty('--ink-2', '#C7D2E5');
    try {
      render(<TerminalView source={source(page([], 0))} label="claude" className="screen" foreground="--ink" />);
      await waitFor(() => expect(xterm.onData).not.toBeNull());
      expect(xterm.options.theme).toMatchObject({ foreground: '#F2F6FF' });
      xterm.options.theme = {};
      document.body.setAttribute('data-theme', 'dark');
      await waitFor(() => expect(xterm.options.theme).toMatchObject({ foreground: '#F2F6FF' }));
    } finally {
      document.body.removeAttribute('data-theme');
      document.body.style.removeProperty('--ink');
      document.body.style.removeProperty('--ink-2');
    }
  });

  it('paints the background a box around it sets, and the app background elsewhere', async () => {
    document.body.style.setProperty('--surface', '#0E1626');
    const box = document.head.appendChild(document.createElement('style'));
    box.textContent = '.boxed, .boxed * { --surface: #05080f; }';
    try {
      const boxed = render(<TerminalView source={source(page([], 0))} label="claude" className="screen boxed" foreground="--ink" />);
      await waitFor(() => expect(xterm.onData).not.toBeNull());
      expect(xterm.options.theme).toMatchObject({ background: '#05080f', cursorAccent: '#05080f' });
      boxed.unmount();
      xterm.onData = null;
      render(<TerminalView source={source(page([], 0))} label="zsh" className="screen" />);
      await waitFor(() => expect(xterm.onData).not.toBeNull());
      expect(xterm.options.theme).toMatchObject({ background: '#0E1626' });
    } finally {
      document.body.style.removeProperty('--surface');
      box.remove();
    }
  });

  it('falls back to a system monospace family when --font-mono is unset', async () => {
    render(<TerminalView source={source(page([], 0))} label="zsh" className="screen" />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    expect(xterm.options.fontFamily).toBe(`ui-monospace, Menlo, monospace, ${PROMPT_ICON_FONTS}`);
  });

  it('takes focus on mount only when asked', async () => {
    render(<TerminalView source={source(page([], 0))} label="zsh" className="screen" focusOnReady={false} />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    expect(xterm.focus).not.toHaveBeenCalled();
  });

  it('asks a focusOnReady function once the replay is drawn, and takes focus only on its yes', async () => {
    const no = vi.fn(() => false);
    const view = render(<TerminalView key="no" source={source(page([], 0))} label="zsh" className="screen" focusOnReady={no} />);
    await waitFor(() => expect(no).toHaveBeenCalledOnce());
    expect(xterm.focus).not.toHaveBeenCalled();
    view.rerender(<TerminalView key="yes" source={source(page([], 0))} label="zsh" className="screen" focusOnReady={() => true} />);
    await waitFor(() => expect(xterm.focus).toHaveBeenCalledOnce());
  });

  /* The view is inert while it replays, so the press lands on the element under it. */
  it.each([
    ['takes focus after a press inside its box', { clientX: 50, clientY: 50 }, 1],
    ['takes no focus after a press beside its box', { clientX: 500, clientY: 50 }, 0],
  ])('%s during the replay, with no focus asked for', async (_name, at, times) => {
    xterm.holdWrites = true;
    const view = render(<div className="pane"><TerminalView source={source(page([{ seq: 1, data: 'fish ' }], 1))} label="zsh" className="screen" focusOnReady={false} /></div>);
    await waitFor(() => expect(xterm.held).toHaveLength(1));
    view.container.querySelector('.screen')!.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
    fireEvent.pointerDown(view.container.querySelector('.pane')!, at);

    await act(async () => { xterm.held.shift()!(); });
    expect(xterm.focus).toHaveBeenCalledTimes(times);
  });

  it('takes focus after a press in its box during the replay that follows a key pressed elsewhere', async () => {
    xterm.holdWrites = true;
    const view = render(<div className="pane"><button type="button">Search</button><TerminalView source={source(page([{ seq: 1, data: 'fish ' }], 1))} label="zsh" className="screen" focusOnReady={false} /></div>);
    await waitFor(() => expect(xterm.held).toHaveLength(1));
    view.container.querySelector('.screen')!.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
    fireEvent.keyDown(view.getByRole('button', { name: 'Search' }), { key: 'k' });
    fireEvent.pointerDown(view.container.querySelector('.pane')!, { clientX: 50, clientY: 50 });

    await act(async () => { xterm.held.shift()!(); });
    expect(xterm.focus).toHaveBeenCalledOnce();
  });

  it('leaves focus to an element the user moved to after a press in its box during the replay', async () => {
    xterm.holdWrites = true;
    const view = render(<div className="pane"><button type="button">Search</button><TerminalView source={source(page([{ seq: 1, data: 'fish ' }], 1))} label="zsh" className="screen" focusOnReady={false} /></div>);
    await waitFor(() => expect(xterm.held).toHaveLength(1));
    view.container.querySelector('.screen')!.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
    fireEvent.pointerDown(view.container.querySelector('.pane')!, { clientX: 50, clientY: 50 });
    view.getByRole('button', { name: 'Search' }).focus();

    await act(async () => { xterm.held.shift()!(); });
    expect(xterm.focus).not.toHaveBeenCalled();
  });
});
