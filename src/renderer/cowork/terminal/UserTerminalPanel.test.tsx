import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TerminalChunk, TerminalPage } from '../../../shared/factory-launch';
import type { UserTerminalBridge, UserTerminalForeground, UserTerminalList, UserTerminalSettings, UserTerminalTab } from '../../../shared/user-terminal';

const xterm = vi.hoisted(() => ({
  written: [] as string[],
  options: {} as Record<string, unknown>,
  mounted: 0,
  focus: vi.fn(),
  blur: vi.fn(),
  keyHandler: null as ((event: KeyboardEvent) => boolean) | null,
  /* The newest view's input handler, which sends what xterm reads to the process. */
  onData: null as ((data: string) => void) | null,
  failToOpen: false,
}));

const { CURSOR_QUERY, CURSOR_ANSWER } = vi.hoisted(() => ({
  /* A cursor position query, and xterm's answer to it. */
  CURSOR_QUERY: '\x1b[6n',
  CURSOR_ANSWER: '\x1b[1;1R',
}));

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    /* Like xterm, it has the strings a screen reader hears, which the view sets. */
    static strings = { promptLabel: '', tooMuchOutput: '' };
    cols = 80;
    rows = 24;
    options: Record<string, unknown>;
    constructor(options: Record<string, unknown>) {
      if (xterm.failToOpen) throw new Error('xterm failed to load');
      this.options = { ...options };
      xterm.options = this.options;
      xterm.mounted += 1;
    }
    loadAddon() {}
    open() {}
    focus() { xterm.focus(); }
    blur() { xterm.blur(); }
    attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) { xterm.keyHandler = handler; }
    onData(handler: (data: string) => void) {
      xterm.onData = handler;
      return { dispose() {} };
    }
    hasSelection() { return false; }
    getSelection() { return ''; }
    /* Like xterm, it parses a write later, answers a cursor position query
       through onData while it parses, then calls the write's callback. */
    write(data: string, callback?: () => void) {
      xterm.written.push(data);
      queueMicrotask(() => {
        if (data.includes(CURSOR_QUERY)) xterm.onData?.(CURSOR_ANSWER);
        callback?.();
      });
    }
    resize(cols: number, rows: number) { this.cols = cols; this.rows = rows; }
    dispose() {}
  },
}));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));

const settingsBridge = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('../../platform/host', () => ({
  get userTerminal() { return settingsBridge.current; },
  host: { isMac: () => true, get userTerminal() { return settingsBridge.current; } },
}));

import { changeLocale } from '../../lib/i18n';
import { host } from '../../platform/host';
import { Modal } from '../components/ui/Modal';
import { TERMINAL_HEIGHT, terminalHeight } from './panelState';
import { resetTerminalPanel } from './panelStateForTests';
import { resetTerminalSettings } from './terminalSettings';
import { useWaitForSignInTab } from './signInTab';
import { terminalChord, UserTerminalDock } from './UserTerminalPanel';
import { UserTerminalToggle } from './UserTerminalToggle';

const HOME = '/Users/me';
const SETTINGS: UserTerminalSettings = { loginShell: '/bin/bash', shells: ['/bin/bash', '/bin/zsh'], defaultShell: null, screenReaderMode: false };
const IDLE: UserTerminalForeground = { kind: 'idle' };
const EMPTY_PAGE: TerminalPage = { items: [], firstSeq: 0, nextSeq: 0, status: 'running', exitCode: null };
/* A new run's buffer that holds only the shell's first output: a query. */
const QUERY_PAGE: TerminalPage = { items: [{ seq: 1, data: CURSOR_QUERY }], firstSeq: 1, nextSeq: 1, status: 'running', exitCode: null };

function tab(overrides: Partial<UserTerminalTab> & { id: string }): UserTerminalTab {
  return { run: 1, folder: `${HOME}/Projects/cowork`, shell: '/bin/zsh', name: null, restored: false, state: { kind: 'running' }, ...overrides };
}

/* A promise the test settles. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function fakeBridge(tabs: UserTerminalTab[]) {
  let list: UserTerminalList = { tabs, home: HOME };
  const changed = new Set<(list: UserTerminalList) => void>();
  const toggles = new Set<() => void>();
  const newTabs = new Set<() => void>();
  const shows = new Set<(id: string) => void>();
  const data = new Set<(id: string, run: number, chunk: TerminalChunk) => void>();
  const push = (next: UserTerminalList) => {
    list = next;
    for (const listener of changed) listener(next);
  };
  const openTab = async (folder: string): Promise<UserTerminalTab | null> => {
    const opened = tab({ id: `t${list.tabs.length + 1}`, folder, state: { kind: 'opening' } });
    push({ ...list, tabs: [...list.tabs, opened] });
    return opened;
  };
  const bridge = {
    list: vi.fn(async () => list),
    open: vi.fn(openTab),
    restart: vi.fn(async (): Promise<UserTerminalTab | null> => null),
    /* Like desktop main, it refuses a tab that is already gone. */
    close: vi.fn(async (id: string) => {
      if (!list.tabs.some((t) => t.id === id)) return false;
      push({ ...list, tabs: list.tabs.filter((t) => t.id !== id) });
      return true;
    }),
    rename: vi.fn(async (id: string, name: string | null) => list.tabs.find((t) => t.id === id) ? { ...tab({ id }), name } : null),
    foreground: vi.fn(async (): Promise<UserTerminalForeground> => IDLE),
    page: vi.fn(async (): Promise<TerminalPage | null> => EMPTY_PAGE),
    write: vi.fn(),
    resize: vi.fn(),
    chooseFolder: vi.fn(async () => '/tmp'),
    settings: vi.fn(async () => SETTINGS),
    restoredCount: vi.fn(async () => 0),
    changeSettings: vi.fn(async () => SETTINGS),
    setAvailable: vi.fn(),
    onData: (callback: (id: string, run: number, chunk: TerminalChunk) => void) => { data.add(callback); return () => { data.delete(callback); }; },
    onChanged: (callback: (next: UserTerminalList) => void) => { changed.add(callback); return () => { changed.delete(callback); }; },
    onToggle: (callback: () => void) => { toggles.add(callback); return () => { toggles.delete(callback); }; },
    onNewTab: (callback: () => void) => { newTabs.add(callback); return () => { newTabs.delete(callback); }; },
    onShowTab: (callback: (id: string) => void) => { shows.add(callback); return () => { shows.delete(callback); }; },
    focusWindow: vi.fn(),
  } satisfies UserTerminalBridge;
  return {
    bridge, push,
    /* A chunk of a tab's run as desktop main sends it. */
    emit: (id: string, run: number, chunk: TerminalChunk) => { for (const listener of data) listener(id, run, chunk); },
    toggle: () => { for (const listener of toggles) listener(); },
    newTab: () => { for (const listener of newTabs) listener(); },
    /* Desktop main's word to show a tab. */
    showTab: (id: string) => { for (const listener of shows) listener(id); },
  };
}

const PROJECT = { name: 'cowork', path: `${HOME}/Projects/cowork` };
const OTHER = { name: 'cowork-server', path: `${HOME}/Projects/cowork-server` };

type Fake = ReturnType<typeof fakeBridge>;

function mountDock(fake: Fake, { available = true, project = PROJECT as typeof PROJECT | null } = {}) {
  settingsBridge.current = fake.bridge;
  const view = render(<UserTerminalDock available={available} project={project} projects={[PROJECT, OTHER]} bridge={fake.bridge} />);
  return { ...fake, view };
}

function renderDock(tabs: UserTerminalTab[], options: { available?: boolean; project?: typeof PROJECT | null } = {}) {
  return mountDock(fakeBridge(tabs), options);
}

/* The panel's tab buttons, in strip order. */
async function tabButtons() {
  const strip = await screen.findByRole('list', { name: 'Terminal tabs' });
  return within(strip).getAllByRole('listitem').map((item) => within(item).getAllByRole('button')[0]);
}

function startHidden() {
  resetTerminalPanel({ shown: false });
}

beforeEach(() => {
  resetTerminalPanel({ shown: true });
  resetTerminalSettings();
  xterm.written = [];
  xterm.mounted = 0;
  xterm.focus.mockClear();
  xterm.blur.mockClear();
  xterm.keyHandler = null;
  xterm.onData = null;
  xterm.failToOpen = false;
});

