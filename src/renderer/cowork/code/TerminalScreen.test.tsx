import { act, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ILinkHandler } from '@xterm/xterm';
import type { TerminalChunk, TerminalPage } from './api';

const xterm = vi.hoisted(() => ({
  onData: null as ((data: string) => void) | null,
  keyHandler: null as ((event: KeyboardEvent) => boolean) | null,
  options: {} as Record<string, unknown>,
  written: [] as Uint8Array[],
  selection: '',
  /* The size the fit addon measures. */
  size: { cols: 80, rows: 24 },
  failToOpen: false,
  reset: vi.fn(),
  focus: vi.fn(),
  dispose: vi.fn(),
  /* The click handler the last web-links addon was built with. */
  webLink: null as ((event: MouseEvent, uri: string) => void) | null,
}));
const { CURSOR_QUERY, CURSOR_ANSWER } = vi.hoisted(() => ({
  /* A cursor position query, and xterm's answer to it. */
  CURSOR_QUERY: '\x1b[6n',
  CURSOR_ANSWER: '\x1b[1;1R',
}));
interface StreamArgs {
  after: number;
  onOutput: (chunk: TerminalChunk) => void;
  onState: (state: TerminalPage) => void;
  onError: () => void;
  close: () => void;
}
const stream = vi.hoisted(() => ({ opened: [] as StreamArgs[] }));
const api = vi.hoisted(() => ({
  terminal: vi.fn<(id: string, terminalId: string, after?: number) => Promise<TerminalPage>>(),
  startTerminal: vi.fn<(id: string, terminalId: string, cols: number, rows: number, shell: string) => Promise<TerminalPage>>(),
  terminalInput: vi.fn<(id: string, terminalId: string, data: string) => Promise<TerminalPage>>(),
  resizeTerminal: vi.fn<(id: string, terminalId: string, cols: number, rows: number) => Promise<TerminalPage>>(),
  openStream: vi.fn((_id: string, _terminalId: string, after: number, onOutput: StreamArgs['onOutput'], onState: StreamArgs['onState'], onError: () => void) => {
    const close = vi.fn();
    stream.opened.push({ after, onOutput, onState, onError, close });
    return close;
  }),
}));

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    static strings = {};
    cols = 80;
    rows = 24;
    options: Record<string, unknown>;
    constructor(options: Record<string, unknown>) {
      if (xterm.failToOpen) throw new Error('xterm failed to load');
      this.options = { ...options };
      xterm.options = this.options;
    }
    loadAddon(addon: { term?: unknown }) { addon.term = this; }
    open() {}
    focus() { xterm.focus(); }
    attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) { xterm.keyHandler = handler; }
    onData(handler: (data: string) => void) { xterm.onData = handler; }
    hasSelection() { return xterm.selection !== ''; }
    getSelection() { return xterm.selection; }
    /* Like xterm, it parses a write later, answers a cursor position query
       through onData while it parses, then calls the write's callback. */
    write(data: Uint8Array, callback?: () => void) {
      xterm.written.push(data);
      queueMicrotask(() => {
        if (new TextDecoder().decode(data).includes(CURSOR_QUERY)) xterm.onData?.(CURSOR_ANSWER);
        callback?.();
      });
    }
    reset() { xterm.reset(); }
    dispose() { xterm.dispose(); }
  },
}));
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    term: { cols: number; rows: number } | undefined;
    fit() { Object.assign(this.term!, xterm.size); }
  },
}));
vi.mock('@xterm/addon-web-links', () => ({
  WebLinksAddon: class {
    constructor(handler: (event: MouseEvent, uri: string) => void) { xterm.webLink = handler; }
  },
}));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));
vi.mock('./api', () => ({
  codingApi: api,
  openCodingTerminalStream: api.openStream,
}));

import { host } from '../../platform/host';
import { TerminalScreen } from './TerminalScreen';
import { PROMPT_ICON_FONTS } from '../terminal/terminalFont';


function encodeBase64(bytes: Uint8Array): string {
  return window.btoa(String.fromCharCode(...bytes));
}

function decodeBase64(value: string): string {
  return new TextDecoder().decode(Uint8Array.from(window.atob(value), (character) => character.charCodeAt(0)));
}

function chunk(seq: number, data: string | Uint8Array): TerminalChunk {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  return { seq, data_base64: encodeBase64(bytes), stream: 'stdout', cap_reached: false, timestamp: '2026-12-22T12:00:00Z' };
}

