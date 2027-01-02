import { act, cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostedAgentInfo, TerminalChunk, TerminalPage } from '../../../../shared/factory-launch';

const xterm = vi.hoisted(() => ({
  written: [] as string[],
  dispose: vi.fn(),
  onData: null as ((data: string) => void) | null,
  onKey: null as ((event: { key: string; domEvent: KeyboardEvent }) => void) | null,
  keyHandler: null as ((event: KeyboardEvent) => boolean) | null,
  /* What the key handler answered for the last key pressed. */
  keyHandled: null as boolean | null,
  failToOpen: false,
  /* The theme the last terminal opened with. */
  theme: undefined as { foreground?: string } | undefined,
  /* The screen and scrollback's rows, the top row of the view, and each
     row the view scrolled to. */
  lines: [] as string[],
  viewportY: 0,
  /* The view's top row at the bottom; a scroll stops there, as xterm's does. */
  baseY: 1000,
  scrolledTo: [] as Array<number | 'bottom'>,
  /* How many times the view moved focus into the terminal. */
  focused: 0,
  /* How many times the view cleared its selection. */
  cleared: 0,
  /* The selected text. */
  selection: '',
  /* Whether the program turned bracketed paste on (mode 2004). */
  bracketed: false,
}));
/* The search addon's finds, and its results listener. */
const search = vi.hoisted(() => ({
  finds: [] as Array<[string, string]>,
  results: null as ((results: { resultIndex: number; resultCount: number }) => void) | null,
  disposed: 0,
}));
const attest = vi.hoisted(() => vi.fn());
/* The platform the window runs on, and the Library's store of a pasted or dropped image. */
const platform = vi.hoisted(() => ({ mac: true }));
const store = vi.hoisted(() => vi.fn());
const launch = vi.hoisted(() => ({
  dataListeners: new Set<(sessionId: string, chunk: TerminalChunk) => void>(),
  page: vi.fn(),
  write: vi.fn(),
  resize: vi.fn(),
}));

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    static strings = { promptLabel: '', tooMuchOutput: '' };
    cols = 80;
    rows = 24;
    options = {};
    constructor(options?: { theme?: { foreground?: string } }) {
      xterm.theme = options?.theme;
      if (xterm.failToOpen) throw new Error('xterm failed to load');
    }
    loadAddon(addon: { activate?: (term: unknown) => void }) { addon.activate?.(this); }
    buffer = { active: {
      get viewportY() { return xterm.viewportY; },
      get baseY() { return xterm.baseY; },
      get length() { return xterm.lines.length; },
      getLine: (row: number) => row < xterm.lines.length ? { isWrapped: false, translateToString: () => xterm.lines[row] } : undefined,
    } };
    scrollToLine(row: number) {
      xterm.scrolledTo.push(row);
      xterm.viewportY = Math.min(row, xterm.baseY);
    }
    scrollToBottom() {
      xterm.scrolledTo.push('bottom');
      xterm.viewportY = xterm.baseY;
    }
    textarea: HTMLTextAreaElement | undefined;
    /* Like xterm, it reads keys in a textarea inside the container, and a
       key its handler lets through reaches onKey and onData. */
    open(container: HTMLElement) {
      this.cols = Number(container.parentElement?.dataset.columns) || 80;
      const textarea = document.createElement('textarea');
      container.appendChild(textarea);
      this.textarea = textarea;
      container.appendChild(document.createElement('div')).className = 'xterm-screen';
      textarea.addEventListener('keydown', (event) => {
        xterm.keyHandled = xterm.keyHandler?.(event) ?? true;
        if (!xterm.keyHandled) return;
        const data = event.key === 'Escape' ? '\x1b' : event.key;
        xterm.onKey?.({ key: data, domEvent: event });
        xterm.onData?.(data);
      });
    }
    focus() { xterm.focused += 1; }
    blur() {}
    attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) { xterm.keyHandler = handler; }
    clearSelection() { xterm.cleared += 1; }
    onData(handler: (data: string) => void) { xterm.onData = handler; }
    /* Every listener of a key gets it, as xterm's onKey gives it to each. */
    keyListeners = new Set<(event: { key: string; domEvent: KeyboardEvent }) => void>();
    onKey(handler: (event: { key: string; domEvent: KeyboardEvent }) => void) {
      this.keyListeners.add(handler);
      xterm.onKey = (event) => { for (const listener of this.keyListeners) listener(event); };
      return { dispose: () => { this.keyListeners.delete(handler); } };
    }
    modes = { get bracketedPasteMode() { return xterm.bracketed; } };
    /* As xterm's paste: line breaks as CR, bracketed while the program has
       bracketed paste on, sent as data. */
    paste(text: string) {
      const data = text.replace(/\r?\n/g, '\r');
      xterm.onData?.(xterm.bracketed ? '\x1b[200~' + data + '\x1b[201~' : data);
    }
    hasSelection() { return xterm.selection !== ''; }
    getSelection() { return xterm.selection; }
    getSelectionPosition() { return xterm.selection ? { start: { x: 0, y: 0 }, end: { x: 5, y: 0 } } : undefined; }
    write(data: string, callback?: () => void) {
      xterm.written.push(data);
      queueMicrotask(() => callback?.());
    }
    resize(cols: number, rows: number) { this.cols = cols; this.rows = rows; }
    dispose() { xterm.dispose(); }
  },
}));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class { activate() {} dispose() {} } }));
vi.mock('@xterm/addon-search', () => ({
  SearchAddon: class {
    activate() {}
    dispose() { search.disposed += 1; }
    findNext(query: string) { search.finds.push(['next', query]); return true; }
    findPrevious(query: string) { search.finds.push(['previous', query]); return true; }
    clearDecorations() {}
    onDidChangeResults(listener: (results: { resultIndex: number; resultCount: number }) => void) {
      search.results = listener;
      return { dispose() {} };
    }
  },
}));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));
vi.mock('./inputOrigins', async (importOriginal) => ({
  ...await importOriginal<typeof import('./inputOrigins')>(),
  attestTerminalInput: attest,
}));
/* The page's End agent reaches the rest of the host through its requests, so
   only the terminal's calls are replaced. */