/* Elements a test adds beside the panel, removed after it. */
const added: HTMLElement[] = [];
function addToBody<T extends HTMLElement>(element: T): T {
  document.body.appendChild(element);
  added.push(element);
  return element;
}

afterEach(() => {
  window.localStorage.clear();
  for (const element of added.splice(0)) element.remove();
});

/* A modal dialog beside the panel, with focus on a button inside it. */
function focusInModal(): HTMLButtonElement {
  const dialog = addToBody(document.createElement('div'));
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  const inside = document.createElement('button');
  dialog.appendChild(inside);
  inside.focus();
  return inside;
}

describe('terminalChord', () => {
  it('takes Cmd+J and Cmd+T alone, and nothing else', () => {
    const chord = (init: Partial<KeyboardEvent>) => terminalChord({
      key: 'j', code: '', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, defaultPrevented: false, ...init,
    });
    expect(chord({ metaKey: true })).toBe('toggle');
    expect(chord({ key: 'T', metaKey: true })).toBe('new');
    expect(chord({})).toBeNull();
    expect(chord({ metaKey: true, shiftKey: true })).toBeNull();
    expect(chord({ metaKey: true, altKey: true })).toBeNull();
    expect(chord({ ctrlKey: true })).toBeNull();
    expect(chord({ metaKey: true, defaultPrevented: true })).toBeNull();
    expect(chord({ key: 'k', metaKey: true })).toBeNull();
  });

  it('takes Ctrl+` and Ctrl+Shift+` alone off a Mac, by the key\'s place, and leaves Ctrl+J and Ctrl+T to the shell', () => {
    const chord = (init: Partial<KeyboardEvent>, mac = false) => terminalChord({
      key: '`', code: 'Backquote', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false, defaultPrevented: false, ...init,
    }, mac);
    expect(chord({})).toBe('toggle');
    expect(chord({ key: '~', shiftKey: true })).toBe('new');
    expect(chord({ key: '^' })).toBe('toggle');
    expect(chord({ ctrlKey: false })).toBeNull();
    expect(chord({ altKey: true })).toBeNull();
    expect(chord({ metaKey: true })).toBeNull();
    expect(chord({ defaultPrevented: true })).toBeNull();
    for (const [key, code] of [['j', 'KeyJ'], ['t', 'KeyT']]) {
      expect(chord({ key, code })).toBeNull();
      expect(chord({ key, code, ctrlKey: false, metaKey: true })).toBeNull();
    }
    expect(chord({}, true)).toBeNull();
  });
});