/* The sidecar's page: seqs start at 1, and a terminal with no process has
   none. */
function page(items: TerminalChunk[] = [], over: Partial<TerminalPage> = {}): TerminalPage {
  const last = items.at(-1)?.seq ?? 0;
  return { process_id: 'p1', status: 'running', items, first_seq: items[0]?.seq ?? last, next_seq: last, ...over };
}

const STOPPED = page([], { process_id: null, status: 'stopped' });

function receivedInput(): string {
  return api.terminalInput.mock.calls.map(([, , data]) => decodeBase64(data)).join('');
}

function drawn(): string {
  const decoder = new TextDecoder();
  return xterm.written.map((data) => decoder.decode(data, { stream: true })).join('');
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => { resolve = settle; });
  return { promise, resolve };
}

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
/* Past the 80 ms a view waits before it sizes the process. */
const settleSize = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 120)); });

function screen({ hidden = false, onState = vi.fn(), onError = vi.fn(), isDisconnectExpected = () => false }: {
  hidden?: boolean; onState?: (state: TerminalPage) => void; onError?: (message: string) => void; isDisconnectExpected?: (id: string) => boolean;
} = {}) {
  const element = (isHidden: boolean) => (
    <div hidden={isHidden}>
      <TerminalScreen sessionId="task-1" terminalId="terminal-1" onState={onState} onError={onError} isDisconnectExpected={isDisconnectExpected} />
    </div>
  );
  const view = render(element(hidden));
  return { ...view, onState, onError, setHidden: (isHidden: boolean) => view.rerender(element(isHidden)) };
}

/* Opens the screen and waits for its stream. */
async function open(options?: Parameters<typeof screen>[0]) {
  const view = screen(options);
  await waitFor(() => expect(stream.opened).toHaveLength(1));
  await settle();
  return view;
}

const observers = { resize: [] as Array<{ callback: ResizeObserverCallback; connected: boolean }>, live: 0 };
/* What each open observer does when the pane's size may have changed. */
const paneResized = () => act(async () => {
  for (const observer of observers.resize) if (observer.connected) observer.callback([], {} as ResizeObserver);
});

beforeEach(() => {
  Object.values(api).forEach((mock) => mock.mockClear());
  api.terminal.mockReset().mockResolvedValue(page());
  api.startTerminal.mockReset().mockResolvedValue(page());
  api.terminalInput.mockReset().mockResolvedValue(page());
  api.resizeTerminal.mockReset().mockResolvedValue(page());
  stream.opened = [];
  Object.assign(xterm, { onData: null, keyHandler: null, webLink: null, written: [], selection: '', size: { cols: 80, rows: 24 }, failToOpen: false });
  xterm.reset.mockClear();
  xterm.focus.mockClear();
  xterm.dispose.mockClear();
  window.sessionStorage.clear();
  observers.resize = [];
  observers.live = 0;
  vi.stubGlobal('ResizeObserver', class {
    record: { callback: ResizeObserverCallback; connected: boolean };
    constructor(callback: ResizeObserverCallback) {
      this.record = { callback, connected: false };
      observers.resize.push(this.record);
    }
    observe() { this.record.connected = true; }
    disconnect() { this.record.connected = false; }
  });
  vi.stubGlobal('MutationObserver', class {
    observing = false;
    observe() { if (!this.observing) observers.live += 1; this.observing = true; }
    disconnect() { if (this.observing) observers.live -= 1; this.observing = false; }
    takeRecords() { return []; }
  });
});

afterEach(() => { vi.unstubAllGlobals(); });


it('delivers fast keystrokes to the shell in order over one request at a time', async () => {
  const replies: Array<() => void> = [];
  api.terminalInput.mockImplementation(() => new Promise((resolve) => { replies.push(() => resolve(page())); }));
  await open();

  act(() => { for (const character of '0123456789') xterm.onData!(character); });

  expect(api.terminalInput).toHaveBeenCalledTimes(1);
  while (replies.length) {
    await act(async () => { replies.shift()!(); });
  }

  expect(receivedInput()).toBe('0123456789');
  expect(api.terminalInput.mock.calls.length).toBeLessThan(10);
});


it('reports a failed write once and keeps sending later keystrokes', async () => {
  api.terminalInput.mockRejectedValueOnce(new Error('Terminal is gone.'));
  const { onError } = await open();

  await act(async () => { xterm.onData!('a'); });
  await act(async () => { xterm.onData!('b'); });

  await waitFor(() => expect(receivedInput()).toBe('ab'));
  expect(onError).toHaveBeenCalledTimes(1);
  expect(onError).toHaveBeenCalledWith('Terminal is gone.');
});


