import { EventEmitter } from 'node:events';
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';

import type { PtyHostMessage, PtyHostRequest } from './launcher';

/* The pty host forkShellHost builds on: requests land in `sent`, and the test
   posts the host's messages and its exit. */
const pty = vi.hoisted(() => ({ make: null as null | (() => unknown) }));
/* The active account's data folder, which a test moves to switch accounts. */
const account = vi.hoisted(() => ({ root: '/accounts/a1' }));

/* The folder check's stat, watched so a test sees it run on fs/promises, off
   desktop main's thread, and can make it fail. */
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, stat: vi.fn(actual.stat) };
});
vi.mock('electron', () => ({
  dialog: { showOpenDialog: vi.fn() },
  ipcMain: { handle: vi.fn() },
  Menu: { getApplicationMenu: vi.fn() },
}));
vi.mock('../cowork-home', () => ({ accountDataRoot: () => account.root }));
vi.mock('./launch-wiring', () => ({ forkPtyChild: () => pty.make?.() }));
vi.mock('./user-terminal-store', () => ({
  readSavedUserTerminals: () => ({ tabs: [], defaultShell: null, screenReaderMode: false }),
  writeSavedUserTerminals: vi.fn(),
}));

import { ipcMain, Menu } from 'electron';

import { IPC } from '../../shared/ipc-channels';
import type { UserTerminals } from './user-terminal';
import { resetUserTerminalAvailable, setUserTerminalAvailable, takeUserTerminalChord, USER_TERMINAL_MENU_ID } from './user-terminal-keys';
import {
  checkFolder, endOtherAccountUserTerminals, forkShellHost, registerUserTerminalIpc, runSignInTab, shellStartCode, showSignInTab, userTerminalHandlers, userTerminalMenuItem,
} from './user-terminal-wiring';

function fakePtyChild() {
  const events = new EventEmitter();
  const child = {
    events,
    sent: [] as PtyHostRequest[],
    accepts: true,
    send: vi.fn((message: PtyHostRequest) => { child.sent.push(message); return child.accepts; }),
    start: vi.fn(), write: vi.fn(), resize: vi.fn(), hangUp: vi.fn(), stop: vi.fn(),
    onMessage: (listener: (message: PtyHostMessage) => void) => {
      events.on('message', listener);
      return () => { events.removeListener('message', listener); };
    },
    onGone: (listener: () => void) => {
      events.once('exit', listener);
      return () => { events.removeListener('exit', listener); };
    },
    post: (message: PtyHostMessage) => { events.emit('message', message); },
  };
  pty.make = () => child;
  return child;
}

const top = { name: 'top' };
const focus = vi.fn();
const window = { isDestroyed: () => false, webContents: { mainFrame: top, send: vi.fn(), focus } } as unknown as BrowserWindow;
const destroyedWindow = { isDestroyed: () => true, webContents: { mainFrame: top } } as unknown as BrowserWindow;
const fromTop = { senderFrame: top } as unknown as IpcMainInvokeEvent;
const OTHER_SENDERS = [
  { senderFrame: { name: 'preview' } },
  { senderFrame: { name: 'artifact', parent: top } },
  { senderFrame: null },
] as unknown as IpcMainInvokeEvent[];

/* The service's calls that read the saved tabs answer through a promise,
   since the folder checks stat off desktop main's thread. */
function fakeTerminals() {
  return {
    list: vi.fn(async () => ({ tabs: [], home: '/Users/me' })),
    restoredCount: vi.fn(async () => 2),
    open: vi.fn(async () => ({ id: 't1' })),
    restart: vi.fn(async () => ({ id: 't1' })),
    close: vi.fn(async () => true),
    rename: vi.fn(async () => ({ id: 't1' })),
    foreground: vi.fn(async () => ({ kind: 'program', name: 'sleep' })),
    page: vi.fn(() => ({ items: [] })),
    write: vi.fn(),
    resize: vi.fn(),
    settings: vi.fn(async () => ({ screenReaderMode: false })),
    changeSettings: vi.fn(async () => ({ screenReaderMode: true })),
  };
}