describe('UserTerminalDock', () => {
  it('shows nothing, reads nothing and takes no keys while the factory route does not answer', async () => {
    const { bridge, view } = renderDock([tab({ id: 't1' })], { available: false });
    expect(view.container).toBeEmptyDOMElement();
    expect(bridge.setAvailable).toHaveBeenCalledWith(false);
    expect(bridge.list).not.toHaveBeenCalled();
    expect(bridge.settings).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 't', metaKey: true });
    expect(bridge.open).not.toHaveBeenCalled();
  });

  it('lists the tabs, which starts the saved shells, only once the panel first shows', async () => {
    startHidden();
    const { bridge, view } = renderDock([tab({ id: 't1', restored: true })]);
    await waitFor(() => expect(bridge.settings).toHaveBeenCalled());
    expect(view.container).toBeEmptyDOMElement();
    expect(bridge.list).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'j', metaKey: true });
    await waitFor(() => expect(bridge.list).toHaveBeenCalledOnce());
    fireEvent.keyDown(window, { key: 'j', metaKey: true });
    fireEvent.keyDown(window, { key: 'j', metaKey: true });
    expect(bridge.list).toHaveBeenCalledOnce();
  });

  it("draws in Factory's Terminal slot, nothing before the slot mounts, and keeps the active tab across the move", async () => {
    const fake = fakeBridge([tab({ id: 't1' }), tab({ id: 't2', folder: '/tmp' })]);
    settingsBridge.current = fake.bridge;
    const slot = document.createElement('div');
    document.body.appendChild(slot);
    const dock = (where?: HTMLElement | null) =>
      <UserTerminalDock available project={PROJECT} projects={[PROJECT, OTHER]} bridge={fake.bridge} slot={where} />;
    const view = render(dock());
    fireEvent.click(await screen.findByRole('button', { name: 'zsh · tmp' }));
    view.rerender(dock(null));
    expect(document.querySelector('.user-terminal')).toBeNull();
    view.rerender(dock(slot));
    expect(view.container).toBeEmptyDOMElement();
    expect(slot.querySelector('.user-terminal')).not.toBeNull();
    expect(within(slot).getByRole('button', { name: 'zsh · tmp' })).toHaveAttribute('aria-current', 'true');
    /* Factory draws its own resize handle above the slot. */
    expect(screen.queryByRole('separator', { name: 'Resize Terminal' })).toBeNull();
    view.rerender(dock());
    expect(slot).toBeEmptyDOMElement();
    expect(within(view.container).getByRole('button', { name: 'zsh · tmp' })).toHaveAttribute('aria-current', 'true');
    expect(within(view.container).getByRole('separator', { name: 'Resize Terminal' })).toBeInTheDocument();
    slot.remove();
  });

  it("resizes the panel in place with the handle above it, at the height Factory's Terminal slot shares", async () => {
    const { view } = renderDock([tab({ id: 't1' })]);
    const handle = await screen.findByRole('separator', { name: 'Resize Terminal' });
    expect(handle.nextElementSibling).toBe(screen.getByRole('region', { name: 'Terminal' }));
    const frame = view.container.querySelector<HTMLElement>('.user-terminal-dock')!;
    expect(frame.style.getPropertyValue('--user-terminal-height')).toBe(`${TERMINAL_HEIGHT.initial}px`);
    fireEvent.keyDown(handle, { key: 'ArrowUp' });
    expect(terminalHeight.get()).toBe(TERMINAL_HEIGHT.initial + 16);
    expect(frame.style.getPropertyValue('--user-terminal-height')).toBe(`${TERMINAL_HEIGHT.initial + 16}px`);
    expect(window.localStorage.getItem('cowork.userTerminal.height')).toBe(String(TERMINAL_HEIGHT.initial + 16));
    fireEvent.keyDown(handle, { key: 'Home' });
    expect(frame.style.getPropertyValue('--user-terminal-height')).toBe('160px');
    fireEvent.keyDown(handle, { key: 'End' });
    expect(frame.style.getPropertyValue('--user-terminal-height')).toBe('520px');
    /* A drag sizes the panel to the frame's bottom edge. */
    vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 800));
    Object.assign(handle, { hasPointerCapture: () => true, setPointerCapture: () => {} });
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 450 });
    expect(terminalHeight.get()).toBe(350);
    expect(frame.style.getPropertyValue('--user-terminal-height')).toBe('350px');
  });

  it('shows a shell a signal ended with its signal, on the tab and under its terminal, and in a failed tab', async () => {
    const user = userEvent.setup();
    renderDock([
      tab({ id: 't1', name: 'one', state: { kind: 'exited', exitCode: 0, signal: 9 } }),
      tab({ id: 't2', name: 'two', state: { kind: 'failed', exitCode: 0, signal: 15 } }),
    ]);
    const buttons = await tabButtons();
    expect(buttons.map((t) => t.textContent)).toEqual(['oneexited (signal 9)', 'twoexited (signal 15)']);
    expect(screen.getByText('Process exited (signal 9)')).toBeInTheDocument();
    expect(screen.queryByText(/code 0/)).toBeNull();
    await user.click(buttons[1]);
    expect(await screen.findByText('Process exited (signal 15)')).toHaveClass('user-terminal__detail');
    expect(screen.queryByText(/code 0/)).toBeNull();
  });

  it("says a tab's folder isn't there, in place of the shell and its code, with Retry", async () => {
    const user = userEvent.setup();
    const { bridge } = renderDock([
      tab({ id: 't1', folder: `${HOME}/Projects/gone`, state: { kind: 'failed', exitCode: null, missingFolder: true } }),
    ]);
    expect(await screen.findByText('Couldn’t open the terminal.')).toBeInTheDocument();
    expect(screen.getByText('~/Projects/gone isn’t there.')).toBeInTheDocument();
    expect(screen.queryByText(/zsh/, { selector: '.user-terminal__detail' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(bridge.restart).toHaveBeenCalledWith('t1');
  });

  it("says the app can't read a tab's folder, in place of the shell, with Retry", async () => {
    renderDock([
      tab({ id: 't1', folder: `${HOME}/Documents/locked`, state: { kind: 'failed', exitCode: null, unreadableFolder: true } }),
    ]);
    expect(await screen.findByText('Couldn’t open the terminal.')).toBeInTheDocument();
    expect(screen.getByText('Cowork can’t read ~/Documents/locked.')).toBeInTheDocument();
    expect(screen.queryByText(/zsh/, { selector: '.user-terminal__detail' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('labels each tab "shell · folder", a renamed tab by its name, and an exited tab with its code', async () => {
    renderDock([
      tab({ id: 't1' }),
      tab({ id: 't2', folder: HOME, name: 'auth' }),
      tab({ id: 't3', folder: '/tmp', state: { kind: 'exited', exitCode: 1 } }),
      tab({ id: 't4', folder: HOME }),
    ]);
    const buttons = await tabButtons();
    expect(buttons.map((t) => t.textContent)).toEqual(['zsh · cowork', 'auth', 'zsh · tmpexited (code 1)', 'zsh · ~']);
    expect(buttons[0]).toHaveAttribute('aria-current', 'true');
    expect(buttons[1]).not.toHaveAttribute('aria-current');
    expect(within(buttons[1]).getByText('auth')).toHaveAttribute('title', 'auth');
  });

  it('opens New terminal in the current project, else the home folder', async () => {
    const user = userEvent.setup();
    const { bridge, view } = renderDock([]);
    await user.click(await screen.findByRole('button', { name: 'New terminal (⌘T)' }));
    expect(bridge.open).toHaveBeenCalledWith(`${HOME}/Projects/cowork`);
    view.unmount();
    const other = renderDock([], { project: null });
    await user.click(await screen.findByRole('button', { name: 'New terminal (⌘T)' }));
    expect(other.bridge.open).toHaveBeenCalledWith(HOME);
  });

  it('opens New terminal in the home folder, and says so, when the project folder fails', async () => {
    const user = userEvent.setup();
    const { bridge } = renderDock([]);
    bridge.open.mockResolvedValueOnce(null);
    await user.click(await screen.findByRole('button', { name: 'New terminal (⌘T)' }));
    await waitFor(() => expect(bridge.open).toHaveBeenLastCalledWith(HOME));
    expect(bridge.open.mock.calls).toEqual([[`${HOME}/Projects/cowork`], [HOME]]);
    expect(await screen.findByText('Couldn’t open a terminal in ~/Projects/cowork, so it opened in your home folder.')).toHaveAttribute('role', 'status');
    expect((await tabButtons()).map((t) => t.textContent)).toEqual(['zsh · ~']);
  });

  it('says New terminal failed when neither folder opens, or the bridge rejects', async () => {
    const user = userEvent.setup();
    const { bridge } = renderDock([]);
    bridge.open.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    await user.click(await screen.findByRole('button', { name: 'New terminal (⌘T)' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t open a new terminal.');
    bridge.open.mockRejectedValueOnce(new Error('EMFILE')).mockRejectedValueOnce(new Error('EMFILE'));
    await user.click(screen.getByRole('button', { name: 'New terminal (⌘T)' }));
    await waitFor(() => expect(bridge.open).toHaveBeenCalledTimes(4));
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t open a new terminal.');
  });

  it('opens Cmd+T in the home folder once the list answers, with no project and no list yet', async () => {
    const fake = fakeBridge([]);
    const answer = deferred<UserTerminalList>();
    fake.bridge.list.mockReturnValueOnce(answer.promise);
    const { bridge } = mountDock(fake, { project: null });
    fireEvent.keyDown(window, { key: 't', metaKey: true });
    expect(bridge.open).not.toHaveBeenCalled();
    await act(async () => answer.resolve({ tabs: [], home: HOME }));
    await waitFor(() => expect(bridge.open).toHaveBeenCalledExactlyOnceWith(HOME));
  });

  it('opens a Cmd+T made before the list answers in the home folder, and says so, when the project folder fails', async () => {
    startHidden();
    const fake = fakeBridge([]);
    const answer = deferred<UserTerminalList>();
    fake.bridge.list.mockReturnValueOnce(answer.promise);
    fake.bridge.open.mockResolvedValueOnce(null);
    const { bridge } = mountDock(fake);
    fireEvent.keyDown(window, { key: 't', metaKey: true });
    await waitFor(() => expect(bridge.list).toHaveBeenCalledOnce());
    expect(bridge.open).not.toHaveBeenCalled();
    await act(async () => answer.resolve({ tabs: [], home: HOME }));
    await waitFor(() => expect(bridge.open).toHaveBeenCalledTimes(2));
    expect(bridge.open.mock.calls).toEqual([[PROJECT.path], [HOME]]);
    expect(await screen.findByText('Couldn’t open a terminal in ~/Projects/cowork, so it opened in your home folder.')).toHaveAttribute('role', 'status');
  });

  it('opens one tab for a held Cmd+T, and keeps its repeats from the menu', async () => {
    const { bridge } = renderDock([]);
    await screen.findByText('No terminals open.');
    expect(fireEvent.keyDown(window, { key: 't', metaKey: true })).toBe(false);
    expect(fireEvent.keyDown(window, { key: 't', metaKey: true, repeat: true })).toBe(false);
    expect(fireEvent.keyDown(window, { key: 't', metaKey: true, repeat: true })).toBe(false);
    await waitFor(() => expect(bridge.open).toHaveBeenCalledOnce());
  });

  it('toggles the panel once for a held Cmd+J, and keeps its repeats from the menu', async () => {
    renderDock([tab({ id: 't1' })]);
    await tabButtons();
    expect(fireEvent.keyDown(window, { key: 'j', metaKey: true })).toBe(false);
    /* A repeat that toggled would show the panel again. */
    expect(fireEvent.keyDown(window, { key: 'j', metaKey: true, repeat: true })).toBe(false);
    expect(screen.queryByRole('region', { name: 'Terminal' })).toBeNull();
  });

  it('leaves a Cmd+J pressed while an input method composes to the input method', async () => {
    renderDock([tab({ id: 't1' })]);
    await tabButtons();
    expect(fireEvent.keyDown(window, { key: 'j', metaKey: true, isComposing: true })).toBe(true);
    expect(screen.getByRole('region', { name: 'Terminal' })).toBeInTheDocument();
  });

  it('takes neither Cmd+J nor Cmd+T while a dialog owns the keys, and keeps both from the menu', async () => {
    const { bridge } = renderDock([tab({ id: 't1' })]);
    await tabButtons();
    const inside = focusInModal();
    expect(fireEvent.keyDown(inside, { key: 't', metaKey: true })).toBe(false);
    expect(fireEvent.keyDown(inside, { key: 'j', metaKey: true })).toBe(false);
    expect(bridge.open).not.toHaveBeenCalled();
    expect(screen.getByRole('region', { name: 'Terminal' })).toBeInTheDocument();
  });

  it("does nothing for View › Terminal or the in-app browser's Cmd+J and Cmd+T while a dialog owns the keys", async () => {
    const { bridge, toggle, newTab } = renderDock([tab({ id: 't1' })]);
    await tabButtons();
    focusInModal();
    act(() => toggle());
    act(() => newTab());
    expect(screen.getByRole('region', { name: 'Terminal' })).toBeInTheDocument();
    expect(bridge.open).not.toHaveBeenCalled();
    expect(bridge.focusWindow).not.toHaveBeenCalled();
  });

  it('offers this project, another project, Home and Choose a folder… in the folder menu', async () => {
    const user = userEvent.setup();
    const { bridge } = renderDock([]);
    await user.click(await screen.findByRole('button', { name: 'New terminal in another folder' }));
    const menu = await screen.findByRole('menu');
    const items = within(menu).getAllByRole('menuitem').map((item) => item.textContent);
    expect(items).toEqual(['coworkthis project', 'cowork-server', 'Home~', 'Choose a folder…']);
    await user.click(within(menu).getByRole('menuitem', { name: /cowork-server/ }));
    expect(bridge.open).toHaveBeenCalledWith(`${HOME}/Projects/cowork-server`);
    await user.click(screen.getByRole('button', { name: 'New terminal in another folder' }));
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Choose a folder…' }));
    await waitFor(() => expect(bridge.open).toHaveBeenCalledWith('/tmp'));
  });

  it('asks before closing a tab whose shell runs a program, and Cancel keeps it', async () => {
    const user = userEvent.setup();
    const { bridge } = renderDock([tab({ id: 't1' })]);
    bridge.foreground.mockResolvedValue({ kind: 'program', name: 'sleep' });
    await user.click(await screen.findByRole('button', { name: 'Close zsh · cowork' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Close zsh · cowork?')).toBeInTheDocument();
    const program = within(dialog).getByText('sleep', { selector: 'code' });
    expect(program.parentElement).toHaveTextContent('sleep is still running in this tab. Closing the tab stops it.');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(bridge.close).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Close zsh · cowork' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Close the tab' }));
    await waitFor(() => expect(bridge.close).toHaveBeenCalledWith('t1'));
  });

  it('drops the question once the program ends, keeps the focus in the panel, and does not ask again after Restart', async () => {
    const user = userEvent.setup();
    const { bridge, push } = renderDock([tab({ id: 't1' })]);
    bridge.foreground.mockResolvedValue({ kind: 'program', name: 'sleep' });
    const panel = () => screen.getByRole('region', { name: 'Terminal' });
    await user.click(await screen.findByRole('button', { name: 'Close zsh · cowork' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(panel()).toContainElement(document.activeElement as HTMLElement));
    await user.click(screen.getByRole('button', { name: 'Close zsh · cowork' }));
    await screen.findByRole('dialog');
    act(() => push({ home: HOME, tabs: [tab({ id: 't1', state: { kind: 'exited', exitCode: 1 } })] }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(panel()).toContainElement(document.activeElement as HTMLElement));
    act(() => push({ home: HOME, tabs: [tab({ id: 't1', run: 2 })] }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(bridge.close).not.toHaveBeenCalled();
  });

  it('leaves the focus to a dialog that comes back as the tab closes', async () => {
    const user = userEvent.setup();
    const { bridge } = renderDock([tab({ id: 't1' }), tab({ id: 't2' })]);
    render(<input aria-label="Project name" />);
    bridge.foreground.mockResolvedValue({ kind: 'program', name: 'claude' });
    const close = bridge.close.getMockImplementation()!;
    bridge.close.mockImplementation(async (id) => {
      const closed = await close(id);
      screen.getByLabelText('Project name').focus();
      return closed;
    });
    await user.click((await screen.findAllByRole('button', { name: 'Close zsh · cowork' }))[0]);
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Close the tab' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByLabelText('Project name')).toHaveFocus();
  });

  it('asks before closing when the host cannot tell whether a program runs, or the check fails', async () => {
    const user = userEvent.setup();
    const { bridge } = renderDock([tab({ id: 't1' })]);
    bridge.foreground.mockResolvedValueOnce({ kind: 'unknown' });
    await user.click(await screen.findByRole('button', { name: 'Close zsh · cowork' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('A program may still be running in this tab. Closing the tab stops it.');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    bridge.foreground.mockRejectedValueOnce(new Error('host gone'));
    await user.click(screen.getByRole('button', { name: 'Close zsh · cowork' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('A program may still be running in this tab.');
    expect(bridge.close).not.toHaveBeenCalled();
  });

  it('closes a tab at its prompt, or an exited one, without asking', async () => {
    const user = userEvent.setup();
    const { bridge } = renderDock([tab({ id: 't1' }), tab({ id: 't2', state: { kind: 'exited', exitCode: 0 } })]);
    const closes = await screen.findAllByRole('button', { name: 'Close zsh · cowork' });
    await user.click(closes[1]);
    expect(bridge.foreground).not.toHaveBeenCalled();
    await waitFor(() => expect(bridge.close).toHaveBeenCalledWith('t2'));
    await user.click(screen.getByRole('button', { name: 'Close zsh · cowork' }));
    await waitFor(() => expect(bridge.close).toHaveBeenCalledWith('t1'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await screen.findByText('No terminals open.')).toBeInTheDocument();
  });

  it('keeps a tab the user picked while the close check ran', async () => {
    const user = userEvent.setup();
    const { bridge } = renderDock([tab({ id: 't1', name: 'one' }), tab({ id: 't2', name: 'two' }), tab({ id: 't3', name: 'three' })]);
    const check = deferred<UserTerminalForeground>();
    bridge.foreground.mockReturnValueOnce(check.promise);
    await user.click(await screen.findByRole('button', { name: 'Close one' }));
    await user.click(screen.getByRole('button', { name: 'three' }));
    await act(async () => check.resolve(IDLE));
    await waitFor(() => expect(bridge.close).toHaveBeenCalledWith('t1'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'one' })).toBeNull());
    expect(screen.getByRole('button', { name: 'three' })).toHaveAttribute('aria-current', 'true');
  });

  it('says a close or a rename failed, whether the bridge refuses or rejects', async () => {
    const user = userEvent.setup();
    const { bridge } = renderDock([tab({ id: 't1', state: { kind: 'exited', exitCode: 0 } })]);
    bridge.close.mockResolvedValueOnce(false);
    await user.click(await screen.findByRole('button', { name: 'Close zsh · cowork' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t close the tab.');
    bridge.close.mockRejectedValueOnce(new Error('EIO'));
    await user.click(screen.getByRole('button', { name: 'Close zsh · cowork' }));
    await waitFor(() => expect(bridge.close).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t close the tab.');

    bridge.rename.mockRejectedValueOnce(new Error('EIO'));
    (await tabButtons())[0].focus();
    await user.keyboard('{F2}');
    await user.type(screen.getByRole('textbox', { name: 'Rename zsh · cowork' }), 'x{Enter}');
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t rename the tab.'));
  });

  it('shows an exited shell with its code and Restart', async () => {
    const user = userEvent.setup();
    const { bridge } = renderDock([tab({ id: 't1', state: { kind: 'exited', exitCode: 1 } })]);
    expect(await screen.findByText('Process exited (code 1)')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Restart' }));
    expect(bridge.restart).toHaveBeenCalledWith('t1');
  });

  it('closes a tab once when its close button is clicked twice while the check runs', async () => {
    const user = userEvent.setup();
    const { bridge } = renderDock([tab({ id: 't1', name: 'one' }), tab({ id: 't2', name: 'two' })]);
    const check = deferred<UserTerminalForeground>();
    bridge.foreground.mockReturnValue(check.promise);
    await user.dblClick(await screen.findByRole('button', { name: 'Close one' }));
    await act(async () => check.resolve(IDLE));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'one' })).toBeNull());
    expect(bridge.close).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows a shell that failed to start with its own path and code, and Retry', async () => {
    const user = userEvent.setup();
    const { bridge } = renderDock([tab({ id: 't1', shell: '/bin/nope', state: { kind: 'failed', exitCode: 127 } })]);
    expect(await screen.findByText('Couldn’t open the terminal.')).toBeInTheDocument();
    expect(screen.getByText('/bin/nope exited with code 127.')).toBeInTheDocument();
    expect(xterm.mounted).toBe(0);
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(bridge.restart).toHaveBeenCalledWith('t1');
  });

  it('shows Retry when the terminal view fails to open, and Retry opens the view again', async () => {
    const user = userEvent.setup();
    xterm.failToOpen = true;
    const { bridge } = renderDock([tab({ id: 't1' })]);
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t open the terminal.');
    expect(xterm.mounted).toBe(0);
    xterm.failToOpen = false;
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(xterm.mounted).toBe(1));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(bridge.restart).not.toHaveBeenCalled();
  });

  it('reads Opening terminal… while the list loads, and No terminals open. with none', async () => {
    let answer!: (list: UserTerminalList) => void;
    const { bridge } = renderDock([]);
    expect(await screen.findByText('No terminals open.')).toBeInTheDocument();
    bridge.list.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    const second = render(<UserTerminalDock available project={PROJECT} projects={[]} bridge={bridge} />);
    expect(within(second.container).getByText('Opening terminal…')).toHaveAttribute('role', 'status');
    await act(async () => answer({ tabs: [], home: HOME }));
    expect(within(second.container).getByRole('button', { name: '+ New terminal' })).toBeInTheDocument();
  });

  it('hides the screen behind "Opening terminal…" until the shell runs, and keeps a restored tab\'s notice in view', async () => {
    const { push, view } = renderDock([tab({ id: 't1', state: { kind: 'opening' } })]);
    expect(await screen.findByText('Opening terminal…')).toHaveAttribute('role', 'status');
    expect(view.container.querySelector('.user-terminal__screen')).toHaveClass('is-opening');
    act(() => push({ tabs: [tab({ id: 't1' })], home: HOME }));
    expect(view.container.querySelector('.user-terminal__screen')).not.toHaveClass('is-opening');
    expect(screen.queryByText('Opening terminal…')).toBeNull();
    act(() => push({ tabs: [tab({ id: 't1', restored: true, state: { kind: 'opening' } })], home: HOME }));
    expect(view.container.querySelector('.user-terminal__screen')).not.toHaveClass('is-opening');
  });

  it('writes a restored tab its notice before the replay', async () => {
    renderDock([tab({ id: 't1', restored: true, state: { kind: 'opening' } })]);
    await waitFor(() => expect(xterm.written[0]).toBe('\x1b[2mNew shell in ~/Projects/cowork. Earlier output isn’t kept.\x1b[0m\r\n'));
  });

  it('pages only the active run of the active tab', async () => {
    const { bridge } = renderDock([tab({ id: 't1', run: 3 })]);
    await waitFor(() => expect(bridge.page).toHaveBeenCalledWith('t1', 3, 0));
  });

  it("draws only the active run's output, and sends the tab's input to that tab", async () => {
    const { bridge, emit } = renderDock([tab({ id: 't1', run: 3 }), tab({ id: 't2', run: 3 })]);
    await waitFor(() => expect(bridge.resize).toHaveBeenCalledWith('t1', 80, 24));
    await act(async () => {});
    xterm.written = [];
    act(() => {
      emit('t1', 3, { seq: 1, data: 'mine' });
      emit('t1', 2, { seq: 2, data: 'an earlier run' });
      emit('t2', 3, { seq: 3, data: 'another tab' });
    });
    expect(xterm.written).toEqual(['mine']);
    act(() => xterm.onData!('ls\r'));
    expect(bridge.write).toHaveBeenCalledExactlyOnceWith('t1', 'ls\r');
  });

  it("answers the queries in a new run's first view, and not again when the view mounts again", async () => {
    const fake = fakeBridge([tab({ id: 't1', state: { kind: 'opening' } })]);
    fake.bridge.page.mockResolvedValue(QUERY_PAGE);
    const { bridge } = mountDock(fake);
    await waitFor(() => expect(bridge.write).toHaveBeenCalledExactlyOnceWith('t1', CURSOR_ANSWER));
    await waitFor(() => expect(bridge.resize).toHaveBeenCalledOnce());
    fireEvent.keyDown(window, { key: 'j', metaKey: true });
    fireEvent.keyDown(window, { key: 'j', metaKey: true });
    await waitFor(() => expect(xterm.written.filter((data) => data === CURSOR_QUERY)).toHaveLength(2));
    await waitFor(() => expect(bridge.resize).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(bridge.write).toHaveBeenCalledOnce();
  });

  it('drops the answers to queries a run printed before any view showed it', async () => {
    const fake = fakeBridge([tab({ id: 't1' })]);
    fake.bridge.page.mockResolvedValue(QUERY_PAGE);
    const { bridge } = mountDock(fake);
    await waitFor(() => expect(xterm.written).toContain(CURSOR_QUERY));
    await waitFor(() => expect(bridge.resize).toHaveBeenCalled());
    await act(async () => {});
    expect(bridge.write).not.toHaveBeenCalled();
  });

  it("answers a restored run's queries in its first view, and not again when a language switch replays it", async () => {
    startHidden();
    const fake = fakeBridge([tab({ id: 't1', restored: true, state: { kind: 'opening' } })]);
    fake.bridge.page.mockResolvedValue(QUERY_PAGE);
    const { bridge } = mountDock(fake);
    fireEvent.keyDown(window, { key: 'j', metaKey: true });
    /* The show's focus marks the view ready. */
    await waitFor(() => expect(xterm.focus).toHaveBeenCalledOnce());
    expect(bridge.write).toHaveBeenCalledExactlyOnceWith('t1', CURSOR_ANSWER);
    await waitFor(() => expect(bridge.resize).toHaveBeenCalledOnce());
    try {
      /* The restored notice changes language, so the view connects again. */
      await act(async () => { await changeLocale('es'); });
      await waitFor(() => expect(xterm.mounted).toBe(2));
      await waitFor(() => expect(xterm.written.filter((data) => data === CURSOR_QUERY)).toHaveLength(2));
      await waitFor(() => expect(bridge.resize).toHaveBeenCalledTimes(2));
      await act(async () => {});
      expect(bridge.write).toHaveBeenCalledOnce();
    } finally {
      await act(async () => { await changeLocale('en'); });
    }
  });

  it('shows and hides on Cmd+J, opens a tab on Cmd+T, and toggles from View › Terminal', async () => {
    const { bridge, toggle } = renderDock([tab({ id: 't1' })]);
    await tabButtons();
    fireEvent.keyDown(window, { key: 'j', metaKey: true });
    expect(screen.queryByRole('region', { name: 'Terminal' })).toBeNull();
    act(() => toggle());
    expect(screen.getByRole('region', { name: 'Terminal' })).toBeInTheDocument();
    /* The in-app browser's page can hold the keyboard, so a show takes it back
       for the window. */
    expect(bridge.focusWindow).toHaveBeenCalledOnce();
    fireEvent.keyDown(window, { key: 'j', metaKey: true });
    fireEvent.keyDown(window, { key: 't', metaKey: true });
    expect(screen.getByRole('region', { name: 'Terminal' })).toBeInTheDocument();
    await waitFor(() => expect(bridge.open).toHaveBeenCalledWith(`${HOME}/Projects/cowork`));
    expect(bridge.setAvailable).toHaveBeenCalledWith(true);
    act(() => toggle());
    expect(screen.queryByRole('region', { name: 'Terminal' })).toBeNull();
    expect(bridge.focusWindow).toHaveBeenCalledOnce();
  });

  it('off a Mac, shows and hides on Ctrl+`, opens a tab on Ctrl+Shift+`, and names both keys on its buttons', async () => {
    const mac = vi.spyOn(host, 'isMac').mockReturnValue(false);
    try {
      const { bridge } = renderDock([tab({ id: 't1' })]);
      await tabButtons();
      expect(screen.getByRole('button', { name: 'New terminal (Ctrl+Shift+`)' })).toHaveAttribute('aria-keyshortcuts', 'Control+Shift+`');
      expect(screen.getByRole('button', { name: /^Hide/ })).toHaveTextContent('Ctrl+`');
      expect(screen.getByRole('button', { name: /^Hide/ })).toHaveAttribute('aria-keyshortcuts', 'Control+`');
      for (const [key, code] of [['j', 'KeyJ'], ['t', 'KeyT']]) {
        expect(fireEvent.keyDown(window, { key, code, ctrlKey: true })).toBe(true);
      }
      expect(fireEvent.keyDown(window, { key: '`', code: 'Backquote', ctrlKey: true })).toBe(false);
      expect(screen.queryByRole('region', { name: 'Terminal' })).toBeNull();
      expect(bridge.open).not.toHaveBeenCalled();
      expect(fireEvent.keyDown(window, { key: '~', code: 'Backquote', ctrlKey: true, shiftKey: true })).toBe(false);
      expect(screen.getByRole('region', { name: 'Terminal' })).toBeInTheDocument();
      await waitFor(() => expect(bridge.open).toHaveBeenCalledExactlyOnceWith(`${HOME}/Projects/cowork`));
    } finally {
      mac.mockRestore();
    }
  });

  it("shows the panel and opens a tab when desktop main forwards the in-app browser's Cmd+T, with the keyboard back in the window first", async () => {
    startHidden();
    const { bridge, newTab } = renderDock([tab({ id: 't1' })]);
    act(() => newTab());
    expect(screen.getByRole('region', { name: 'Terminal' })).toBeInTheDocument();
    expect(bridge.focusWindow).toHaveBeenCalledOnce();
    await waitFor(() => expect(bridge.open).toHaveBeenCalledWith(`${HOME}/Projects/cowork`));
    await waitFor(() => expect(xterm.focus).toHaveBeenCalled());
    expect(bridge.focusWindow.mock.invocationCallOrder[0]).toBeLessThan(xterm.focus.mock.invocationCallOrder[0]);
  });

  it('focuses the terminal when Cmd+J shows the panel, on a new tab, and on a picked tab', async () => {
    const user = userEvent.setup();
    startHidden();
    renderDock([tab({ id: 't1', name: 'one' }), tab({ id: 't2', name: 'two' })]);
    fireEvent.keyDown(window, { key: 'j', metaKey: true });
    await waitFor(() => expect(xterm.focus).toHaveBeenCalledOnce());
    await user.click(screen.getByRole('button', { name: 'two' }));
    await waitFor(() => expect(xterm.focus).toHaveBeenCalledTimes(2));
    await user.click(screen.getByRole('button', { name: 'two' }));
    expect(xterm.focus).toHaveBeenCalledTimes(3);
    await user.click(screen.getByRole('button', { name: 'New terminal (⌘T)' }));
    await waitFor(() => expect(xterm.focus).toHaveBeenCalledTimes(4));
  });

  it("leaves focus where the user moved it while a new tab's terminal loaded", async () => {
    const user = userEvent.setup();
    const outside = addToBody(document.createElement('button'));
    const { bridge } = renderDock([]);
    const page = deferred<TerminalPage | null>();
    bridge.page.mockReturnValueOnce(page.promise);
    await user.click(await screen.findByRole('button', { name: 'New terminal (⌘T)' }));
    await waitFor(() => expect(bridge.page).toHaveBeenCalledOnce());
    act(() => outside.focus());
    await act(async () => page.resolve(EMPTY_PAGE));
    await waitFor(() => expect(bridge.resize).toHaveBeenCalled());
    await act(async () => {});
    expect(xterm.focus).not.toHaveBeenCalled();
    expect(outside).toHaveFocus();
  });

  /* Opens a tab whose shell can't start, beside a running tab named "one". */
  async function openFailedTab() {
    const user = userEvent.setup();
    const fake = fakeBridge([tab({ id: 't1', name: 'one' })]);
    fake.bridge.open.mockImplementationOnce(async (folder: string) => {
      const failed = tab({ id: 't2', folder, state: { kind: 'failed', exitCode: 127 } });
      fake.push({ tabs: [tab({ id: 't1', name: 'one' }), failed], home: HOME });
      return failed;
    });
    const docked = mountDock(fake);
    await waitFor(() => expect(fake.bridge.resize).toHaveBeenCalledWith('t1', 80, 24));
    await user.click(screen.getByRole('button', { name: 'New terminal (⌘T)' }));
    expect(await screen.findByText('/bin/zsh exited with code 127.')).toBeInTheDocument();
    return { ...docked, user };
  }

  it("moves focus to the next tab's button after closing a tab whose shell failed, and leaves it there", async () => {
    const { bridge, user } = await openFailedTab();
    await user.click(screen.getByRole('button', { name: 'Close zsh · cowork' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'one' })).toHaveFocus());
    await waitFor(() => expect(bridge.resize).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(xterm.focus).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'one' })).toHaveFocus();
  });

  it('passes no focus owed to a failed tab on to the next view that mounts', async () => {
    const { bridge, push } = await openFailedTab();
    act(() => push({ tabs: [tab({ id: 't1', name: 'one' })], home: HOME }));
    await waitFor(() => expect(xterm.mounted).toBe(2));
    await waitFor(() => expect(bridge.resize).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(xterm.focus).not.toHaveBeenCalled();
  });

  it('passes no focus a show asked for over a failed tab on to the next view that mounts', async () => {
    const { bridge, push } = await openFailedTab();
    fireEvent.keyDown(window, { key: 'j', metaKey: true });
    fireEvent.keyDown(window, { key: 'j', metaKey: true });
    expect(await screen.findByText('/bin/zsh exited with code 127.')).toBeInTheDocument();
    act(() => push({ tabs: [tab({ id: 't1', name: 'one' })], home: HOME }));
    await waitFor(() => expect(xterm.mounted).toBe(2));
    await waitFor(() => expect(bridge.resize).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(xterm.focus).not.toHaveBeenCalled();
  });

  it('takes no focus after a Restart that desktop main refuses', async () => {
    const user = userEvent.setup();
    const { bridge, push } = renderDock([tab({ id: 't1', name: 'one', state: { kind: 'exited', exitCode: 0 } }), tab({ id: 't2', name: 'two' })]);
    await user.click(await screen.findByRole('button', { name: 'Restart' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t open the terminal.');
    act(() => push({ tabs: [tab({ id: 't2', name: 'two' })], home: HOME }));
    await waitFor(() => expect(bridge.page).toHaveBeenCalledWith('t2', 1, 0));
    await waitFor(() => expect(bridge.resize).toHaveBeenCalledWith('t2', 80, 24));
    await act(async () => {});
    expect(xterm.focus).not.toHaveBeenCalled();
  });

  it('keeps a rename begun on a tab whose terminal is still loading', async () => {
    const user = userEvent.setup();
    const { bridge } = renderDock([tab({ id: 't1', name: 'one' }), tab({ id: 't2', name: 'two' })]);
    await waitFor(() => expect(bridge.page).toHaveBeenCalledWith('t1', 1, 0));
    const page = deferred<TerminalPage | null>();
    bridge.page.mockReturnValueOnce(page.promise);
    await user.dblClick(screen.getByRole('button', { name: 'two' }));
    const input = screen.getByRole('textbox', { name: 'Rename two' });
    expect(input).toHaveFocus();
    await act(async () => page.resolve({ items: [], firstSeq: 0, nextSeq: 0, status: 'running', exitCode: null }));
    await waitFor(() => expect(bridge.resize).toHaveBeenCalledWith('t2', 80, 24));
    expect(xterm.focus).not.toHaveBeenCalled();
    expect(input).toHaveFocus();
  });

  it('renames on double-click, commits on blur, keeps the name on Escape, and returns focus to the tab', async () => {
    const user = userEvent.setup();
    const outside = addToBody(document.createElement('button'));
    const { bridge } = renderDock([tab({ id: 't1' })]);
    await user.dblClick((await tabButtons())[0]);
    await user.clear(screen.getByRole('textbox', { name: 'Rename zsh · cowork' }));
    await user.type(screen.getByRole('textbox'), 'api');
    await user.click(outside);
    expect(bridge.rename).toHaveBeenCalledExactlyOnceWith('t1', 'api');
    expect(outside).toHaveFocus();

    await user.dblClick((await tabButtons())[0]);
    await user.type(screen.getByRole('textbox'), 'other{Escape}');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(bridge.rename).toHaveBeenCalledOnce();
    expect((await tabButtons())[0]).toHaveFocus();
  });

  it('renames a tab with F2 and Enter, keeps 48 characters, and returns focus to the tab', async () => {
    const user = userEvent.setup();
    const { bridge } = renderDock([tab({ id: 't1' })]);
    (await tabButtons())[0].focus();
    await user.keyboard('{F2}');
    const input = screen.getByRole('textbox', { name: 'Rename zsh · cowork' });
    expect(input).not.toHaveAttribute('maxLength');
    await user.clear(input);
    await user.type(input, 'auth{Enter}');
    expect(bridge.rename).toHaveBeenCalledWith('t1', 'auth');
    expect((await tabButtons())[0]).toHaveFocus();
    await user.keyboard('{F2}');
    await user.clear(screen.getByRole('textbox'));
    await user.type(screen.getByRole('textbox'), `${'a'.repeat(60)}{Enter}`);
    expect(bridge.rename).toHaveBeenLastCalledWith('t1', 'a'.repeat(48));
  });

  it('counts a name by its characters, so an emoji fits as the 48th', async () => {
    const user = userEvent.setup();
    const { bridge } = renderDock([tab({ id: 't1' })]);
    (await tabButtons())[0].focus();
    await user.keyboard('{F2}');
    const input = screen.getByRole('textbox', { name: 'Rename zsh · cowork' });
    fireEvent.change(input, { target: { value: `${'a'.repeat(47)}🙂b` } });
    expect(input).toHaveValue(`${'a'.repeat(47)}🙂`);
    await user.keyboard('{Enter}');
    expect(bridge.rename).toHaveBeenCalledExactlyOnceWith('t1', `${'a'.repeat(47)}🙂`);
  });

  it('moves focus to the next tab after a close, and to New terminal after the last', async () => {
    const user = userEvent.setup();
    renderDock([tab({ id: 't1', name: 'one' }), tab({ id: 't2', name: 'two' })]);
    await user.click(await screen.findByRole('button', { name: 'Close one' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'two' })).toHaveFocus());
    await user.click(screen.getByRole('button', { name: 'Close two' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'New terminal (⌘T)' })).toHaveFocus());
  });

  it("gives focus to the side bar's Terminal button when the panel hides with no element to go back to", async () => {
    const user = userEvent.setup();
    startHidden();
    const fake = fakeBridge([tab({ id: 't1' })]);
    settingsBridge.current = fake.bridge;
    render(<><UserTerminalToggle /><UserTerminalDock available project={PROJECT} projects={[]} bridge={fake.bridge} /></>);
    fireEvent.keyDown(window, { key: 'j', metaKey: true });
    await user.click(await screen.findByRole('button', { name: /^Hide/ }));
    expect(screen.queryByRole('region', { name: 'Terminal' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Terminal (⌘J)' })).toHaveFocus();
  });

  it("gives focus to the side bar's Terminal button when the panel hides after the element that had focus is gone", async () => {
    const user = userEvent.setup();
    startHidden();
    const outside = addToBody(document.createElement('button'));
    outside.focus();
    const fake = fakeBridge([tab({ id: 't1' })]);
    settingsBridge.current = fake.bridge;
    render(<><UserTerminalToggle /><UserTerminalDock available project={PROJECT} projects={[]} bridge={fake.bridge} /></>);
    fireEvent.keyDown(window, { key: 'j', metaKey: true });
    const hide = await screen.findByRole('button', { name: /^Hide/ });
    outside.remove();
    await user.click(hide);
    expect(screen.queryByRole('region', { name: 'Terminal' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Terminal (⌘J)' })).toHaveFocus();
  });

  it('gives focus back to the element that had it when the panel hides', async () => {
    const user = userEvent.setup();
    startHidden();
    const outside = addToBody(document.createElement('button'));
    outside.focus();
    renderDock([tab({ id: 't1' })]);
    fireEvent.keyDown(window, { key: 'j', metaKey: true });
    await user.click(await screen.findByRole('button', { name: /^Hide/ }));
    expect(screen.queryByRole('region', { name: 'Terminal' })).toBeNull();
    expect(outside).toHaveFocus();
  });

  it('returns focus to where it came from on Cmd+Esc in a tab', async () => {
    const { bridge, view } = renderDock([tab({ id: 't1' })]);
    await waitFor(() => expect(xterm.keyHandler).not.toBeNull());
    const newTerminal = screen.getByRole('button', { name: 'New terminal (⌘T)' });
    newTerminal.focus();
    const screenArea = view.container.querySelector('.user-terminal__screen')!;
    screenArea.dispatchEvent(new FocusEvent('focusin', { bubbles: true, relatedTarget: newTerminal }));
    newTerminal.blur();
    expect(xterm.keyHandler!(new KeyboardEvent('keydown', { key: 'Escape', metaKey: true }))).toBe(false);
    expect(newTerminal).toHaveFocus();
    expect(bridge.write).not.toHaveBeenCalled();
  });

  it("opens no find bar and steps to no prompt in the user's own shell (ENG-5311)", async () => {
    const { bridge, view } = renderDock([tab({ id: 't1' })]);
    await waitFor(() => expect(xterm.keyHandler).not.toBeNull());
    const screen = view.container.querySelector('.user-terminal__screen')!;
    for (const key of ['f', 'ArrowUp', 'ArrowDown']) {
      fireEvent.keyDown(screen, { key, metaKey: true });
      fireEvent.keyDown(screen, { key, ctrlKey: true, shiftKey: true });
    }
    await act(async () => {});
    expect(view.queryByRole('search')).toBeNull();
    expect(bridge.write).not.toHaveBeenCalled();
  });

  it('keeps where focus came from for Cmd+Esc in the view a new tab mounts', async () => {
    const outside = addToBody(document.createElement('button'));
    const { bridge, view } = renderDock([tab({ id: 't1' })]);
    await waitFor(() => expect(xterm.keyHandler).not.toBeNull());
    view.container.querySelector('.user-terminal__screen')!
      .dispatchEvent(new FocusEvent('focusin', { bubbles: true, relatedTarget: outside }));
    await waitFor(() => expect(bridge.resize).toHaveBeenCalledOnce());
    fireEvent.keyDown(window, { key: 't', metaKey: true });
    await waitFor(() => expect(xterm.mounted).toBe(2));
    await waitFor(() => expect(bridge.resize).toHaveBeenCalledTimes(2));
    expect(outside).not.toHaveFocus();
    expect(xterm.keyHandler!(new KeyboardEvent('keydown', { key: 'Escape', metaKey: true }))).toBe(false);
    expect(outside).toHaveFocus();
  });

  it('forgets where focus came from when the panel hides, so Cmd+Esc after a show from no element leaves the terminal', async () => {
    const outside = addToBody(document.createElement('button'));
    const { view } = renderDock([tab({ id: 't1' })]);
    await waitFor(() => expect(xterm.keyHandler).not.toBeNull());
    view.container.querySelector('.user-terminal__screen')!
      .dispatchEvent(new FocusEvent('focusin', { bubbles: true, relatedTarget: outside }));
    fireEvent.keyDown(window, { key: 'j', metaKey: true });
    expect(screen.queryByRole('region', { name: 'Terminal' })).toBeNull();
    expect(document.activeElement).toBe(document.body);
    xterm.keyHandler = null;
    fireEvent.keyDown(window, { key: 'j', metaKey: true });
    await waitFor(() => expect(xterm.focus).toHaveBeenCalledOnce());
    /* The terminal takes focus from the body, its view's first focus. */
    view.container.querySelector('.user-terminal__screen')!
      .dispatchEvent(new FocusEvent('focusin', { bubbles: true, relatedTarget: null }));
    expect(xterm.keyHandler!(new KeyboardEvent('keydown', { key: 'Escape', metaKey: true }))).toBe(false);
    expect(outside).not.toHaveFocus();
    expect(xterm.blur).toHaveBeenCalledOnce();
  });

  it('scrolls the active tab into view, a new one included', async () => {
    const scrolled: Element[] = [];
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      value(this: Element) { scrolled.push(this); },
    });
    try {
      const user = userEvent.setup();
      renderDock([tab({ id: 't1', name: 'one' }), tab({ id: 't2', name: 'two' })]);
      await user.click(await screen.findByRole('button', { name: 'two' }));
      await waitFor(() => expect(scrolled.at(-1)).toHaveTextContent('two'));
      await user.click(screen.getByRole('button', { name: /^New terminal \(/ }));
      await waitFor(() => expect(scrolled.at(-1)).toHaveTextContent('zsh · cowork'));
    } finally {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    }
  });

  it('fades each edge of the strip that has tabs scrolled past it', async () => {
    renderDock([tab({ id: 't1', name: 'one' }), tab({ id: 't2', name: 'two' })]);
    const strip = await screen.findByRole('list', { name: 'Terminal tabs' });
    Object.defineProperty(strip, 'clientWidth', { configurable: true, value: 200 });
    Object.defineProperty(strip, 'scrollWidth', { configurable: true, value: 500 });
    const scrollTo = (left: number) => {
      strip.scrollLeft = left;
      fireEvent.scroll(strip);
    };

    scrollTo(0);
    await waitFor(() => expect(strip).toHaveClass('is-cut-end'));
    expect(strip).not.toHaveClass('is-cut-start');
    scrollTo(150);
    await waitFor(() => expect(strip).toHaveClass('is-cut-start', 'is-cut-end'));
    scrollTo(300);
    await waitFor(() => expect(strip).not.toHaveClass('is-cut-end'));
    expect(strip).toHaveClass('is-cut-start');
  });

  it('turns screen reader mode on in the open tab when the setting changes', async () => {
    const { bridge } = renderDock([tab({ id: 't1' })]);
    await waitFor(() => expect(xterm.mounted).toBe(1));
    expect(xterm.options.screenReaderMode).toBe(false);
    const { changeTerminalSettings } = await import('./terminalSettings');
    bridge.changeSettings.mockResolvedValue({ ...SETTINGS, screenReaderMode: true });
    await act(async () => { await changeTerminalSettings({ screenReaderMode: true }); });
    expect(xterm.options.screenReaderMode).toBe(true);
    expect(xterm.mounted).toBe(1);
  });

  it("reads the settings through the bridge it was handed, not the host's", async () => {
    const fake = fakeBridge([tab({ id: 't1' })]);
    fake.bridge.settings.mockResolvedValue({ ...SETTINGS, screenReaderMode: true });
    settingsBridge.current = null;
    render(<UserTerminalDock available project={PROJECT} projects={[]} bridge={fake.bridge} />);
    await waitFor(() => expect(fake.bridge.settings).toHaveBeenCalled());
    await waitFor(() => expect(xterm.options.screenReaderMode).toBe(true));
  });

  it('reads the settings again once the list answers, after a failed first read', async () => {
    const fake = fakeBridge([tab({ id: 't1' })]);
    const answer = deferred<UserTerminalList>();
    fake.bridge.list.mockReturnValueOnce(answer.promise);
    fake.bridge.settings.mockRejectedValueOnce(new Error('EMFILE')).mockResolvedValueOnce({ ...SETTINGS, screenReaderMode: true });
    const { bridge } = mountDock(fake);
    await waitFor(() => expect(bridge.settings).toHaveBeenCalledOnce());
    await act(async () => {});
    await act(async () => answer.resolve({ tabs: [tab({ id: 't1' })], home: HOME }));
    await waitFor(() => expect(bridge.settings).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(xterm.options.screenReaderMode).toBe(true));
  });
});

describe("a vendor's sign-in tab", () => {
  const SHELL_TAB = tab({ id: 't1' });
  const SIGN_IN = tab({ id: 's1', folder: HOME, shell: '/usr/bin/claude', signIn: 'claudeOwn' });
  const current = () => document.querySelector('.user-terminal__tab.is-active .user-terminal__tab-label')?.textContent;
  /* Desktop main's two pushes for a new login: the list, then the tab to show. */
  const start = (fake: Fake) => act(async () => {
    fake.push({ tabs: [SHELL_TAB, SIGN_IN], home: HOME });
    fake.showTab('s1');
  });

  it('opens the hidden panel on the tab, named for the harness, and gives its terminal focus', async () => {
    startHidden();
    const fake = renderDock([SHELL_TAB]);
    expect(screen.queryByRole('region', { name: 'Terminal' })).toBeNull();
    await start(fake);
    await waitFor(() => expect(current()).toBe('Sign in to Claude'));
    expect((await tabButtons()).map((button) => button.textContent)).toEqual(['zsh · cowork', 'Sign in to Claude']);
    await waitFor(() => expect(xterm.focus).toHaveBeenCalled());
    expect(fake.bridge.open).not.toHaveBeenCalled();
    act(() => fake.push({ tabs: [SHELL_TAB, { ...SIGN_IN, signIn: 'codexOwn' }], home: HOME }));
    expect(current()).toBe('Sign in to Codex');
  });

  it('comes forward from another tab, focused, when main asks again', async () => {
    const fake = renderDock([SHELL_TAB]);
    await waitFor(() => expect(xterm.mounted).toBe(1));
    await start(fake);
    await waitFor(() => expect(xterm.focus).toHaveBeenCalledTimes(1));
    await userEvent.click((await tabButtons())[0]);
    expect(current()).toBe('zsh · cowork');
    await waitFor(() => expect(xterm.focus).toHaveBeenCalledTimes(2));
    act(() => fake.showTab('s1'));
    expect(current()).toBe('Sign in to Claude');
    await waitFor(() => expect(xterm.focus).toHaveBeenCalledTimes(3));
    // Already in front: focus alone.
    act(() => fake.showTab('s1'));
    await waitFor(() => expect(xterm.focus).toHaveBeenCalledTimes(4));
  });

  it('shows under a dialog and leaves the dialog its focus', async () => {
    startHidden();
    const fake = renderDock([SHELL_TAB]);
    const button = focusInModal();
    await start(fake);
    await waitFor(() => expect(current()).toBe('Sign in to Claude'));
    await waitFor(() => expect(xterm.mounted).toBe(1));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(xterm.focus).not.toHaveBeenCalled();
    expect(button).toHaveFocus();
  });

  /* Settings, a card's Details: the dialog closes, and the terminal, which
     the dialog kept inert, takes the focus after it. */
  it.each([['a new tab', false], ['the tab in front', true]])('closes a dialog that shows the harness rows, and gives %s the focus', async (_name, inFront) => {
    const fake = fakeBridge(inFront ? [SIGN_IN] : [SHELL_TAB]);
    settingsBridge.current = fake.bridge;
    function Window() {
      const [open, setOpen] = useState(false);
      return <>
        <button type="button" onClick={() => setOpen(true)}>Settings</button>
        <Modal open={open} onClose={() => setOpen(false)} ariaLabel="Settings" closesForSignInTab><button type="button">Sign in</button></Modal>
        <UserTerminalDock available project={PROJECT} projects={[]} bridge={fake.bridge} />
      </>;
    }
    render(<Window />);
    await waitFor(() => expect(xterm.mounted).toBe(1));
    await userEvent.click(await screen.findByRole('button', { name: 'Settings' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sign in' })).toHaveFocus());
    const dialogs: number[] = [];
    xterm.focus.mockImplementation(() => { dialogs.push(document.querySelectorAll('[aria-modal]:not([data-closed]), .user-terminal [inert]').length); });
    if (inFront) act(() => fake.showTab('s1'));
    else await start(fake);
    await waitFor(() => expect(screen.queryByRole('dialog', { hidden: true })).toBeNull());
    await waitFor(() => expect(dialogs).toEqual([0]));
    expect(current()).toBe('Sign in to Claude');
    expect(screen.getByRole('button', { name: 'Settings' })).not.toHaveFocus();
  });

  /* Project settings, still open as the tab shows: its owner hides it and keeps its draft. */
  it('gives the terminal the focus of a dialog that waits for the tab, and closes nothing', async () => {
    const fake = fakeBridge([SHELL_TAB]);
    settingsBridge.current = fake.bridge;
    const onClose = vi.fn();
    function Window() {
      const [asked, setAsked] = useState(false);
      const waits = useWaitForSignInTab(false);
      return <>
        <button type="button" onClick={() => setAsked(true)}>Project settings</button>
        <Modal open={asked && !waits} onClose={onClose} ariaLabel="Project settings" waitsForSignInTab><input aria-label="Project name" /></Modal>
        <UserTerminalDock available project={PROJECT} projects={[]} bridge={fake.bridge} />
      </>;
    }
    render(<Window />);
    await waitFor(() => expect(xterm.mounted).toBe(1));
    await userEvent.click(await screen.findByRole('button', { name: 'Project settings' }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Project name' })).toHaveFocus());
    await start(fake);
    await waitFor(() => expect(screen.queryByRole('dialog', { hidden: true })).toBeNull());
    await waitFor(() => expect(xterm.focus).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Project settings' })).not.toHaveFocus();
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each([
    ['ended', { kind: 'exited', exitCode: 0 }, 'Process exited (code 0)'],
    ['never started', { kind: 'failed', exitCode: 127 }, '/usr/bin/claude exited with code 127.'],
  ] as const)('offers no new run once the login %s, unlike a shell', async (_name, state, words) => {
    renderDock([{ ...SIGN_IN, state }]);
    expect(await screen.findByText(words)).toBeVisible();
    expect(screen.queryByRole('button', { name: /^(Restart|Retry)$/ })).toBeNull();
  });

  it('works with a preload that has no show event', async () => {
    const fake = fakeBridge([SHELL_TAB]);
    mountDock({ ...fake, bridge: { ...fake.bridge, onShowTab: undefined } as unknown as Fake['bridge'] });
    expect(await tabButtons()).toHaveLength(1);
  });
});