it('opens a URL in the output and a printed hyperlink in the browser on a click, and a file: link nowhere', async () => {
  const openExternal = vi.spyOn(host, 'openExternal').mockResolvedValue(undefined);
  try {
    await open();
    const click = new MouseEvent('click');
    const range = { start: { x: 1, y: 1 }, end: { x: 1, y: 1 } };
    const hyperlink = xterm.options.linkHandler as ILinkHandler;
    xterm.webLink!(click, 'https://github.com/mindsdb/cowork/pull/1');
    hyperlink.activate(click, 'https://github.com/mindsdb/cowork/pull/2', range);
    xterm.webLink!(click, 'file:///etc/passwd');
    hyperlink.activate(click, 'file:///etc/passwd', range);
    await waitFor(() => expect(openExternal).toHaveBeenCalledTimes(2));
    expect(openExternal.mock.calls).toEqual([['https://github.com/mindsdb/cowork/pull/1'], ['https://github.com/mindsdb/cowork/pull/2']]);
  } finally {
    openExternal.mockRestore();
  }
});


it("draws at 13 px in the family --font-mono names, then the prompt icon fonts, with xterm's own row height and colors", async () => {
  document.body.style.setProperty('--font-mono', '"JetBrains Mono", Menlo, monospace');
  try {
    await open();
    expect(xterm.options).toMatchObject({
      fontFamily: `"JetBrains Mono", Menlo, monospace, ${PROMPT_ICON_FONTS}`, fontSize: 13,
      lineHeight: 1, minimumContrastRatio: 1, scrollback: 100_000, cursorBlink: true,
    });
  } finally {
    document.body.style.removeProperty('--font-mono');
  }
});


it('paints a solid background and output in --ink', async () => {
  document.body.style.setProperty('--surface', '#0E1626');
  document.body.style.setProperty('--ink', '#F2F6FF');
  try {
    await open();
    expect(xterm.options.theme).toMatchObject({ background: '#0E1626', foreground: '#F2F6FF' });
  } finally {
    document.body.style.removeProperty('--surface');
    document.body.style.removeProperty('--ink');
  }
});


it('hands xterm the raw bytes, so a character split over two chunks draws whole', async () => {
  const [first, ...rest] = new TextEncoder().encode('é');
  api.terminal.mockResolvedValue(page([chunk(1, 'caf'), chunk(2, new Uint8Array([first]))]));
  await open();
  expect(stream.opened[0].after).toBe(2);
  act(() => { stream.opened[0].onOutput(chunk(3, new Uint8Array(rest))); });
  expect(drawn()).toBe('café');
});


it('skips a chunk with invalid base64 and draws the next one', async () => {
  await open();
  act(() => {
    stream.opened[0].onOutput({ ...chunk(1, 'x'), data_base64: '*' });
    stream.opened[0].onOutput(chunk(2, 'ok'));
  });
  expect(drawn()).toBe('ok');
});


describe('focus', () => {
  it("takes focus as it opens, from the composer's /terminal command too", async () => {
    const composer = document.body.appendChild(document.createElement('textarea'));
    composer.focus();
    try {
      await open();
      expect(xterm.focus).toHaveBeenCalledTimes(1);
    } finally {
      composer.remove();
    }
  });

  it('leaves focus where the user moved it while the terminal loaded', async () => {
    const font = deferred<FontFace[]>();
    const load = vi.fn(() => font.promise);
    Object.defineProperty(document, 'fonts', { configurable: true, value: { load } });
    const composer = document.body.appendChild(document.createElement('textarea'));
    try {
      screen();
      await waitFor(() => expect(load).toHaveBeenCalled());
      act(() => { composer.focus(); });
      await act(async () => { font.resolve([]); });
      await waitFor(() => expect(stream.opened).toHaveLength(1));
      await settle();
      expect(xterm.focus).not.toHaveBeenCalled();
      expect(composer).toHaveFocus();
    } finally {
      composer.remove();
      Reflect.deleteProperty(document, 'fonts');
    }
  });

  it('takes focus after a key pressed on the tab button while the terminal loaded', async () => {
    const font = deferred<FontFace[]>();
    const load = vi.fn(() => font.promise);
    Object.defineProperty(document, 'fonts', { configurable: true, value: { load } });
    const tab = document.body.appendChild(document.createElement('button'));
    tab.focus();
    try {
      screen();
      await waitFor(() => expect(load).toHaveBeenCalled());
      tab.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true }));
      await act(async () => { font.resolve([]); });
      await waitFor(() => expect(stream.opened).toHaveLength(1));
      await settle();
      expect(xterm.focus).toHaveBeenCalledTimes(1);
    } finally {
      tab.remove();
      Reflect.deleteProperty(document, 'fonts');
    }
  });
});