/* Each window call, the arguments the main frame sends, and the method that
   answers it. */
const CALLS: ReadonlyArray<{ channel: string; args: unknown[]; reaches: string | null; refused: unknown }> = [
  { channel: IPC.USER_TERMINAL_LIST, args: [], reaches: 'list', refused: null },
  { channel: IPC.USER_TERMINAL_RESTORED_COUNT, args: [], reaches: 'restoredCount', refused: null },
  { channel: IPC.USER_TERMINAL_OPEN, args: ['/tmp'], reaches: 'open', refused: null },
  { channel: IPC.USER_TERMINAL_RESTART, args: ['t1'], reaches: 'restart', refused: null },
  { channel: IPC.USER_TERMINAL_CLOSE, args: ['t1'], reaches: 'close', refused: false },
  { channel: IPC.USER_TERMINAL_RENAME, args: ['t1', 'auth'], reaches: 'rename', refused: null },
  { channel: IPC.USER_TERMINAL_FOREGROUND, args: ['t1'], reaches: 'foreground', refused: { kind: 'unknown' } },
  { channel: IPC.USER_TERMINAL_PAGE, args: ['t1', 1, 0], reaches: 'page', refused: null },
  { channel: IPC.USER_TERMINAL_INPUT, args: ['t1', 'ls\r'], reaches: 'write', refused: undefined },
  { channel: IPC.USER_TERMINAL_RESIZE, args: ['t1', 120, 40], reaches: 'resize', refused: undefined },
  { channel: IPC.USER_TERMINAL_SETTINGS_GET, args: [], reaches: 'settings', refused: null },
  { channel: IPC.USER_TERMINAL_SETTINGS_SET, args: [{ screenReaderMode: true }], reaches: 'changeSettings', refused: null },
  { channel: IPC.USER_TERMINAL_CHOOSE_FOLDER, args: [], reaches: null, refused: null },
  { channel: IPC.USER_TERMINAL_AVAILABLE, args: [true], reaches: null, refused: undefined },
  { channel: IPC.USER_TERMINAL_FOCUS_WINDOW, args: [], reaches: null, refused: undefined },
];

function handlersFor(terminals = fakeTerminals(), mainWindow: BrowserWindow | null = window) {
  const actions = { chooseFolder: vi.fn(async () => '/Users/me/Projects'), setAvailable: vi.fn() };
  const handlers = userTerminalHandlers(terminals as unknown as UserTerminals, () => mainWindow, actions);
  return { handlers, terminals, actions };
}