vi.mock('../library/imageIntake', async (importOriginal) => ({
  ...await importOriginal<typeof import('../library/imageIntake')>(),
  storeProjectImage: store,
}));
vi.mock('../../../platform/host', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../platform/host')>(),
  isMac: () => platform.mac,
  factoryLaunch: {
    page: launch.page,
    write: launch.write,
    resize: launch.resize,
    onData: (listener: (sessionId: string, chunk: TerminalChunk) => void) => {
      launch.dataListeners.add(listener);
      return () => { launch.dataListeners.delete(listener); };
    },
  },
}));

import { usesMacShortcuts } from '../../lib/shortcutLabel';
import { agent, snapshot, workItem, workItemUuid } from '../inbox/inboxFixtures';
import { InboxSnapshotProvider } from '../inbox/inboxSnapshot';
import { NewSessionOpenProvider } from '../subSessions/newSession';
import { AgentTerminal } from './AgentTerminal';
import { HostedAgentTerminal } from './HostedAgentTerminal';
import { TerminalKeyboard } from './terminalKeyboard';
import { terminalKeyAction } from '../../terminal/TerminalView';

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55';

function push(sessionId: string, seq: number, data: string) {
  for (const listener of launch.dataListeners) listener(sessionId, { seq, data });
}

function page(items: TerminalChunk[], nextSeq: number): TerminalPage {
  return { items, firstSeq: items[0]?.seq ?? nextSeq, nextSeq, status: 'running', exitCode: null };
}

/* A find key as this platform presses it: Cmd on a Mac, Ctrl+Shift
   elsewhere. */
function findKey(key: string) {
  return usesMacShortcuts() ? { key, metaKey: true } : { key, ctrlKey: true, shiftKey: true };
}

beforeEach(() => {
  xterm.written = [];
  xterm.lines = [];
  xterm.viewportY = 0;
  xterm.baseY = 1000;
  xterm.scrolledTo = [];
  xterm.focused = 0;
  xterm.cleared = 0;
  search.finds = [];
  search.results = null;
  search.disposed = 0;
  xterm.dispose.mockClear();
  xterm.onData = null;
  xterm.onKey = null;
  xterm.keyHandler = null;
  xterm.keyHandled = null;
  xterm.failToOpen = false;
  xterm.bracketed = false;
  xterm.selection = '';
  platform.mac = true;
  store.mockReset();
  attest.mockReset();
  launch.dataListeners.clear();
  launch.page.mockReset();
  launch.write.mockReset();
  launch.resize.mockReset();
});

describe('the menu at a right-click on selected text', () => {
  const openSession = vi.fn();
  async function openMenu() {
    launch.page.mockResolvedValue(page([], 0));
    const build = agent(SESSION, workItemUuid(1), { group: 'working', state: 'working' });
    const { container } = render(<InboxSnapshotProvider value={snapshot({ sessions: [build], work_items: [workItem(1)] })}>
      <NewSessionOpenProvider value={openSession}><AgentTerminal sessionId={SESSION} /></NewSessionOpenProvider>
    </InboxSnapshotProvider>);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    xterm.selection = 'npm test';
    fireEvent.contextMenu(container.querySelector('.xterm-screen')!);
    await screen.findByRole('menu');
    xterm.focused = 0;
  }

  it('gives the keyboard back to the Terminal after Copy and after Esc', async () => {
    await openMenu();
    await userEvent.click(screen.getByRole('menuitem', { name: /^Copy/ }));
    await waitFor(() => expect(xterm.focused).toBe(1));
    cleanup();
    await openMenu();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(xterm.focused).toBe(1);
  });

  it('leaves the keyboard to the box that New session opens', async () => {
    await openMenu();
    await userEvent.click(screen.getByRole('menuitem', { name: 'New session' }));
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(openSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ parentId: SESSION, passage: { text: 'npm test', source: 'terminal' } }));
    expect(xterm.focused).toBe(0);
  });
});