describe('the process', () => {
  it('starts a shell at its size when the terminal has none, draws its first output, and follows it', async () => {
    api.terminal.mockResolvedValue(STOPPED);
    api.startTerminal.mockResolvedValue(page([chunk(1, '$ ')]));
    xterm.size = { cols: 132, rows: 40 };
    const { onState } = await open();
    expect(api.startTerminal.mock.calls).toEqual([['task-1', 'terminal-1', 132, 40, 'auto']]);
    expect(drawn()).toBe('$ ');
    expect(stream.opened[0].after).toBe(1);
    expect(vi.mocked(onState).mock.calls.map(([state]) => state.status)).toEqual(['running']);
  });

  it.each(['running', 'exited', 'failed'] as const)('starts nothing when the terminal is %s', async (status) => {
    api.terminal.mockResolvedValue(page([chunk(1, 'done')], { status }));
    const { onState } = await open();
    expect(api.startTerminal).not.toHaveBeenCalled();
    expect(vi.mocked(onState).mock.calls.map(([state]) => state.status)).toEqual([status]);
  });

  it('draws output while hidden, and neither reads, redraws nor starts anything when it shows again', async () => {
    api.terminal.mockResolvedValue(STOPPED);
    const view = await open();
    view.setHidden(true);
    act(() => {
      stream.opened[0].onOutput(chunk(1, 'a'));
      stream.opened[0].onOutput(chunk(2, 'b'));
    });
    expect(drawn()).toBe('ab');
    /* The process is gone, and the sidecar has dropped the first chunk. */
    api.terminal.mockResolvedValue(page([chunk(2, 'b')], { process_id: null, status: 'stopped' }));
    view.setHidden(false);
    await paneResized();
    await settle();
    expect(drawn()).toBe('ab');
    expect(xterm.reset).not.toHaveBeenCalled();
    expect(api.terminal).toHaveBeenCalledTimes(1);
    expect(api.startTerminal).toHaveBeenCalledTimes(1);
  });

  it('holds keys typed while the shell starts, then sends them', async () => {
    const started = deferred<TerminalPage>();
    api.terminal.mockResolvedValue(STOPPED);
    api.startTerminal.mockReturnValue(started.promise);
    screen();
    await waitFor(() => expect(api.startTerminal).toHaveBeenCalled());
    act(() => { xterm.onData!('ls\r'); });
    expect(api.terminalInput).not.toHaveBeenCalled();
    await act(async () => { started.resolve(page()); });
    expect(receivedInput()).toBe('ls\r');
  });

  it.each([
    ['the terminal cannot be read', () => { api.terminal.mockRejectedValue(new Error('No such task.')); }, 'No such task.'],
    ['the shell cannot start', () => {
      api.terminal.mockResolvedValue(STOPPED);
      api.startTerminal.mockRejectedValue(new Error('No shell.'));
    }, 'No shell.'],
    ['a failure gives no message', () => { api.terminal.mockRejectedValue('offline'); }, 'Terminal is unavailable.'],
    ['xterm fails to load', () => { xterm.failToOpen = true; }, 'xterm failed to load'],
  ])('reports it when %s', async (_name, arrange, message) => {
    arrange();
    const { onError } = screen();
    await waitFor(() => expect(onError).toHaveBeenCalledWith(message));
    expect(onError).toHaveBeenCalledTimes(1);
    expect(stream.opened).toHaveLength(0);
  });
});