describe('user terminal IPC, both ways', () => {
  it('handles every window call the channel map names, and only those', () => {
    const { handlers } = handlersFor();
    const pushed = new Set<string>([IPC.USER_TERMINAL_DATA, IPC.USER_TERMINAL_CHANGED, IPC.USER_TERMINAL_TOGGLE, IPC.USER_TERMINAL_NEW_TAB, IPC.USER_TERMINAL_SHOW_TAB]);
    const named = Object.values(IPC).filter((channel) => channel.startsWith('user-terminal:') && !pushed.has(channel));
    expect(Object.keys(handlers).sort()).toEqual([...named].sort());
    expect(CALLS.map((call) => call.channel).sort()).toEqual([...named].sort());
  });

  it.each(CALLS)('$channel answers the main window top frame', async ({ channel, args, reaches }) => {
    const { handlers, terminals, actions } = handlersFor();
    focus.mockClear();
    await handlers[channel](fromTop, ...args);
    if (reaches) expect(terminals[reaches as keyof typeof terminals]).toHaveBeenCalledWith(...args);
    if (channel === IPC.USER_TERMINAL_CHOOSE_FOLDER) expect(actions.chooseFolder).toHaveBeenCalledWith(window);
    if (channel === IPC.USER_TERMINAL_AVAILABLE) expect(actions.setAvailable).toHaveBeenCalledWith(true);
    expect(focus).toHaveBeenCalledTimes(channel === IPC.USER_TERMINAL_FOCUS_WINDOW ? 1 : 0);
  });

  it.each(CALLS)('$channel refuses every other sender, and the top frame of a gone or destroyed window, and changes nothing', async ({ channel, args, refused }) => {
    const refusals: Array<[IpcMainInvokeEvent, BrowserWindow | null]> = [
      ...OTHER_SENDERS.map((sender): [IpcMainInvokeEvent, BrowserWindow | null] => [sender, window]),
      [fromTop, null],
      [fromTop, destroyedWindow],
    ];
    focus.mockClear();
    for (const [sender, mainWindow] of refusals) {
      const { handlers, terminals, actions } = handlersFor(fakeTerminals(), mainWindow);
      expect(await handlers[channel](sender, ...args)).toEqual(refused);
      for (const method of Object.values(terminals)) expect(method).not.toHaveBeenCalled();
      expect(actions.chooseFolder).not.toHaveBeenCalled();
      expect(actions.setAvailable).not.toHaveBeenCalled();
    }
    expect(focus).not.toHaveBeenCalled();
  });

  it('refuses a start that carries a command, a shell or an environment beside the folder', async () => {
    const { handlers, terminals } = handlersFor();
    const open = handlers[IPC.USER_TERMINAL_OPEN];
    for (const args of [[], ['/tmp', 'rm -rf ~'], ['/tmp', '/bin/sh'], ['/tmp', { MINDSHUB_API_KEY: 'mdb_x' }], ['/tmp', undefined]]) {
      expect(await open(fromTop, ...args)).toBeNull();
    }
    expect(terminals.open).not.toHaveBeenCalled();
    expect(await open(fromTop, '/tmp')).toEqual({ id: 't1' });
    expect(terminals.open).toHaveBeenCalledWith('/tmp');
  });

  it("gives the main window's page the keyboard, so keys typed after a chord from the in-app browser reach the terminal", async () => {
    const { handlers } = handlersFor();
    focus.mockClear();
    await handlers[IPC.USER_TERMINAL_FOCUS_WINDOW](fromTop);
    expect(focus).toHaveBeenCalledTimes(1);
    await handlers[IPC.USER_TERMINAL_FOCUS_WINDOW](OTHER_SENDERS[1]);
    expect(focus).toHaveBeenCalledTimes(1);
  });
});