describe('AgentTerminal', () => {
  it("draws its output in --ink, as Code mode's terminals do, not the user's panel's --ink-2", async () => {
    document.body.style.setProperty('--ink', '#F2F6FF');
    document.body.style.setProperty('--ink-2', '#C7D2E5');
    try {
      render(<AgentTerminal sessionId={SESSION} />);
      await waitFor(() => expect(xterm.theme).toMatchObject({ foreground: '#F2F6FF' }));
    } finally {
      document.body.style.removeProperty('--ink');
      document.body.style.removeProperty('--ink-2');
    }
  });

  it('draws the buffered page, then what arrived meanwhile past its last seq, once each', async () => {
    launch.page.mockImplementation(async () => {
      push(SESSION, 2, 'b');
      push(SESSION, 3, 'c');
      return page([{ seq: 1, data: 'a' }, { seq: 2, data: 'b' }], 2);
    });
    render(<AgentTerminal sessionId={SESSION} />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    act(() => push(SESSION, 4, 'd'));
    expect(xterm.written).toEqual(['a', 'b', 'c', 'd']);
    expect(launch.page).toHaveBeenCalledWith(SESSION, 0);
  });

  it('says the Terminal is unavailable when the view cannot open', async () => {
    xterm.failToOpen = true;
    launch.page.mockResolvedValue(page([], 0));
    const view = render(<AgentTerminal sessionId={SESSION} />);
    expect(await view.findByRole('alert')).toHaveTextContent('This agent’s Terminal is unavailable.');
    expect(view.container.querySelector('.factory-agent__terminal')).toBeNull();
  });

  it('offers Retry when the view cannot open, which opens the view again', async () => {
    xterm.failToOpen = true;
    launch.page.mockResolvedValue(page([], 0));
    const view = render(<AgentTerminal sessionId={SESSION} />);
    await view.findByRole('alert');
    xterm.failToOpen = false;
    fireEvent.click(view.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    expect(view.queryByRole('alert')).toBeNull();
    expect(view.container.querySelector('.factory-agent__terminal')).not.toBeNull();
  });

  it("ignores another agent's output", async () => {
    launch.page.mockResolvedValue(page([], 0));
    render(<AgentTerminal sessionId={SESSION} />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    act(() => push('00000000-0000-4000-8000-000000000000', 1, 'other'));
    expect(xterm.written).toEqual([]);
  });

  it('sends its size and the typed input to the agent', async () => {
    launch.page.mockResolvedValue(page([], 0));
    render(<AgentTerminal sessionId={SESSION} />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    xterm.onData?.('y\r');
    expect(launch.write).toHaveBeenCalledWith(SESSION, 'y\r');
    await waitFor(() => expect(launch.resize).toHaveBeenCalledWith(SESSION, 80, 24));
  });

  it("registers a launch's typed line before its Enter reaches the agent, and holds later keys behind it", async () => {
    launch.page.mockResolvedValue(page([], 0));
    let release!: () => void;
    attest.mockImplementation(() => new Promise<void>((resolve) => { release = resolve; }));
    render(<AgentTerminal sessionId={SESSION} launchSeq={7} />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    const type = (key: string) => {
      xterm.onKey?.({ key, domEvent: { isTrusted: true } as KeyboardEvent });
      xterm.onData?.(key);
    };
    type('h');
    type('i');
    type('\r');
    type('x');
    expect(launch.write.mock.calls).toEqual([[SESSION, 'h', 7], [SESSION, 'i', 7]]);
    await waitFor(() => expect(attest).toHaveBeenCalledWith(expect.any(String), SESSION, 7, expect.objectContaining({ prompt: 'hi' })));
    await act(async () => { release(); });
    await waitFor(() => expect(launch.write.mock.calls).toEqual([[SESSION, 'h', 7], [SESSION, 'i', 7], [SESSION, '\r', 7], [SESSION, 'x', 7]]));
  });

  it('sends nothing while read-only, and drops a key that waited behind a typed line when the page turned read-only', async () => {
    launch.page.mockResolvedValue(page([], 0));
    let release!: () => void;
    attest.mockImplementation(() => new Promise<void>((resolve) => { release = resolve; }));
    const { rerender } = render(<AgentTerminal sessionId={SESSION} launchSeq={7} readOnly />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    const type = (key: string) => {
      xterm.onKey?.({ key, domEvent: { isTrusted: true } as KeyboardEvent });
      xterm.onData?.(key);
    };
    type('a');
    expect(launch.write).not.toHaveBeenCalled();
    rerender(<AgentTerminal sessionId={SESSION} launchSeq={7} />);
    type('h');
    type('\r');
    expect(launch.write.mock.calls).toEqual([[SESSION, 'h', 7]]);
    await waitFor(() => expect(attest).toHaveBeenCalledOnce());
    rerender(<AgentTerminal sessionId={SESSION} launchSeq={7} readOnly />);
    await act(async () => { release(); });
    rerender(<AgentTerminal sessionId={SESSION} launchSeq={7} />);
    await act(async () => { await Promise.resolve(); });
    expect(launch.write.mock.calls).toEqual([[SESSION, 'h', 7]]);
  });

  /* A plan's restart: the process that ends and the one that starts take
     none of the user's keys, pastes or clicks, but the starting one still
     gets xterm's answers to its queries. */
  it("sends none of the user's input with keys off, but passes xterm's answers to the program's queries on", async () => {
    launch.page.mockResolvedValue(page([], 0));
    const { rerender } = render(<AgentTerminal sessionId={SESSION} launchSeq={7} keysOff />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    const type = (key: string) => {
      xterm.onKey?.({ key, domEvent: { isTrusted: true } as KeyboardEvent });
      xterm.onData?.(key);
    };
    type('y');
    type('\r');
    /* Ctrl+F3 carries a cursor position's bytes, but its key is the user's. */
    type('\x1b[1;5R');
    /* A click and a focus change in Claude Code's view are the user's too. */
    xterm.onData?.('\x1b[<0;10;5M');
    xterm.onData?.('\x1b[I');
    xterm.onData?.('\x1b[?62;22c');
    xterm.onData?.('\x1b[12;1R');
    expect(launch.write.mock.calls).toEqual([[SESSION, '\x1b[?62;22c', 7], [SESSION, '\x1b[12;1R', 7]]);
    rerender(<AgentTerminal sessionId={SESSION} launchSeq={7} />);
    type('y');
    expect(launch.write.mock.calls.at(-1)).toEqual([SESSION, 'y', 7]);
  });

  it('sizes a shared PTY from the focused pane, including when the panes swap focus', async () => {
    launch.page.mockResolvedValue(page([], 0));
    const pane = (columns: number, focused: boolean) =>
      <div data-columns={columns}><AgentTerminal sessionId={SESSION} focused={focused} /></div>;
    const left = render(pane(60, true));
    await waitFor(() => expect(launch.resize).toHaveBeenCalledWith(SESSION, 60, 24));
    const right = render(pane(120, false));
    await waitFor(() => expect(launch.dataListeners.size).toBe(2));
    expect(launch.resize.mock.calls).toEqual([[SESSION, 60, 24]]);
    left.rerender(pane(60, false));
    right.rerender(pane(120, true));
    await waitFor(() => expect(launch.resize.mock.calls).toEqual([[SESSION, 60, 24], [SESSION, 120, 24]]));
  });

  it("passes on xterm's answers only from the focused pane while the agent shows in both, and from the other pane once it shows alone", async () => {
    launch.page.mockResolvedValue(page([], 0));
    const answer = '\x1b[1;1R';
    const focusedPane = render(<AgentTerminal sessionId={SESSION} />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    const focusedOnData = xterm.onData;
    render(<AgentTerminal sessionId={SESSION} focused={false} />);
    await waitFor(() => expect(xterm.onData).not.toBe(focusedOnData));
    xterm.onData?.(answer);
    expect(launch.write).not.toHaveBeenCalled();

    focusedPane.unmount();
    xterm.onData?.(answer);
    expect(launch.write).toHaveBeenCalledExactlyOnceWith(SESSION, answer);
  });

  it('replays a replacement process from its first chunk in the same mounted agent page', async () => {
    const agent: HostedAgentInfo = {
      sessionId: SESSION, launchSeq: 41, name: 'work', flowAgent: 'start_work', workItemId: '00000001-0000-4000-8000-000000000001',
      cliVersion: null, model: null, effort: null, ultracode: false, permissionMode: null,
      cwd: '/work', commit: null, running: true, exitCode: null,
    };
    launch.page.mockResolvedValueOnce(page([{ seq: 100, data: 'prior output' }], 100))
      .mockResolvedValueOnce(page([{ seq: 1, data: 'new prompt' }], 1));
    const view = render(<HostedAgentTerminal agent={agent} />);
    await waitFor(() => expect(xterm.written).toEqual(['prior output']));
    view.rerender(<HostedAgentTerminal agent={{ ...agent, launchSeq: 42 }} />);
    await waitFor(() => expect(xterm.written).toEqual(['prior output', 'new prompt']));
    act(() => push(SESSION, 2, 'new response'));
    expect(xterm.written.at(-1)).toBe('new response');
    expect(xterm.dispose).toHaveBeenCalledOnce();
    expect(launch.page.mock.calls).toEqual([[SESSION, 0], [SESSION, 0]]);
  });

  it("draws nothing from an earlier agent whose page answers after the view moved on", async () => {
    const OTHER = '7c1d2e3f-4a5b-4c6d-8e7f-901a2b3c4d5e';
    let answerFirst!: (page: TerminalPage) => void;
    launch.page.mockImplementation((sessionId: string) => (sessionId === SESSION
      ? new Promise<TerminalPage>((resolve) => { answerFirst = resolve; })
      : Promise.resolve(page([{ seq: 1, data: 'other' }], 1))));
    const view = render(<AgentTerminal sessionId={SESSION} />);
    await waitFor(() => expect(launch.page).toHaveBeenCalledWith(SESSION, 0));
    view.rerender(<AgentTerminal sessionId={OTHER} />);
    await waitFor(() => expect(xterm.written).toEqual(['other']));
    await act(async () => { answerFirst(page([{ seq: 1, data: 'late' }], 1)); });
    act(() => push(SESSION, 2, 'late-chunk'));
    expect(xterm.written).toEqual(['other']);
  });

  it("returns focus on Cmd+Esc to the element that had it, and a launch's agent gets no keystroke", async () => {
    launch.page.mockResolvedValue(page([], 0));
    const view = render(<div><button type="button">Work items</button><AgentTerminal sessionId={SESSION} launchSeq={7} /></div>);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    const before = view.getByRole('button', { name: 'Work items' });
    const textarea = view.container.querySelector<HTMLTextAreaElement>('.factory-agent__terminal textarea')!;
    before.focus();
    textarea.focus();

    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', metaKey: true, bubbles: true, cancelable: true }));
    expect(xterm.keyHandled).toBe(false);
    expect(document.activeElement).toBe(before);
    await act(async () => {});
    expect(launch.write).not.toHaveBeenCalled();
    expect(attest).not.toHaveBeenCalled();

    /* The mock passes a key the handler lets through to the agent. */
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(launch.write).toHaveBeenCalledWith(SESSION, '\x1b', 7);
  });

  it("opens a Claude Code agent's find bar, finds as the user types and on Enter, counts the matches, and Esc closes it", async () => {
    launch.page.mockResolvedValue(page([{ seq: 1, data: 'x' }], 1));
    const view = render(<AgentTerminal sessionId={SESSION} findable />);
    /* The bar listens once the terminal has drawn its replay. */
    await waitFor(() => {
      fireEvent.keyDown(window, findKey('f'));
      expect(view.getByRole('textbox', { name: 'Find' })).toBeInTheDocument();
    });
    const input = view.getByRole('textbox', { name: 'Find' });
    expect(input).toHaveFocus();
    expect(view.getByRole('search', { name: 'Find in the terminal' })).toBeVisible();
    fireEvent.change(input, { target: { value: 'cookie' } });
    await waitFor(() => expect(search.finds).toEqual([['next', 'cookie']]));
    act(() => search.results?.({ resultIndex: 1, resultCount: 4 }));
    expect(view.getByText('2 of 4')).toBeVisible();
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(search.finds.slice(1)).toEqual([['next', 'cookie'], ['previous', 'cookie']]);
    act(() => search.results?.({ resultIndex: -1, resultCount: 1000 }));
    expect(view.getByText('More than 1,000 matches')).toBeVisible();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(view.queryByRole('search')).toBeNull();
    expect(search.disposed).toBe(1);
    /* The find selected its match, so closing it drops that selection. */
    expect(xterm.cleared).toBe(1);
    /* Its close gives the terminal the keyboard, which its open didn't. */
    expect(xterm.focused).toBe(1);
    expect(launch.write).not.toHaveBeenCalled();
  });

  it("steps between Claude Code's prompts from the terminal, and the find key reaches neither the agent nor xterm", async () => {
    xterm.lines = ['', '❯ first ask', 'reply', '', '❯ second ask', 'reply', '────────────', '❯ draft', '────────────'];
    xterm.viewportY = 5;
    launch.page.mockResolvedValue(page([{ seq: 1, data: 'x' }], 1));
    const view = render(<AgentTerminal sessionId={SESSION} findable />);
    await waitFor(() => {
      fireEvent.keyDown(view.container.querySelector('textarea')!, findKey('ArrowUp'));
      expect(xterm.scrolledTo).toEqual([3]);
    });
    expect(xterm.keyHandled).toBe(false);
    const textarea = view.container.querySelector('textarea')!;
    fireEvent.keyDown(textarea, findKey('ArrowUp'));
    fireEvent.keyDown(textarea, findKey('ArrowDown'));
    fireEvent.keyDown(textarea, findKey('ArrowDown'));
    expect(xterm.scrolledTo).toEqual([3, 0, 3, 'bottom']);
    expect(launch.write).not.toHaveBeenCalled();
  });

  it('steps up from the bottom to the latest prompt first, then each earlier one, and back down', async () => {
    xterm.lines = ['', '❯ count n', 'n=1', 'n=2', '', '❯ count m', 'm=1', 'm=2', '', '❯ Say done.', 'done', '', '────────────', '❯ draft', '────────────', ''];
    xterm.baseY = 10;
    xterm.viewportY = 10;
    launch.page.mockResolvedValue(page([{ seq: 1, data: 'x' }], 1));
    const view = render(<AgentTerminal sessionId={SESSION} findable />);
    await waitFor(() => {
      fireEvent.keyDown(view.container.querySelector('textarea')!, findKey('ArrowUp'));
      expect(xterm.scrolledTo).toEqual([8]);
    });
    const textarea = view.container.querySelector('textarea')!;
    for (const key of ['ArrowUp', 'ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowDown']) fireEvent.keyDown(textarea, findKey(key));
    expect(xterm.scrolledTo).toEqual([8, 4, 0, 4, 8, 'bottom']);
  });

  it('steps on from a prompt the view could not scroll to its top at the end of the buffer', async () => {
    xterm.lines = ['', '❯ count n', 'n=1', 'n=2', '', '❯ count m', 'm=1', 'm=2', '', '❯ Say done.', 'done', '', '────────────', '❯ draft', '────────────', ''];
    xterm.baseY = 7;
    xterm.viewportY = 7;
    launch.page.mockResolvedValue(page([{ seq: 1, data: 'x' }], 1));
    const view = render(<AgentTerminal sessionId={SESSION} findable />);
    await waitFor(() => {
      fireEvent.keyDown(view.container.querySelector('textarea')!, findKey('ArrowUp'));
      expect(xterm.scrolledTo).toEqual([8]);
    });
    expect(xterm.viewportY).toBe(7);
    fireEvent.keyDown(view.container.querySelector('textarea')!, findKey('ArrowUp'));
    expect(xterm.scrolledTo).toEqual([8, 4]);
  });

  it("keeps the user's own selection when the find bar closes before it finds anything", async () => {
    launch.page.mockResolvedValue(page([{ seq: 1, data: 'x' }], 1));
    const view = render(<AgentTerminal sessionId={SESSION} findable />);
    await waitFor(() => {
      fireEvent.keyDown(window, findKey('f'));
      expect(view.getByRole('textbox', { name: 'Find' })).toBeInTheDocument();
    });
    await act(async () => {});
    fireEvent.keyDown(view.getByRole('textbox', { name: 'Find' }), { key: 'Escape' });
    expect(view.queryByRole('search')).toBeNull();
    expect(xterm.cleared).toBe(0);
  });

  /* A work item's Overview puts its document beside the terminal: the find
     key typed there stays the document's. */
  it('leaves the find key to a field outside the terminal, and opens the bar from the page around it', async () => {
    launch.page.mockResolvedValue(page([{ seq: 1, data: 'x' }], 1));
    const view = render(<div><textarea aria-label="Document" /><AgentTerminal sessionId={SESSION} findable /></div>);
    await waitFor(() => expect(view.container.querySelector('.factory-agent__terminal:not([inert])')).not.toBeNull());
    await act(async () => {});
    const doc = view.getByRole('textbox', { name: 'Document' });
    doc.focus();
    const typed = new KeyboardEvent('keydown', { ...findKey('f'), bubbles: true, cancelable: true });
    doc.dispatchEvent(typed);
    expect(typed.defaultPrevented).toBe(false);
    expect(view.queryByRole('search')).toBeNull();
    expect(document.activeElement).toBe(doc);
    fireEvent.keyDown(window, findKey('f'));
    expect(view.getByRole('search', { name: 'Find in the terminal' })).toBeVisible();
  });

  it('opens no find bar for a Terminal that offers none, and leaves the find key to the window', async () => {
    launch.page.mockResolvedValue(page([{ seq: 1, data: 'x' }], 1));
    const view = render(<AgentTerminal sessionId={SESSION} />);
    await waitFor(() => expect(view.container.querySelector('.factory-agent__terminal:not([inert])')).not.toBeNull());
    await act(async () => {});
    fireEvent.keyDown(window, findKey('f'));
    expect(view.queryByRole('search')).toBeNull();
  });

  it('stops listening when it unmounts, and leaves the agent running', async () => {
    launch.page.mockResolvedValue(page([], 0));
    const view = render(<AgentTerminal sessionId={SESSION} />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    view.unmount();
    expect(launch.dataListeners.size).toBe(0);
    expect(launch.write).not.toHaveBeenCalled();
  });
});

describe("an image pasted or dropped into an agent's Terminal", () => {
  const PROJECT = '75ede942-5d41-457a-83bb-ac8ca2a5ec20';
  const STORED = "/Users/me/Library/Cowork/alpha/library/images/it's 0b6c.png";
  /* STORED as one shell word, then a space, in one bracketed paste. */
  const TYPED = "\x1b[200~'/Users/me/Library/Cowork/alpha/library/images/it'\\''s 0b6c.png' \x1b[201~";

  function image(name = 'shot.png', type = 'image/png', size = 2048): File {
    const file = new File([new Uint8Array(8)], name, { type });
    Object.defineProperty(file, 'size', { value: size });
    return file;
  }

  /* A paste's clipboard or a drop's transfer as Chromium fills it. */
  function transfer(files: readonly File[], strings: Record<string, string> = {}) {
    const items = [
      ...files.map(file => ({ kind: 'file', type: file.type, getAsFile: () => file, getAsString: () => {} })),
      ...Object.keys(strings).map(type => ({ kind: 'string', type, getAsFile: () => null, getAsString: () => {} })),
    ];
    return {
      files, items, types: [...(files.length > 0 ? ['Files'] : []), ...Object.keys(strings)],
      getData: (type: string) => strings[type] ?? '',
    };
  }

  /* A store that answers when the test says. */
  function heldStore() {
    let answer!: (result: unknown) => void;
    store.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    return (absolutePath = STORED) => act(async () => { answer({ ok: true, link: 'images/0b6c.png', absolutePath }); });
  }

  async function open(props: Partial<Parameters<typeof AgentTerminal>[0]> = {}) {
    launch.page.mockResolvedValue(page([], 0));
    const view = render(<AgentTerminal sessionId={SESSION} launchSeq={7} projectId={PROJECT} {...props} />);
    await waitFor(() => expect(view.container.querySelector('.factory-agent__terminal:not([inert])')).not.toBeNull());
    await act(async () => {});
    const textarea = view.container.querySelector('textarea')!;
    /* What xterm's own paste listener on its textarea would get. */
    const xtermPaste = vi.fn();
    textarea.addEventListener('paste', xtermPaste);
    const line = () => view.container.querySelector('.factory-agent__image-line')!.textContent;
    /* Each answers whether the Terminal took the event, once the uploads it started began. */
    const paste = async (files: readonly File[], strings: Record<string, string> = {}) => {
      let taken = false;
      await act(async () => { taken = !fireEvent.paste(textarea, { clipboardData: transfer(files, strings) }); });
      return taken;
    };
    const drop = async (files: readonly File[], strings: Record<string, string> = {}) => {
      let taken = false;
      await act(async () => { taken = !fireEvent.drop(textarea, { dataTransfer: transfer(files, strings) }); });
      return taken;
    };
    return { view, xtermPaste, line, paste, drop };
  }

  const written = () => launch.write.mock.calls.map(([, data]) => data as string);

  it("stops xterm's paste of an image on macOS, saves it, and types its quoted path in a bracketed paste, with no Enter", async () => {
    xterm.bracketed = true;
    const answer = heldStore();
    const terminal = await open();
    const shot = image();
    expect(await terminal.paste([shot])).toBe(true);
    expect(terminal.xtermPaste).not.toHaveBeenCalled();
    expect(store).toHaveBeenCalledWith(PROJECT, shot);
    expect(terminal.line()).toBe('Saving image…');
    expect(launch.write).not.toHaveBeenCalled();
    await answer();
    expect(launch.write.mock.calls).toEqual([[SESSION, TYPED, 7]]);
    expect(terminal.line()).toBe('');
    expect(written().join('')).not.toMatch(/[\r\n]/);
  });

  it('types the paths of several images in one paste, one bracketed paste each, in order', async () => {
    xterm.bracketed = true;
    store.mockImplementation(async (_project: string, file: File) => ({ ok: true, link: 'images/x.png', absolutePath: `/lib/images/${file.name}` }));
    const terminal = await open();
    await terminal.paste([image('a.png'), image('b.png')]);
    await waitFor(() => expect(written()).toEqual(["\x1b[200~'/lib/images/a.png' \x1b[201~", "\x1b[200~'/lib/images/b.png' \x1b[201~"]));
  });

  it("leaves a paste of text, and a Finder copy of a PDF, to xterm as before", async () => {
    xterm.bracketed = true;
    const terminal = await open();
    expect(await terminal.paste([], { 'text/plain': 'hello' })).toBe(false);
    expect(await terminal.paste([new File(['%PDF'], 'notes.pdf', { type: 'application/pdf' })], { 'text/plain': 'notes.pdf' })).toBe(false);
    expect(await terminal.paste([image(), new File(['%PDF'], 'notes.pdf', { type: 'application/pdf' })])).toBe(false);
    expect(terminal.xtermPaste).toHaveBeenCalledTimes(3);
    expect(store).not.toHaveBeenCalled();
  });

  /* Windows and Linux keep their paste as it is, and take images by drop only. */
  it('leaves a paste of an image to xterm off macOS', async () => {
    platform.mac = false;
    xterm.bracketed = true;
    const terminal = await open();
    expect(await terminal.paste([image()])).toBe(false);
    expect(terminal.xtermPaste).toHaveBeenCalledTimes(1);
    expect(store).not.toHaveBeenCalled();
  });

  it('keeps Ctrl+V for the program, and Cmd+V for the window’s paste', () => {
    expect(terminalKeyAction({ key: 'v', metaKey: false }, false)).toBe('terminal');
    expect(terminalKeyAction({ key: 'v', metaKey: true }, false)).toBe('window');
  });

  /* A shell, a startup screen or a permission prompt has bracketed paste
     off, so nothing is typed there, and nothing can answer the prompt. */
  it('types nothing and says the agent is not at its prompt while bracketed paste is off', async () => {
    const terminal = await open();
    expect(await terminal.paste([image()])).toBe(true);
    expect(terminal.xtermPaste).not.toHaveBeenCalled();
    expect(store).not.toHaveBeenCalled();
    expect(terminal.line()).toBe('The agent isn’t at its prompt. Add the image again when it is.');
    expect(launch.write).not.toHaveBeenCalled();
  });

  it('types nothing when a permission prompt opens while the image saves', async () => {
    xterm.bracketed = true;
    const answer = heldStore();
    const terminal = await open();
    await terminal.paste([image()]);
    xterm.bracketed = false;
    await answer();
    expect(launch.write).not.toHaveBeenCalled();
    expect(terminal.line()).toBe('The agent isn’t at its prompt. Add the image again when it is.');
  });

  it('types nothing and says so when the agent stops while the image saves', async () => {
    xterm.bracketed = true;
    const answer = heldStore();
    const terminal = await open();
    await terminal.paste([image()]);
    terminal.view.rerender(<AgentTerminal sessionId={SESSION} launchSeq={7} projectId={PROJECT} running={false} />);
    await answer();
    expect(launch.write).not.toHaveBeenCalled();
    expect(terminal.line()).toBe('The agent stopped, so the image wasn’t added.');
  });

  it('types nothing into a read-only Terminal', async () => {
    xterm.bracketed = true;
    const terminal = await open({ readOnly: true });
    await terminal.paste([image()]);
    expect(store).not.toHaveBeenCalled();
    expect(terminal.line()).toBe('The agent isn’t at its prompt. Add the image again when it is.');
  });

  it('refuses a path with a control character', async () => {
    xterm.bracketed = true;
    const answer = heldStore();
    const terminal = await open();
    await terminal.paste([image()]);
    await answer('/Users/me/al\x1b[201~pha/images/0b6c.png');
    expect(launch.write).not.toHaveBeenCalled();
    expect(terminal.line()).toBe('The image was saved, but its folder’s path holds a character that can’t be typed, so it wasn’t added.');
  });

  it('refuses an image over the limit at once, and clears the refusal at the next key', async () => {
    xterm.bracketed = true;
    const terminal = await open();
    await terminal.paste([image('huge.png', 'image/png', 200 * 1024 * 1024)]);
    expect(store).not.toHaveBeenCalled();
    expect(terminal.line()).toMatch(/^That image is 200 MB\./);
    act(() => { xterm.onKey?.({ key: 'a', domEvent: { isTrusted: true } as KeyboardEvent }); });
    expect(terminal.line()).toBe('');
  });

  /* A typed span can become a Memory rule's quote, so the path is never one. */
  it("attests the path as pasted, never typed, when the user's Enter submits it", async () => {
    xterm.bracketed = true;
    const answer = heldStore();
    attest.mockResolvedValue(undefined);
    const terminal = await open();
    await terminal.paste([image()]);
    await answer();
    const type = (key: string) => {
      xterm.onKey?.({ key, domEvent: { isTrusted: true } as KeyboardEvent });
      xterm.onData?.(key);
    };
    act(() => { type('!'); type('\r'); });
    const path = "'/Users/me/Library/Cowork/alpha/library/images/it'\\''s 0b6c.png' ";
    await waitFor(() => expect(attest).toHaveBeenCalledWith(expect.any(String), SESSION, 7, {
      prompt: path + '!', spans: [{ start: 0, end: path.length, origin: 'pasted' }, { start: path.length, end: path.length + 1, origin: 'typed' }],
    }));
    await waitFor(() => expect(written().at(-1)).toBe('\r'));
  });

  it("types a dropped image's path, and moves focus into the Terminal", async () => {
    xterm.bracketed = true;
    const answer = heldStore();
    const terminal = await open();
    const focused = xterm.focused;
    expect(await terminal.drop([image()])).toBe(true);
    expect(xterm.focused).toBe(focused + 1);
    expect(terminal.line()).toBe('Saving image…');
    await answer();
    expect(launch.write.mock.calls).toEqual([[SESSION, TYPED, 7]]);
  });

  it('refuses a dropped PDF as unsupported, and the PDF beside a dropped image', async () => {
    xterm.bracketed = true;
    const terminal = await open();
    const pdf = new File(['%PDF'], 'notes.pdf', { type: 'application/pdf' });
    expect(await terminal.drop([pdf])).toBe(true);
    expect(store).not.toHaveBeenCalled();
    expect(terminal.line()).toBe('Only PNG, JPEG, GIF and WebP images can be added.');
    const answer = heldStore();
    await terminal.drop([image(), pdf]);
    await answer();
    expect(launch.write.mock.calls).toEqual([[SESSION, TYPED, 7]]);
    expect(terminal.line()).toBe('Only PNG, JPEG, GIF and WebP images can be added.');
  });

  it('takes a drag of files with a copy, and leaves a drag of text alone', async () => {
    const terminal = await open();
    const textarea = terminal.view.container.querySelector('textarea')!;
    const files = createEvent.dragOver(textarea, { dataTransfer: transfer([image()]) });
    fireEvent(textarea, files);
    expect(files.defaultPrevented).toBe(true);
    expect((files as DragEvent).dataTransfer!.dropEffect).toBe('copy');
    expect(fireEvent.dragOver(textarea, { dataTransfer: transfer([], { 'text/plain': 'words' }) })).toBe(true);
    expect(await terminal.drop([], { 'text/plain': 'words' })).toBe(false);
  });

  it('takes no image before the page knows its project', async () => {
    xterm.bracketed = true;
    const terminal = await open({ projectId: null });
    expect(await terminal.paste([image()])).toBe(false);
    expect(await terminal.drop([image()])).toBe(false);
    expect(store).not.toHaveBeenCalled();
  });

  it('types nothing once the Terminal closes while the image saves', async () => {
    xterm.bracketed = true;
    const answer = heldStore();
    const terminal = await open();
    await terminal.paste([image()]);
    terminal.view.unmount();
    await answer();
    expect(launch.write).not.toHaveBeenCalled();
  });

  /* A relaunch makes a new source for the Terminal, so the old launch's
     intake stops, and the path never reaches the new launch. */
  it('types nothing into a new launch that started while the image saved', async () => {
    xterm.bracketed = true;
    const answer = heldStore();
    const terminal = await open();
    await terminal.paste([image()]);
    terminal.view.rerender(<AgentTerminal sessionId={SESSION} launchSeq={8} projectId={PROJECT} />);
    await answer();
    expect(launch.write).not.toHaveBeenCalled();
  });
});

/* Claude Code's permission prompt takes Enter as Yes, so only the user's own
   move to the Terminal gives it the keyboard. */
describe("an agent's Terminal and the keyboard", () => {
  let keyboard: TerminalKeyboard;
  beforeEach(() => {
    keyboard = new TerminalKeyboard();
    launch.page.mockResolvedValue(page([], 0));
  });
  afterEach(() => keyboard.drop());

  const tab = (launchSeq = 7, props: Partial<Parameters<typeof AgentTerminal>[0]> = {}) =>
    <div><button type="button">Elsewhere</button>
      <AgentTerminal key={launchSeq} sessionId={SESSION} launchSeq={launchSeq} keyboard={keyboard} {...props} /></div>;
  const opened = async (container: HTMLElement) => {
    await waitFor(() => expect(container.querySelector('.factory-agent__terminal:not([inert]) textarea')).not.toBeNull());
    await act(async () => {});
  };
  const input = (container: HTMLElement) => container.querySelector<HTMLTextAreaElement>('.factory-agent__terminal textarea')!;

  it('opens without taking the keyboard, on a page and with none', async () => {
    const view = render(tab());
    await opened(view.container);
    view.rerender(<AgentTerminal sessionId={SESSION} />);
    await opened(view.container);
    expect(xterm.focused).toBe(0);
  });

  it('takes the keyboard on each press of the pill while it shows', async () => {
    const view = render(tab());
    await opened(view.container);
    act(() => keyboard.press());
    expect(xterm.focused).toBe(1);
    act(() => keyboard.press());
    expect(xterm.focused).toBe(2);
  });

  it('takes the keyboard once it has loaded after a press of the pill, and only once', async () => {
    keyboard.press();
    const view = render(tab());
    await opened(view.container);
    expect(xterm.focused).toBe(1);
    view.rerender(tab(8));
    await opened(view.container);
    expect(xterm.focused).toBe(1);
  });

  it('waits for the view that hides it to go after a press of the pill', async () => {
    const view = render(tab(7, { focused: false }));
    await opened(view.container);
    act(() => keyboard.press());
    expect(xterm.focused).toBe(0);
    view.rerender(tab(7, { focused: true }));
    expect(xterm.focused).toBe(1);
  });

  it.each([
    ['pressed a key', (button: HTMLElement) => { fireEvent.keyDown(button, { key: 'k' }); }],
    ['pressed the pointer', (button: HTMLElement) => { fireEvent.pointerDown(button); }],
    ['moved focus', (button: HTMLElement) => { button.focus(); }],
  ])('leaves the keyboard to a user who %s after the pill and before the Terminal came', async (_name, move) => {
    const view = render(<button type="button">Elsewhere</button>);
    keyboard.press();
    move(view.getByRole('button', { name: 'Elsewhere' }));
    view.rerender(tab());
    await opened(view.container);
    expect(xterm.focused).toBe(0);
  });

  it('gives a relaunch the keyboard the launch before it held, through keys typed while it loads', async () => {
    const view = render(tab());
    await opened(view.container);
    input(view.container).focus();
    view.rerender(tab(8));
    fireEvent.keyDown(document.body, { key: 'a' });
    await opened(view.container);
    expect(xterm.focused).toBe(1);
  });

  it('leaves the keyboard where it is on a relaunch the user was not typing to', async () => {
    const view = render(tab());
    await opened(view.container);
    view.getByRole('button', { name: 'Elsewhere' }).focus();
    view.rerender(tab(8));
    await opened(view.container);
    expect(xterm.focused).toBe(0);
  });

  it("gives another agent's Terminal none of the keyboard the last one held", async () => {
    const view = render(tab());
    await opened(view.container);
    input(view.container).focus();
    view.rerender(tab(8, { sessionId: 'c0000000-0000-4000-8000-000000000003' }));
    await opened(view.container);
    expect(xterm.focused).toBe(0);
  });

  it('forgets the pill once the page closes', () => {
    keyboard.press();
    keyboard.drop();
    expect(keyboard.take(SESSION)).toBe(false);
  });
});