describe("answers to the program's queries", () => {
  it("answers a restarted run's startup query from its first view, and never from a later one", async () => {
    api.terminal.mockResolvedValue(page([chunk(1, CURSOR_QUERY)], { process_id: 'restarted' }));
    const first = await open();
    expect(receivedInput()).toBe(CURSOR_ANSWER);
    first.unmount();
    api.terminalInput.mockClear();
    stream.opened = [];

    await open();
    expect(drawn()).toBe(CURSOR_QUERY + CURSOR_QUERY);
    expect(api.terminalInput).not.toHaveBeenCalled();
  });

  it('answers live queries of a shell it starts, and drops them when a later view replays them', async () => {
    api.terminal.mockResolvedValue(STOPPED);
    api.startTerminal.mockResolvedValue(page([chunk(1, CURSOR_QUERY)], { process_id: 'started' }));
    const first = await open();
    expect(receivedInput()).toBe(CURSOR_ANSWER);
    first.unmount();
    api.terminalInput.mockClear();
    stream.opened = [];

    api.terminal.mockResolvedValue(page([chunk(1, CURSOR_QUERY)], { process_id: 'started' }));
    await open();
    expect(api.terminalInput).not.toHaveBeenCalled();
    /* It still answers live ones. */
    await act(async () => { stream.opened[0].onOutput(chunk(2, CURSOR_QUERY)); });
    expect(receivedInput()).toBe(CURSOR_ANSWER);
  });

  it('answers a live query once while another mode covers Code, and not again when it shows', async () => {
    const view = await open();
    view.setHidden(true);
    await act(async () => { stream.opened[0].onOutput(chunk(1, CURSOR_QUERY)); });
    expect(receivedInput()).toBe(CURSOR_ANSWER);
    api.terminal.mockResolvedValue(page([chunk(1, CURSOR_QUERY)]));
    view.setHidden(false);
    await paneResized();
    await settle();
    expect(receivedInput()).toBe(CURSOR_ANSWER);
  });

  it('answers the startup query of a shell it starts while hidden', async () => {
    api.terminal.mockResolvedValue(STOPPED);
    api.startTerminal.mockResolvedValue(page([chunk(1, CURSOR_QUERY)]));
    await open({ hidden: true });
    expect(receivedInput()).toBe(CURSOR_ANSWER);
  });

  it('sends nothing to a process that already exited', async () => {
    api.terminal.mockResolvedValue(page([chunk(1, CURSOR_QUERY)], { status: 'exited', exit_code: 0 }));
    await open();
    expect(api.terminalInput).not.toHaveBeenCalled();
  });
});


describe('keys', () => {
  /* Whether xterm handles the key, and what reached the clipboard. */
  async function press(init: Partial<KeyboardEvent> & { key: string }, selection: string) {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...window.navigator, clipboard: { writeText } });
    await open();
    xterm.selection = selection;
    const event = { type: 'keydown', code: '', metaKey: false, ctrlKey: false, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...init } as unknown as KeyboardEvent;
    return { reachesShell: xterm.keyHandler!(event), copied: writeText.mock.calls };
  }

  it.each([
    ['Ctrl+C copies a selection', { key: 'c', ctrlKey: true }],
    ['Cmd+C copies a selection', { key: 'c', metaKey: true }],
    ['Ctrl+C copies with Caps Lock on', { key: 'C', ctrlKey: true }],
    ['Ctrl+C copies on a Russian keyboard', { key: 'с', code: 'KeyC', ctrlKey: true }],
    ['Ctrl+Shift+C copies on a Russian keyboard', { key: 'С', code: 'KeyC', ctrlKey: true, shiftKey: true }],
    ['Ctrl+C copies on Dvorak, where C is elsewhere', { key: 'c', code: 'KeyI', ctrlKey: true }],
  ])('%s', async (_name, init) => {
    expect(await press(init, 'npm test')).toEqual({ reachesShell: false, copied: [['npm test']] });
  });

  it.each([
    ['Ctrl+C interrupts with nothing selected', { key: 'c', ctrlKey: true }, ''],
    ['Ctrl+C on a Russian keyboard interrupts with nothing selected', { key: 'с', code: 'KeyC', ctrlKey: true }, ''],
    ["Ctrl+J, at C's place on Dvorak, reaches the shell with text selected", { key: 'j', code: 'KeyC', ctrlKey: true }, 'npm test'],
    ['a letter reaches the shell with text selected', { key: 'c' }, 'npm test'],
    ['Cmd+Esc stays in the terminal', { key: 'Escape', metaKey: true }, ''],
    ['Tab completes', { key: 'Tab' }, ''],
  ])('%s', async (_name, init, selection) => {
    expect(await press(init, selection)).toEqual({ reachesShell: true, copied: [] });
  });
});