describe('forkShellHost', () => {
  it("asks the host what holds the pty, and answers 'unknown' when the host is silent, gone or refuses the request", async () => {
    vi.useFakeTimers();
    try {
      const child = fakePtyChild();
      const host = forkShellHost();
      const answered = host.foreground();
      const request = child.sent[0];
      expect(request).toMatchObject({ type: 'process', requestId: expect.any(String) });
      const requestId = (request as { requestId: string }).requestId;
      child.post({ type: 'process', requestId: 'other', foreground: { kind: 'idle' } });
      child.post({ type: 'process', requestId, foreground: { kind: 'program', name: 'zsh' } });
      await expect(answered).resolves.toEqual({ kind: 'program', name: 'zsh' });

      const idle = host.foreground();
      child.post({ type: 'process', requestId: (child.sent[1] as { requestId: string }).requestId, foreground: { kind: 'idle' } });
      await expect(idle).resolves.toEqual({ kind: 'idle' });

      // The shell's own group holds the pty: the answer keeps the name and
      // command line, so the service can tell an `exec`ed program from the shell.
      const leader = host.foreground();
      const leaderAnswer = { kind: 'leader', name: 'ssh', command: 'ssh bastion' } as const;
      child.post({ type: 'process', requestId: (child.sent[2] as { requestId: string }).requestId, foreground: leaderAnswer });
      await expect(leader).resolves.toEqual(leaderAnswer);

      // A host that never answers: the check doesn't fail open to 'idle'.
      const silent = host.foreground();
      await vi.advanceTimersByTimeAsync(1_999);
      let settled = false;
      void silent.then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await expect(silent).resolves.toEqual({ kind: 'unknown' });

      const lost = host.foreground();
      child.events.emit('exit');
      await expect(lost).resolves.toEqual({ kind: 'unknown' });

      child.accepts = false;
      await expect(host.foreground()).resolves.toEqual({ kind: 'unknown' });
      expect(child.events.listenerCount('message')).toBe(0);
      expect(child.events.listenerCount('exit')).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("passes start, input, size, stop and the host's messages straight through", () => {
    const child = fakePtyChild();
    const host = forkShellHost();
    const request = { cliPath: '/bin/zsh', args: ['-l'], cwd: '/tmp', env: {}, cols: 80, rows: 24 };
    host.start(request);
    host.write('ls\r');
    host.resize(120, 40);
    const messages = vi.fn();
    host.onMessage(messages);
    child.post({ type: 'data', data: '$ ' });
    host.stop();
    expect(child.start).toHaveBeenCalledWith(request);
    expect(child.write).toHaveBeenCalledWith('ls\r');
    expect(child.resize).toHaveBeenCalledWith(120, 40);
    expect(messages).toHaveBeenCalledWith({ type: 'data', data: '$ ' });
    expect(child.stop).toHaveBeenCalled();
  });
});

describe('shellStartCode', () => {
  it('answers null for a runnable shell, 127 for a missing one and 126 for one that cannot run', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'shells-'));
    try {
      const plain = path.join(dir, 'plain');
      writeFileSync(plain, '#!/bin/sh\n');
      chmodSync(plain, 0o644);
      expect(shellStartCode('/bin/sh')).toBeNull();
      expect(shellStartCode(path.join(dir, 'missing'))).toBe(127);
      expect(shellStartCode(plain)).toBe(126);
      expect(shellStartCode(dir)).toBe(126);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('checkFolder', () => {
  it("reads a folder as a folder, a path that isn't one as missing, and a stat that can't tell as unreadable", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'folders-'));
    try {
      const file = path.join(dir, 'file');
      writeFileSync(file, '');
      symlinkSync(path.join(dir, 'loop-b'), path.join(dir, 'loop-a'));
      symlinkSync(path.join(dir, 'loop-a'), path.join(dir, 'loop-b'));
      expect(await checkFolder(dir)).toBe('folder');
      expect(await checkFolder(path.join(dir, 'missing'))).toBe('missing');
      expect(await checkFolder(file)).toBe('missing');
      expect(await checkFolder(path.join(file, 'below'))).toBe('missing');
      expect(await checkFolder(path.join(dir, 'loop-a'))).toBe('missing');
      expect(stat).toHaveBeenCalledWith(dir);

      // The user revoked the app's access to the folder, or its disk failed.
      vi.mocked(stat).mockRejectedValueOnce(Object.assign(new Error('EACCES: permission denied, stat'), { code: 'EACCES' }));
      expect(await checkFolder(dir)).toBe('unreadable');
      vi.mocked(stat).mockRejectedValueOnce(Object.assign(new Error('EIO: i/o error, stat'), { code: 'EIO' }));
      expect(await checkFolder(dir)).toBe('unreadable');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('View › Terminal', () => {
  it.each([['darwin', 'CmdOrCtrl+J'], ['linux', 'CmdOrCtrl+`'], ['win32', 'CmdOrCtrl+`']] as const)('starts hidden, shows its key on %s without registering it, and asks the window to toggle', (platform, accelerator) => {
    const item = userTerminalMenuItem(() => window, platform);
    expect(item).toMatchObject({ label: 'Terminal', accelerator, registerAccelerator: false, visible: false });
    (item.click as () => void)();
    expect(window.webContents.send).toHaveBeenCalledWith(IPC.USER_TERMINAL_TOGGLE);
  });
});

describe('a sign-out and an account switch', () => {
  it("keep the shells while the account's folder stays the same, as after a sign-out, and end them once another account's folder is active", async () => {
    vi.stubEnv('SHELL', '/bin/sh');
    try {
      const child = fakePtyChild();
      registerUserTerminalIpc(() => window);
      const handler = vi.mocked(ipcMain.handle).mock.calls.find(([channel]) => channel === IPC.USER_TERMINAL_OPEN)![1];
      expect(await handler(fromTop, '/tmp')).toMatchObject({ folder: '/tmp' });
      await vi.waitFor(() => expect(child.start).toHaveBeenCalled());
      // The folder check stats on fs/promises, off desktop main's thread.
      expect(stat).toHaveBeenCalledWith('/tmp');

      endOtherAccountUserTerminals();
      expect(child.stop).not.toHaveBeenCalled();

      account.root = '/accounts/a2';
      endOtherAccountUserTerminals();
      expect(child.stop).toHaveBeenCalledTimes(1);
    } finally {
      account.root = '/accounts/a1';
      vi.unstubAllEnvs();
    }
  });
});

describe('a sign-in tab', () => {
  const login = { harness: 'codexOwn', file: '/bin/sh', args: ['login'], env: { HOME: '/Users/me' }, timeoutMs: 600_000 } as const;
  const send = vi.mocked(window.webContents.send);
  const shown = () => send.mock.calls.filter(([channel]) => channel === IPC.USER_TERMINAL_SHOW_TAB);

  it('starts nothing and answers false while the window shows no Terminal', async () => {
    const child = fakePtyChild();
    registerUserTerminalIpc(() => window);
    send.mockClear();
    await expect(runSignInTab(login)).resolves.toBe(false);
    expect(child.start).not.toHaveBeenCalled();
    expect(shown()).toEqual([]);
  });

  it('sends the window the tab to show and nothing of the command, and ends when the window loads a new document', async () => {
    const child = fakePtyChild();
    registerUserTerminalIpc(() => window);
    setUserTerminalAvailable(true);
    send.mockClear();
    try {
      const done = runSignInTab(login);
      await vi.waitFor(() => expect(child.start).toHaveBeenCalledWith(expect.objectContaining({ cliPath: login.file, args: login.args, env: login.env })));
      showSignInTab('claudeOwn');
      expect(shown()).toEqual([[IPC.USER_TERMINAL_SHOW_TAB, expect.any(String)]]);
      showSignInTab('codexOwn');
      expect(shown()).toHaveLength(2);
      expect(shown()[1]).toEqual(shown()[0]);
      expect(child.start).toHaveBeenCalledTimes(1);
      endOtherAccountUserTerminals();
      await expect(done).resolves.toBe(false);
      expect(child.stop).toHaveBeenCalledTimes(1);
    } finally {
      setUserTerminalAvailable(false);
    }
  });
});

describe('countUserTerminalJobs', () => {
  it("answers 0 before the terminal service exists, and the service's job count after", async () => {
    vi.resetModules();
    const wiring = await import('./user-terminal-wiring');
    const { UserTerminals: FreshUserTerminals } = await import('./user-terminal');
    expect(await wiring.countUserTerminalJobs()).toBe(0);

    const jobCount = vi.spyOn(FreshUserTerminals.prototype, 'jobCount').mockResolvedValue(2);
    try {
      wiring.registerUserTerminalIpc(() => window);
      expect(await wiring.countUserTerminalJobs()).toBe(2);
      expect(jobCount).toHaveBeenCalledTimes(1);
    } finally {
      jobCount.mockRestore();
    }
  });
});

describe('the main window loading a new document', () => {
  it('takes the chords back from the Terminal and hides View › Terminal until the new document reports', () => {
    const item = { visible: true };
    const getMenuItemById = vi.fn(() => item);
    vi.mocked(Menu.getApplicationMenu).mockReturnValue({ getMenuItemById } as unknown as Menu);
    const send = vi.fn();
    const shown = { isDestroyed: () => false, webContents: { send } } as unknown as BrowserWindow;
    try {
      setUserTerminalAvailable(true);
      expect(takeUserTerminalChord(shown, 'new', false)).toBe(true);
      resetUserTerminalAvailable();
      expect(takeUserTerminalChord(shown, 'new', false)).toBe(false);
      expect(send).toHaveBeenCalledTimes(1);
      expect(getMenuItemById).toHaveBeenCalledWith(USER_TERMINAL_MENU_ID);
      expect(item.visible).toBe(false);
    } finally {
      vi.mocked(Menu.getApplicationMenu).mockReset();
      setUserTerminalAvailable(false);
    }
  });
});