describe('a lost stream', () => {
  const INTERRUPTED = 'Terminal connection interrupted. Switch tabs or reopen the panel to reconnect.';

  it('raises an error while the shell runs', async () => {
    const { onError } = await open();
    act(() => { stream.opened[0].onError(); });
    expect(vi.mocked(onError).mock.calls).toEqual([[INTERRUPTED]]);
  });

  it('raises none when the user stopped or closed this terminal', async () => {
    const isDisconnectExpected = vi.fn((id: string) => id === 'terminal-1');
    const { onError } = await open({ isDisconnectExpected });
    act(() => { stream.opened[0].onError(); });
    expect(isDisconnectExpected).toHaveBeenCalledWith('terminal-1');
    expect(onError).not.toHaveBeenCalled();
  });

  it('raises none once the shell has exited, and passes the exit on', async () => {
    const { onError, onState } = await open();
    const exited = page([], { status: 'exited', exit_code: 1 });
    act(() => {
      stream.opened[0].onState(exited);
      stream.opened[0].onError();
    });
    expect(onState).toHaveBeenLastCalledWith(exited);
    expect(onError).not.toHaveBeenCalled();
  });
});


describe('its size', () => {
  it('sends a resize made while the shell starts only once it runs', async () => {
    const started = deferred<TerminalPage>();
    api.terminal.mockResolvedValue(STOPPED);
    api.startTerminal.mockReturnValue(started.promise);
    screen();
    await waitFor(() => expect(api.startTerminal).toHaveBeenCalledWith('task-1', 'terminal-1', 80, 24, 'auto'));
    xterm.size = { cols: 100, rows: 30 };
    await paneResized();
    await settleSize();
    expect(api.resizeTerminal).not.toHaveBeenCalled();
    await act(async () => { started.resolve(page()); });
    expect(api.resizeTerminal.mock.calls).toEqual([['task-1', 'terminal-1', 100, 30]]);
  });

  it('sends no size from a hidden panel, and its real one once it shows', async () => {
    xterm.size = { cols: 2, rows: 1 };
    const view = await open({ hidden: true });
    await paneResized();
    await settleSize();
    expect(api.resizeTerminal).not.toHaveBeenCalled();
    xterm.size = { cols: 100, rows: 30 };
    view.setHidden(false);
    await paneResized();
    await settleSize();
    expect(api.resizeTerminal.mock.calls).toEqual([['task-1', 'terminal-1', 100, 30]]);
  });
});


describe('unmounting', () => {
  function expectNothingLeft() {
    expect(stream.opened.filter(({ close }) => !vi.mocked(close).mock.calls.length)).toEqual([]);
    expect(observers.resize.filter(({ connected }) => connected)).toEqual([]);
    expect(observers.live).toBe(0);
  }

  it('closes the stream and its observers, disposes xterm, and keeps the shell running', async () => {
    const view = await open();
    expect(observers.resize.some(({ connected }) => connected)).toBe(true);
    view.unmount();
    expectNothingLeft();
    expect(xterm.dispose).toHaveBeenCalledTimes(1);
  });

  it('opens nothing when it unmounts while the terminal is read', async () => {
    const read = deferred<TerminalPage>();
    api.terminal.mockReturnValue(read.promise);
    const view = screen();
    view.unmount();
    await act(async () => { read.resolve(page()); });
    await settle();
    expect(stream.opened).toHaveLength(0);
    expect(xterm.onData).toBeNull();
    expectNothingLeft();
  });

  it('opens nothing when it unmounts while xterm loads', async () => {
    const font = deferred<FontFace[]>();
    const load = vi.fn(() => font.promise);
    Object.defineProperty(document, 'fonts', { configurable: true, value: { load } });
    try {
      const view = screen();
      await waitFor(() => expect(load).toHaveBeenCalled());
      view.unmount();
      await act(async () => { font.resolve([]); });
      await settle();
      expect(stream.opened).toHaveLength(0);
      expect(xterm.keyHandler).toBeNull();
      expectNothingLeft();
    } finally {
      Reflect.deleteProperty(document, 'fonts');
    }
  });

  it('opens no stream and reports nothing when it unmounts while the shell starts', async () => {
    const started = deferred<TerminalPage>();
    api.terminal.mockResolvedValue(STOPPED);
    api.startTerminal.mockReturnValue(started.promise);
    const view = screen();
    await waitFor(() => expect(api.startTerminal).toHaveBeenCalled());
    view.unmount();
    await act(async () => { started.resolve(page()); });
    await settleSize();
    expect(stream.opened).toHaveLength(0);
    expect(view.onState).not.toHaveBeenCalled();
    expect(api.resizeTerminal).not.toHaveBeenCalled();
    expectNothingLeft();
  });
});
