import { describe, expect, it, type Mock, vi } from 'vitest';

const diagnostics = vi.hoisted(() => ({ diagnostic: vi.fn() }));
vi.mock('../../shared/diagnostics', () => diagnostics);

import type { PtyHostForeground } from '../../shared/user-terminal';
import type { PtyHostMessage, PtyStartRequest } from './launcher';
import {
  FALLBACK_SHELL, loginShell, parseEtcShells, userTerminalEnv, UserTerminals,
  type FolderCheck, type ShellHost, type UserTerminalDeps, type UserTerminalEvent,
} from './user-terminal';
import { NO_SAVED_USER_TERMINALS, type SavedUserTerminals } from './user-terminal-store';

interface FakeHost extends ShellHost {
  started: PtyStartRequest | null;
  writes: string[];
  stopped: boolean;
  answer: PtyHostForeground;
  foreground: Mock<ShellHost['foreground']>;
  send(message: PtyHostMessage): void;
  gone(): void;
}

function fakeHost(): FakeHost {
  let listener: ((message: PtyHostMessage) => void) | null = null;
  let goneListener: (() => void) | null = null;
  const host: FakeHost = {
    started: null,
    writes: [],
    stopped: false,
    answer: { kind: 'idle' },
    start(request) { host.started = request; },
    write(data) { host.writes.push(data); },
    resize: vi.fn(),
    foreground: vi.fn(async () => host.answer),
    stop() { host.stopped = true; },
    onMessage(l) { listener = l; },
    onGone(l) { goneListener = l; },
    send(message) { listener?.(message); },
    gone() { goneListener?.(); },
  };
  return host;
}

const FOLDERS = ['/Users/me', '/Users/me/Projects/cowork', '/tmp'];

function setup(options: {
  saved?: SavedUserTerminals;
  accounts?: Record<string, SavedUserTerminals>;
  env?: NodeJS.ProcessEnv;
  startCode?: (shell: string) => number | null;
} = {}) {
  const hosts: FakeHost[] = [];
  const events: UserTerminalEvent[] = [];
  const writes: Array<{ root: string; saved: SavedUserTerminals }> = [];
  const saved = new Map<string, SavedUserTerminals>([
    ['/accounts/a1', options.saved ?? NO_SAVED_USER_TERMINALS],
    ...Object.entries(options.accounts ?? {}),
  ]);
  /* The folders that exist now; a test removes one to eject its drive. */
  const folders = new Set(FOLDERS);
  /* The folders whose stat fails with EACCES, as after the user revokes the
     app's access to them. */
  const unreadable = new Set<string>();
  const failures = { read: false, write: false, fork: false };
  let root = '/accounts/a1';
  let ids = 0;
  const deps: UserTerminalDeps = {
    accountRoot: () => root,
    read: (r) => {
      if (failures.read) throw Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' });
      return saved.get(r) ?? NO_SAVED_USER_TERMINALS;
    },
    write: (r, value) => {
      if (failures.write) throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
      writes.push({ root: r, saved: value });
      saved.set(r, value);
    },
    forkHost: () => {
      if (failures.fork) throw Object.assign(new Error('spawn EAGAIN'), { code: 'EAGAIN' });
      const host = fakeHost();
      hosts.push(host);
      return host;
    },
    parentEnv: () => options.env ?? { SHELL: '/bin/bash', HOME: '/Users/me', PATH: '/usr/bin:/bin' },
    home: () => '/Users/me',
    newId: () => `t${++ids}`,
    checkFolder: vi.fn(async (folder: string): Promise<FolderCheck> => {
      if (unreadable.has(folder)) return 'unreadable';
      return folders.has(folder) ? 'folder' : 'missing';
    }),
    shellStartCode: options.startCode ?? (() => null),
    listedShells: () => ['/bin/bash', '/bin/zsh', '/bin/sh'],
    emit: (event) => { events.push(event); },
  };
  const terminals = new UserTerminals(deps);
  return { terminals, hosts, events, writes, failures, folders, unreadable, deps, switchAccount: (next: string) => { root = next; } };
}

/* A folder check that answers only when the test lets it. */
function heldFolderCheck(deps: UserTerminalDeps) {
  const waiting: Array<() => void> = [];
  vi.mocked(deps.checkFolder).mockImplementation(() => new Promise<FolderCheck>((resolve) => { waiting.push(() => resolve('folder')); }));
  return { waiting, answerAll: () => { for (const answer of waiting.splice(0)) answer(); } };
}

describe('userTerminalEnv', () => {
  it("keeps the user's launch values and drops Cowork's, main's own and every other variable", () => {
    const env = userTerminalEnv({
      HOME: '/Users/me', USER: 'me', LOGNAME: 'me', SHELL: '/bin/bash', TMPDIR: '/var/tmp/', PATH: '/usr/bin:/bin',
      LANG: 'de_DE.UTF-8', SSH_AUTH_SOCK: '/private/tmp/agent.sock',
      COWORK_SERVER_DIR: '/Users/me/Projects/cowork-server', COWORK_DEV_HOME: '/Users/me/.cowork-factory',
      MINDSHUB_API_KEY: 'mdb_planted_key_value', MINDS_API_HOST: 'https://api.example.test',
      ANTON_MODEL: 'planted', UV_TOOL_DIR: '/Users/me/.cowork-uv/tools', UV_NO_SYNC: '1', ELECTRON_RUN_AS_NODE: '1',
    });
    expect(env).toEqual({
      HOME: '/Users/me', USER: 'me', LOGNAME: 'me', SHELL: '/bin/bash', TMPDIR: '/var/tmp/', PATH: '/usr/bin:/bin',
      LANG: 'de_DE.UTF-8', SSH_AUTH_SOCK: '/private/tmp/agent.sock', COLORTERM: 'truecolor',
    });
  });

  it('adds a UTF-8 LANG only when the user has none, and leaves TERM to node-pty', () => {
    expect(userTerminalEnv({ HOME: '/Users/me', TERM: 'dumb' })).toEqual({ HOME: '/Users/me', COLORTERM: 'truecolor', LANG: 'en_US.UTF-8' });
  });
});

describe('shell helpers', () => {
  it('reads the login shell from $SHELL, falling back to zsh', () => {
    expect(loginShell({ SHELL: '/bin/bash' })).toBe('/bin/bash');
    expect(loginShell({})).toBe(FALLBACK_SHELL);
    expect(loginShell({ SHELL: 'bash' })).toBe(FALLBACK_SHELL);
  });

  it('lists the absolute shells /etc/shells names, once each, without comments', () => {
    expect(parseEtcShells('# List of acceptable shells\n\n/bin/bash\n/bin/zsh # default\nnot-a-path\n/bin/bash\n')).toEqual(['/bin/bash', '/bin/zsh']);
  });
});

describe('UserTerminals', () => {
  it('starts the login shell as a login shell in the picked folder, opening until it prints', async () => {
    const { terminals, hosts, events } = setup();
    const tab = await terminals.open('/Users/me/Projects/cowork');
    expect(tab).toMatchObject({ folder: '/Users/me/Projects/cowork', shell: '/bin/bash', name: null, restored: false, run: 1, state: { kind: 'opening' } });
    expect(hosts[0].started).toMatchObject({ claudePath: '/bin/bash', args: ['-l'], cwd: '/Users/me/Projects/cowork' });
    expect(hosts[0].started?.env).toMatchObject({ SHELL: '/bin/bash', COLORTERM: 'truecolor' });

    hosts[0].send({ type: 'data', data: 'bash-5.2$ ' });
    expect((await terminals.list())!.tabs[0].state).toEqual({ kind: 'running' });
    expect(events.at(-1)).toEqual({ type: 'data', id: tab!.id, run: 1, chunk: { seq: 1, data: 'bash-5.2$ ' } });
  });

  it("gives an opened, a restored and a restarted tab's shell exactly the eight launch names and COLORTERM", async () => {
    const planted: NodeJS.ProcessEnv = {
      HOME: '/Users/me', USER: 'me', LOGNAME: 'me', SHELL: '/bin/bash', TMPDIR: '/var/tmp/', PATH: '/usr/bin:/bin',
      LANG: 'de_DE.UTF-8', SSH_AUTH_SOCK: '/private/tmp/agent.sock',
      MINDSHUB_API_KEY: 'mdb_planted_key_value', COWORK_DEV_HOME: '/Users/me/.cowork-factory',
      UV_TOOL_DIR: '/Users/me/.cowork-uv/tools', UV_TOOL_BIN_DIR: '/Users/me/.cowork-uv/bin',
    };
    const expected = {
      HOME: '/Users/me', USER: 'me', LOGNAME: 'me', SHELL: '/bin/bash', TMPDIR: '/var/tmp/', PATH: '/usr/bin:/bin',
      LANG: 'de_DE.UTF-8', SSH_AUTH_SOCK: '/private/tmp/agent.sock', COLORTERM: 'truecolor',
    };
    const saved: SavedUserTerminals = { tabs: [{ id: 'r', folder: '/tmp', shell: '/bin/bash', name: null }], defaultShell: null, screenReaderMode: false };
    const { terminals, hosts } = setup({ saved, env: planted });
    await terminals.list();
    const opened = (await terminals.open('/Users/me'))!;
    hosts[1].send({ type: 'exit', exitCode: 0 });
    await terminals.restart(opened.id);
    expect(hosts.map((h) => h.started?.cwd)).toEqual(['/tmp', '/Users/me', '/Users/me']);
    for (const host of hosts) expect(host.started?.env).toEqual(expected);

    const withoutLang = { ...planted };
    delete withoutLang.LANG;
    const unset = setup({ env: withoutLang });
    await unset.terminals.open('/tmp');
    expect(unset.hosts[0].started?.env).toEqual({ ...expected, LANG: 'en_US.UTF-8' });
  });

  it('refuses a start that names anything but an existing absolute folder', async () => {
    const { terminals, hosts } = setup();
    for (const folder of ['relative/path', '/no/such/folder', 42, null, { folder: '/tmp' }, ['/tmp']]) {
      expect(await terminals.open(folder)).toBeNull();
    }
    expect(hosts).toHaveLength(0);
  });

  it('keeps an exited tab with its code, and a shell that ends before printing failed', async () => {
    const { terminals, hosts } = setup();
    const printed = (await terminals.open('/tmp'))!;
    hosts[0].send({ type: 'data', data: '$ ' });
    hosts[0].send({ type: 'exit', exitCode: 1 });
    const silent = (await terminals.open('/tmp'))!;
    hosts[1].send({ type: 'exit', exitCode: 2 });
    const tabs = (await terminals.list())!.tabs;
    expect(tabs.find((t) => t.id === printed.id)?.state).toStrictEqual({ kind: 'exited', exitCode: 1 });
    expect(tabs.find((t) => t.id === silent.id)?.state).toStrictEqual({ kind: 'failed', exitCode: 2 });
    expect(hosts[0].stopped && hosts[1].stopped).toBe(true);
    expect(terminals.page(printed.id, 1, 0)).toMatchObject({ status: 'exited', exitCode: 1, items: [{ seq: 1, data: '$ ' }] });
  });

  it('keeps the signal that ended a shell beside its code', async () => {
    const { terminals, hosts } = setup();
    const printed = (await terminals.open('/tmp'))!;
    hosts[0].send({ type: 'data', data: '$ ' });
    // `kill -9 $$`: node-pty reports code 0 and the signal apart.
    hosts[0].send({ type: 'exit', exitCode: 0, signal: 9 });
    const silent = (await terminals.open('/tmp'))!;
    hosts[1].send({ type: 'exit', exitCode: 0, signal: 15 });
    const tabs = (await terminals.list())!.tabs;
    expect(tabs.find((t) => t.id === printed.id)?.state).toStrictEqual({ kind: 'exited', exitCode: 0, signal: 9 });
    expect(tabs.find((t) => t.id === silent.id)?.state).toStrictEqual({ kind: 'failed', exitCode: 0, signal: 15 });
  });

  it("fails a shell that can't run with its own code, without forking a host", async () => {
    const { terminals, hosts } = setup({ startCode: (shell) => (shell === '/bin/bash' ? 127 : null) });
    expect((await terminals.open('/tmp'))?.state).toEqual({ kind: 'failed', exitCode: 127 });
    expect(hosts).toHaveLength(0);
  });

  it('fails a run whose host fails to fork, and a Restart tries again', async () => {
    const { terminals, hosts, failures } = setup();
    failures.fork = true;
    const tab = (await terminals.open('/tmp'))!;
    expect(tab.state).toStrictEqual({ kind: 'failed', exitCode: null });
    expect(terminals.page(tab.id, 1, 0)).toMatchObject({ status: 'exited', exitCode: null });
    expect(diagnostics.diagnostic).toHaveBeenCalledWith('main.factory.user_terminal', 'WARNING', 'user_terminal_host_fork_failed', expect.any(Error));
    failures.fork = false;
    expect(await terminals.restart(tab.id)).toMatchObject({ run: 2, state: { kind: 'opening' } });
    expect(hosts).toHaveLength(1);
  });

  it('ends a run whose host goes away or fails to start, and logs both', async () => {
    diagnostics.diagnostic.mockClear();
    const { terminals, hosts } = setup();
    await terminals.open('/tmp');
    await terminals.open('/tmp');
    hosts[0].send({ type: 'data', data: '$ ' });
    hosts[0].gone();
    hosts[1].send({ type: 'error', reason: 'native module missing', where: 'start' });
    expect((await terminals.list())!.tabs.map((t) => t.state)).toEqual([{ kind: 'exited', exitCode: null }, { kind: 'failed', exitCode: null }]);
    expect(diagnostics.diagnostic).toHaveBeenCalledWith('main.factory.user_terminal', 'WARNING', 'user_terminal_host_gone');
    expect(diagnostics.diagnostic).toHaveBeenCalledWith('main.factory.user_terminal', 'WARNING', 'user_terminal_host_start_failed');
  });

  it('keeps a printing run through a later host error, so its own exit still lands', async () => {
    diagnostics.diagnostic.mockClear();
    const { terminals, hosts } = setup();
    const tab = (await terminals.open('/tmp'))!;
    hosts[0].send({ type: 'data', data: '$ ' });
    hosts[0].send({ type: 'error', reason: 'ioctl(2) failed, EBADF', where: 'resize' });
    hosts[0].send({ type: 'error', reason: 'boom', where: 'uncaughtException' });
    expect(terminals.page(tab.id, 1, 0)?.status).toBe('running');
    expect(hosts[0].stopped).toBe(false);
    hosts[0].send({ type: 'exit', exitCode: 130 });
    expect((await terminals.list())!.tabs[0].state).toEqual({ kind: 'exited', exitCode: 130 });
    expect(diagnostics.diagnostic).toHaveBeenCalledWith('main.factory.user_terminal', 'WARNING', 'user_terminal_host_resize_failed');
    expect(diagnostics.diagnostic).toHaveBeenCalledWith('main.factory.user_terminal', 'WARNING', 'user_terminal_host_uncaught_exception');

    // An error before the shell printed anything, other than a resize's, ends the run.
    const opening = (await terminals.open('/tmp'))!;
    hosts[1].send({ type: 'error', reason: 'boom', where: 'unhandledRejection' });
    expect((await terminals.list())!.tabs.find((t) => t.id === opening.id)?.state).toEqual({ kind: 'failed', exitCode: null });
  });

  it('leaves a resize error before the shell printed to the exit that follows, so its code lands', async () => {
    const { terminals, hosts } = setup();
    const tab = (await terminals.open('/tmp'))!;
    // A profile runs `exit 2`, and a resize lands while the pty closes.
    hosts[0].send({ type: 'error', reason: 'ioctl(2) failed, EBADF', where: 'resize' });
    expect(terminals.page(tab.id, 1, 0)?.status).toBe('running');
    expect(hosts[0].stopped).toBe(false);
    hosts[0].send({ type: 'exit', exitCode: 2 });
    expect((await terminals.list())!.tabs[0].state).toStrictEqual({ kind: 'failed', exitCode: 2 });
  });

  it("fails a run whose folder is gone when it starts, with no shell, at the first show and on Restart", async () => {
    const saved: SavedUserTerminals = { tabs: [{ id: 'a', folder: '/Users/me/Projects/cowork', shell: '/bin/bash', name: null }], defaultShell: null, screenReaderMode: false };
    const { terminals, hosts, events, folders } = setup({ saved });
    expect(await terminals.restoredCount()).toBe(1);
    // The worktree is removed before the panel first shows.
    folders.delete('/Users/me/Projects/cowork');
    const missing = { kind: 'failed', exitCode: null, missingFolder: true };
    expect((await terminals.list())!.tabs[0].state).toStrictEqual(missing);
    expect(hosts).toHaveLength(0);
    expect(terminals.page('a', 1, 0)).toMatchObject({ status: 'exited', exitCode: null });
    expect(events.at(-1)).toMatchObject({ type: 'changed', list: { tabs: [{ id: 'a', state: missing }] } });

    const opened = (await terminals.open('/tmp'))!;
    hosts[0].send({ type: 'exit', exitCode: 0 });
    folders.delete('/tmp');
    expect((await terminals.restart(opened.id))?.state).toStrictEqual(missing);
    expect(hosts).toHaveLength(1);
  });

  it("fails a run whose folder can't be read with no shell and no missing-folder mark, and opens no tab there", async () => {
    diagnostics.diagnostic.mockClear();
    const { terminals, hosts, unreadable } = setup();
    const tab = (await terminals.open('/tmp'))!;
    hosts[0].send({ type: 'exit', exitCode: 0 });
    // The user revokes the app's access to the folder, so its stat answers EACCES.
    unreadable.add('/tmp');
    expect((await terminals.restart(tab.id))?.state).toStrictEqual({ kind: 'failed', exitCode: null, unreadableFolder: true });
    expect(terminals.page(tab.id, 2, 0)).toMatchObject({ status: 'exited', exitCode: null });
    expect(diagnostics.diagnostic).toHaveBeenCalledWith('main.factory.user_terminal', 'WARNING', 'user_terminal_folder_unreadable');
    expect(await terminals.open('/tmp')).toBeNull();
    expect(hosts).toHaveLength(1);
  });

  it('forks no shell for a restored tab when the account switches while its folder is checked', async () => {
    const { terminals, hosts, deps, switchAccount } = setup({
      saved: { tabs: [{ id: 'a', folder: '/tmp', shell: '/bin/bash', name: null }], defaultShell: null, screenReaderMode: false },
    });
    expect(await terminals.restoredCount()).toBe(1);
    const held = heldFolderCheck(deps);
    const listing = terminals.list();
    await vi.waitFor(() => expect(held.waiting).toHaveLength(1));
    switchAccount('/accounts/b2');
    held.answerAll();
    expect(await listing).toEqual({ tabs: [], home: '/Users/me' });
    expect(hosts).toHaveLength(0);
  });

  it('forks no host for a tab closed while its folder was checked', async () => {
    const { terminals, hosts, deps } = setup();
    const tab = (await terminals.open('/tmp'))!;
    hosts[0].send({ type: 'exit', exitCode: 0 });
    const held = heldFolderCheck(deps);
    const restarting = terminals.restart(tab.id);
    await vi.waitFor(() => expect(held.waiting).toHaveLength(1));
    expect(await terminals.close(tab.id)).toBe(true);
    held.answerAll();
    expect(await restarting).toBeNull();
    expect(hosts).toHaveLength(1);
  });

  it('restarts an ended tab on a fresh run, so a page for the old run reads nothing', async () => {
    const { terminals, hosts } = setup();
    const tab = (await terminals.open('/tmp'))!;
    hosts[0].send({ type: 'data', data: 'old output' });
    hosts[0].send({ type: 'exit', exitCode: 1 });
    expect(await terminals.restart(tab.id)).toMatchObject({ run: 2, state: { kind: 'opening' } });
    expect(hosts).toHaveLength(2);
    expect(terminals.page(tab.id, 1, 0)).toBeNull();
    expect(terminals.page(tab.id, 2, 0)).toMatchObject({ items: [], status: 'running' });
    hosts[0].send({ type: 'data', data: 'late output from the old host' });
    expect(terminals.page(tab.id, 2, 0)?.items).toEqual([]);
  });

  it("doesn't restart a running tab", async () => {
    const { terminals, hosts } = setup();
    const tab = (await terminals.open('/tmp'))!;
    expect(await terminals.restart(tab.id)).toBeNull();
    expect(hosts).toHaveLength(1);
  });

  it('pages the buffer after the last seq a view drew, then the live stream continues', async () => {
    const { terminals, hosts } = setup();
    const tab = (await terminals.open('/tmp'))!;
    for (const line of ['1\r\n', '2\r\n', '3\r\n']) hosts[0].send({ type: 'data', data: line });
    expect(terminals.page(tab.id, 1, 0)).toMatchObject({ items: [{ seq: 1 }, { seq: 2 }, { seq: 3 }], nextSeq: 3 });
    expect(terminals.page(tab.id, 1, 2)).toMatchObject({ items: [{ seq: 3, data: '3\r\n' }], nextSeq: 3 });
  });

  it("passes the host's close check answer through, and answers idle for an ended or unknown tab", async () => {
    const { terminals, hosts } = setup();
    const tab = (await terminals.open('/tmp'))!;
    await expect(terminals.foreground(tab.id)).resolves.toEqual({ kind: 'idle' });
    hosts[0].answer = { kind: 'program', name: 'npm run dev' };
    await expect(terminals.foreground(tab.id)).resolves.toEqual({ kind: 'program', name: 'npm run dev' });
    hosts[0].answer = { kind: 'unknown' };
    await expect(terminals.foreground(tab.id)).resolves.toEqual({ kind: 'unknown' });
    hosts[0].send({ type: 'exit', exitCode: 0 });
    await expect(terminals.foreground(tab.id)).resolves.toEqual({ kind: 'idle' });
    await expect(terminals.foreground('missing')).resolves.toEqual({ kind: 'idle' });
  });

  it('reads the shell itself holding the pty as idle, and a program the shell `exec`ed into as a job', async () => {
    const { terminals, hosts } = setup();
    const tab = (await terminals.open('/tmp'))!;
    for (const name of ['bash', 'zsh', 'sh', '/bin/zsh']) {
      hosts[0].answer = { kind: 'leader', name, command: `-${name}` };
      await expect(terminals.foreground(tab.id)).resolves.toEqual({ kind: 'idle' });
    }
    hosts[0].answer = { kind: 'leader', name: 'ssh', command: 'ssh bastion' };
    await expect(terminals.foreground(tab.id)).resolves.toEqual({ kind: 'program', name: 'ssh bastion' });
    hosts[0].answer = { kind: 'leader', name: 'tmux', command: '' };
    await expect(terminals.foreground(tab.id)).resolves.toEqual({ kind: 'program', name: 'tmux' });

    // A login shell /etc/shells doesn't list is still the tab's own shell.
    const fish = setup({ env: { SHELL: '/opt/homebrew/bin/fish', HOME: '/Users/me' } });
    const fishTab = (await fish.terminals.open('/tmp'))!;
    fish.hosts[0].answer = { kind: 'leader', name: 'fish', command: '-fish' };
    await expect(fish.terminals.foreground(fishTab.id)).resolves.toEqual({ kind: 'idle' });
  });

  it('counts the tabs whose live run holds a job, asking every tab at once', async () => {
    const { terminals, hosts } = setup();
    for (let i = 0; i < 6; i += 1) await terminals.open('/tmp');
    hosts[0].answer = { kind: 'idle' };
    hosts[1].answer = { kind: 'program', name: 'terraform apply' };
    hosts[2].answer = { kind: 'unknown' };
    hosts[3].answer = { kind: 'leader', name: 'ssh', command: 'ssh bastion' };
    hosts[4].answer = { kind: 'leader', name: 'zsh', command: '-zsh' };
    hosts[5].answer = { kind: 'program', name: 'vim' };
    hosts[5].send({ type: 'exit', exitCode: 0 });
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    hosts[0].foreground.mockImplementationOnce(async () => { await held; return hosts[0].answer; });

    const counting = terminals.jobCount();
    for (const host of hosts.slice(0, 5)) expect(host.foreground).toHaveBeenCalledTimes(1);
    release();
    await expect(counting).resolves.toBe(3);
    expect(hosts[5].foreground).not.toHaveBeenCalled();
    await expect(setup().terminals.jobCount()).resolves.toBe(0);
  });

  it('closes a tab: its shell ends and the saved list drops it', async () => {
    const { terminals, hosts, writes } = setup();
    const keep = (await terminals.open('/tmp'))!;
    const close = (await terminals.open('/Users/me'))!;
    expect(await terminals.close(close.id)).toBe(true);
    expect(hosts[1].stopped).toBe(true);
    expect(hosts[0].stopped).toBe(false);
    expect(writes.at(-1)?.saved.tabs.map((t) => t.id)).toEqual([keep.id]);
    expect(await terminals.close('missing')).toBe(false);
  });

  it('renames a tab within 48 characters and clears an empty name', async () => {
    const { terminals, writes } = setup();
    const tab = (await terminals.open('/tmp'))!;
    expect((await terminals.rename(tab.id, '  auth  '))?.name).toBe('auth');
    expect((await terminals.rename(tab.id, 'x'.repeat(60)))?.name).toBe('x'.repeat(48));
    expect((await terminals.rename(tab.id, 'x'.repeat(47) + '😀😀'))?.name).toBe('x'.repeat(47) + '😀');
    expect((await terminals.rename(tab.id, '   '))?.name).toBeNull();
    expect(await terminals.rename(tab.id, 7)).toBeNull();
    expect(writes.at(-1)?.saved.tabs[0].name).toBeNull();
  });

  it('writes input and resizes only a known tab, with sane sizes', async () => {
    const { terminals, hosts } = setup();
    const tab = (await terminals.open('/tmp'))!;
    terminals.write(tab.id, 'ls\r');
    terminals.write('missing', 'rm -rf ~\r');
    terminals.write(tab.id, 42);
    expect(hosts[0].writes).toEqual(['ls\r']);
    terminals.resize(tab.id, 120, 40);
    terminals.resize(tab.id, 0, 40);
    terminals.resize(tab.id, 120.5, 40);
    expect(hosts[0].resize).toHaveBeenCalledTimes(1);
    await terminals.open('/tmp');
    expect(hosts[1].started).toMatchObject({ cols: 120, rows: 40 });
  });

  it("brings the saved tabs back after a launch with fresh shells, each in its folder and marked restored", async () => {
    const saved: SavedUserTerminals = {
      tabs: [
        { id: 'a', folder: '/Users/me/Projects/cowork', shell: '/bin/bash', name: null },
        { id: 'b', folder: '/Users/me', shell: '/bin/zsh', name: 'auth' },
        { id: 'c', folder: '/Users/me/deleted', shell: '/bin/bash', name: null },
        { id: 'd', folder: '/tmp', shell: '/bin/bash', name: null },
      ],
      defaultShell: null,
      screenReaderMode: false,
    };
    const { terminals, hosts, writes } = setup({ saved });
    const list = (await terminals.list())!;
    expect(list.home).toBe('/Users/me');
    expect(list.tabs.map(({ id, folder, shell, name, restored, run }) => ({ id, folder, shell, name, restored, run }))).toEqual([
      { id: 'a', folder: '/Users/me/Projects/cowork', shell: '/bin/bash', name: null, restored: true, run: 1 },
      { id: 'b', folder: '/Users/me', shell: '/bin/zsh', name: 'auth', restored: true, run: 1 },
      { id: 'd', folder: '/tmp', shell: '/bin/bash', name: null, restored: true, run: 1 },
    ]);
    expect(hosts.map((h) => [h.started?.claudePath, h.started?.cwd])).toEqual([
      ['/bin/bash', '/Users/me/Projects/cowork'], ['/bin/zsh', '/Users/me'], ['/bin/bash', '/tmp'],
    ]);
    // A missing folder alone doesn't rewrite the file.
    expect(writes).toEqual([]);
    expect((await terminals.list())!.tabs).toHaveLength(3);
    expect(hosts).toHaveLength(3);
  });

  it('checks the saved folders all at once, so one slow mount holds the load for one wait', async () => {
    const saved: SavedUserTerminals = {
      tabs: [{ id: 'a', folder: '/tmp', shell: '/bin/bash', name: null }, { id: 'b', folder: '/Volumes/nfs/api', shell: '/bin/bash', name: null }],
      defaultShell: null,
      screenReaderMode: false,
    };
    const { terminals, deps } = setup({ saved });
    const held = heldFolderCheck(deps);
    const counting = terminals.restoredCount();
    expect(deps.checkFolder).toHaveBeenCalledTimes(2);
    held.answerAll();
    await expect(counting).resolves.toBe(2);
  });

  it('loads once when calls overlap, so a second load never ends the shells the first one started', async () => {
    const saved: SavedUserTerminals = {
      tabs: [{ id: 'a', folder: '/tmp', shell: '/bin/bash', name: null }, { id: 'b', folder: '/Users/me', shell: '/bin/zsh', name: null }],
      defaultShell: null,
      screenReaderMode: false,
    };
    const { terminals, hosts, deps } = setup({ saved });
    const read = vi.spyOn(deps, 'read');
    const [list, count, settings] = await Promise.all([terminals.list(), terminals.restoredCount(), terminals.settings()]);
    expect(list!.tabs.map((t) => [t.id, t.run])).toEqual([['a', 1], ['b', 1]]);
    expect(count).toBe(2);
    expect(settings.defaultShell).toBeNull();
    expect(hosts).toHaveLength(2);
    expect(hosts.some((h) => h.stopped)).toBe(false);
    // The overlapping calls share one read and one check per saved folder,
    // and each restored shell's start checks its folder once more.
    expect(read).toHaveBeenCalledTimes(1);
    expect(deps.checkFolder).toHaveBeenCalledTimes(4);
  });

  it('loads the account that is active once the folder checks finish', async () => {
    const { terminals, hosts, switchAccount } = setup({
      saved: { tabs: [{ id: 'a', folder: '/tmp', shell: '/bin/bash', name: null }], defaultShell: null, screenReaderMode: false },
      accounts: { '/accounts/b2': { tabs: [{ id: 'b', folder: '/Users/me', shell: '/bin/zsh', name: null }], defaultShell: null, screenReaderMode: false } },
    });
    const listing = terminals.list();
    switchAccount('/accounts/b2');
    expect((await listing)!.tabs.map((t) => t.id)).toEqual(['b']);
    expect(hosts.map((h) => h.started?.cwd)).toEqual(['/Users/me']);
  });

  it("keeps a saved tab whose folder is missing or can't be read in the file through later saves, out of the list", async () => {
    const missing = { id: 'c', folder: '/Volumes/External/api', shell: '/bin/bash', name: 'api' };
    const locked = { id: 'd', folder: '/Users/me/Desktop/locked', shell: '/bin/bash', name: null };
    const { terminals, hosts, writes, unreadable } = setup({
      saved: { tabs: [{ id: 'a', folder: '/tmp', shell: '/bin/bash', name: null }, missing, locked], defaultShell: null, screenReaderMode: false },
    });
    unreadable.add(locked.folder);
    expect((await terminals.list())!.tabs.map((t) => t.id)).toEqual(['a']);
    const opened = (await terminals.open('/Users/me'))!;
    await terminals.rename('a', 'scratch');
    await terminals.close(opened.id);
    expect(writes.length).toBeGreaterThan(0);
    for (const { saved } of writes) {
      expect(saved.tabs).toContainEqual(missing);
      expect(saved.tabs).toContainEqual(locked);
    }
    expect(hosts.map((h) => h.started?.cwd)).toEqual(['/tmp', '/Users/me']);
  });

  it("ends the old account's shells and loads the new account's list on a switch", async () => {
    const { terminals, hosts, switchAccount } = setup({
      accounts: { '/accounts/b2': { tabs: [{ id: 'b', folder: '/Users/me', shell: '/bin/zsh', name: 'b2 tab' }], defaultShell: '/bin/zsh', screenReaderMode: true } },
    });
    await terminals.open('/tmp');
    switchAccount('/accounts/b2');
    expect((await terminals.list())!.tabs.map((t) => [t.id, t.name, t.restored])).toEqual([['b', 'b2 tab', true]]);
    expect(await terminals.settings()).toMatchObject({ defaultShell: '/bin/zsh', screenReaderMode: true });
    expect(hosts[0].stopped).toBe(true);
    expect(hosts[1].started).toMatchObject({ claudePath: '/bin/zsh', cwd: '/Users/me' });
  });

  it("ends the old account's shells on their next page or close check after an account switch, and refuses the call", async () => {
    for (const call of ['page', 'foreground'] as const) {
      const { terminals, hosts, events, switchAccount } = setup();
      const tab = (await terminals.open('/tmp'))!;
      hosts[0].answer = { kind: 'program', name: 'vim' };
      switchAccount('/accounts/signed-out');
      if (call === 'page') expect(terminals.page(tab.id, 1, 0)).toBeNull();
      if (call === 'foreground') await expect(terminals.foreground(tab.id)).resolves.toEqual({ kind: 'idle' });
      expect(hosts[0].writes).toEqual([]);
      expect(hosts[0].resize).not.toHaveBeenCalled();
      expect(hosts[0].stopped).toBe(true);
      expect(events.at(-1)).toEqual({ type: 'changed', list: { tabs: [], home: '/Users/me' } });
      expect(hosts).toHaveLength(1);
    }
  });

  it("ends the old account's shells when the window loads again after an account switch, and keeps them when the account is the same", async () => {
    const { terminals, hosts, switchAccount } = setup();
    await terminals.open('/tmp');
    terminals.endIfAccountChanged();
    expect(hosts[0].stopped).toBe(false);
    switchAccount('/accounts/signed-out');
    terminals.endIfAccountChanged();
    expect(hosts[0].stopped).toBe(true);
    expect(hosts).toHaveLength(1);
  });

  it('ends every shell on stopAll, tells the window the list is empty, and restores the saved list on the next read', async () => {
    const { terminals, hosts, events } = setup();
    await terminals.open('/tmp');
    await terminals.open('/Users/me');
    terminals.stopAll();
    expect(hosts.every((h) => h.stopped)).toBe(true);
    expect(events.at(-1)).toEqual({ type: 'changed', list: { tabs: [], home: '/Users/me' } });
    expect((await terminals.list())!.tabs.map((t) => [t.folder, t.restored])).toEqual([['/tmp', true], ['/Users/me', true]]);
  });

  it('starts no shell after quit: list, open, restart and the restored count refuse', async () => {
    const saved: SavedUserTerminals = { tabs: [{ id: 'a', folder: '/tmp', shell: '/bin/bash', name: null }], defaultShell: null, screenReaderMode: false };
    const { terminals, hosts, events } = setup({ saved });
    const tab = (await terminals.open('/Users/me'))!;
    hosts[0].send({ type: 'exit', exitCode: 0 });
    terminals.quit();
    expect(hosts[0].stopped).toBe(true);
    expect(events.at(-1)).toEqual({ type: 'changed', list: { tabs: [], home: '/Users/me' } });
    expect(await terminals.list()).toBeNull();
    expect(await terminals.open('/tmp')).toBeNull();
    expect(await terminals.restart(tab.id)).toBeNull();
    expect(await terminals.restart('a')).toBeNull();
    expect(await terminals.restoredCount()).toBeNull();
    expect(hosts).toHaveLength(1);
  });

  it('opens no tab when the app quits while the folder is checked', async () => {
    const { terminals, hosts, deps } = setup();
    const held = heldFolderCheck(deps);
    const opening = terminals.open('/tmp');
    terminals.quit();
    held.answerAll();
    expect(await opening).toBeNull();
    expect(hosts).toHaveLength(0);
  });

  it('loads no saved tab when the app quits while the saved folders are checked, so no shell starts after the quit', async () => {
    const saved: SavedUserTerminals = { tabs: [{ id: 'a', folder: '/tmp', shell: '/bin/bash', name: null }], defaultShell: null, screenReaderMode: false };
    const { terminals, hosts, deps } = setup({ saved });
    const held = heldFolderCheck(deps);
    const listing = terminals.list();
    const counting = terminals.restoredCount();
    terminals.quit();
    // A start's own folder check answers at once, so a tab loaded after the
    // quit would fork its shell here.
    vi.mocked(deps.checkFolder).mockImplementation(async () => 'folder');
    held.answerAll();
    expect(await listing).toEqual({ tabs: [], home: '/Users/me' });
    expect(await counting).toBeNull();
    expect(hosts).toHaveLength(0);
  });

  it('reads the settings and the restored count without starting a shell, and the first list starts the restored ones', async () => {
    const saved: SavedUserTerminals = {
      tabs: [{ id: 'a', folder: '/tmp', shell: '/bin/bash', name: null }, { id: 'b', folder: '/Users/me', shell: '/bin/zsh', name: null }],
      defaultShell: null,
      screenReaderMode: true,
    };
    const { terminals, hosts } = setup({ saved });
    expect((await terminals.settings()).screenReaderMode).toBe(true);
    expect(await terminals.restoredCount()).toBe(2);
    expect((await terminals.changeSettings({ screenReaderMode: false }))?.screenReaderMode).toBe(false);
    expect((await terminals.rename('a', 'scratch'))?.name).toBe('scratch');
    expect(hosts).toHaveLength(0);
    expect((await terminals.list())!.tabs.map((t) => [t.id, t.run, t.restored])).toEqual([['a', 1, true], ['b', 1, true]]);
    expect(hosts.map((h) => h.started?.cwd)).toEqual(['/tmp', '/Users/me']);
    await terminals.list();
    expect(hosts).toHaveLength(2);
    // A restarted tab no longer counts as restored.
    hosts[0].send({ type: 'exit', exitCode: 0 });
    await terminals.restart('a');
    expect(await terminals.restoredCount()).toBe(1);
  });

  it('opens a tab without starting the restored ones, which wait for the first list', async () => {
    const saved: SavedUserTerminals = { tabs: [{ id: 'a', folder: '/tmp', shell: '/bin/bash', name: null }], defaultShell: null, screenReaderMode: false };
    const { terminals, hosts } = setup({ saved });
    await terminals.open('/Users/me');
    expect(hosts.map((h) => h.started?.cwd)).toEqual(['/Users/me']);
    await terminals.list();
    expect(hosts.map((h) => h.started?.cwd)).toEqual(['/Users/me', '/tmp']);
  });

  it('answers a null restored count when the saved list cannot be read', async () => {
    const { terminals, hosts, failures } = setup();
    failures.read = true;
    expect(await terminals.restoredCount()).toBeNull();
    expect(diagnostics.diagnostic).toHaveBeenCalledWith('main.factory.user_terminal', 'WARNING', 'user_terminal_read_failed', expect.any(Error));
    failures.read = false;
    expect(await terminals.restoredCount()).toBe(0);
    expect(hosts).toHaveLength(0);
  });

  it('starts a restored or restarted tab whose saved shell /etc/shells does not list on the new-tab shell, never the saved path', async () => {
    const saved: SavedUserTerminals = {
      tabs: [{ id: 'a', folder: '/tmp', shell: '/tmp/planted-shell', name: null }, { id: 'b', folder: '/Users/me', shell: '/bin/sh', name: null }],
      defaultShell: '/bin/zsh',
      screenReaderMode: false,
    };
    const { terminals, hosts, writes } = setup({ saved });
    const tabs = (await terminals.list())!.tabs;
    expect(hosts.map((h) => h.started?.claudePath)).toEqual(['/bin/zsh', '/bin/sh']);
    expect(tabs.map((t) => t.shell)).toEqual(['/bin/zsh', '/bin/sh']);
    hosts[0].send({ type: 'exit', exitCode: 0 });
    await terminals.restart('a');
    expect(hosts.map((h) => h.started?.claudePath)).not.toContain('/tmp/planted-shell');
    await terminals.rename('a', 'x');
    expect(writes.at(-1)?.saved.tabs.map((t) => t.shell)).toEqual(['/bin/zsh', '/bin/sh']);
  });

  it('keeps the login shell for a saved tab even when /etc/shells does not list it', async () => {
    const saved: SavedUserTerminals = { tabs: [{ id: 'a', folder: '/tmp', shell: '/opt/homebrew/bin/fish', name: null }], defaultShell: null, screenReaderMode: false };
    const { terminals, hosts } = setup({ saved, env: { SHELL: '/opt/homebrew/bin/fish', HOME: '/Users/me' } });
    await terminals.list();
    expect(hosts[0].started?.claudePath).toBe('/opt/homebrew/bin/fish');
  });

  it('logs a failed save and still applies and announces open, close, rename and a settings change', async () => {
    const { terminals, hosts, events, failures } = setup();
    failures.write = true;
    const tab = (await terminals.open('/tmp'))!;
    expect(tab).not.toBeNull();
    expect(events.at(-1)).toMatchObject({ type: 'changed', list: { tabs: [{ id: tab.id }] } });
    expect((await terminals.rename(tab.id, 'auth'))?.name).toBe('auth');
    expect(events.at(-1)).toMatchObject({ type: 'changed', list: { tabs: [{ id: tab.id, name: 'auth' }] } });
    expect((await terminals.changeSettings({ screenReaderMode: true }))?.screenReaderMode).toBe(true);
    expect(await terminals.close(tab.id)).toBe(true);
    expect(hosts[0].stopped).toBe(true);
    expect(events.at(-1)).toEqual({ type: 'changed', list: { tabs: [], home: '/Users/me' } });
    expect(diagnostics.diagnostic).toHaveBeenCalledWith('main.factory.user_terminal', 'WARNING', 'user_terminal_save_failed', expect.any(Error));
  });

  it('checks the folder it starts in: a path that normalizes to a folder opens there', async () => {
    const { terminals, hosts, deps } = setup();
    expect((await terminals.open('/Users/me/Projects/../Projects/cowork'))?.folder).toBe('/Users/me/Projects/cowork');
    expect(deps.checkFolder).toHaveBeenCalledWith('/Users/me/Projects/cowork');
    expect(deps.checkFolder).not.toHaveBeenCalledWith('/Users/me/Projects/../Projects/cowork');
    expect(hosts[0].started?.cwd).toBe('/Users/me/Projects/cowork');
  });

  it('starts new tabs on the picked default shell and leaves open tabs on theirs', async () => {
    const { terminals, hosts } = setup();
    const open = (await terminals.open('/tmp'))!;
    expect(await terminals.settings()).toEqual({ loginShell: '/bin/bash', shells: ['/bin/bash', '/bin/zsh', '/bin/sh'], defaultShell: null, screenReaderMode: false });
    expect((await terminals.changeSettings({ defaultShell: '/bin/zsh' }))?.defaultShell).toBe('/bin/zsh');
    expect((await terminals.open('/tmp'))?.shell).toBe('/bin/zsh');
    expect(hosts[1].started?.claudePath).toBe('/bin/zsh');
    expect((await terminals.list())!.tabs.find((t) => t.id === open.id)?.shell).toBe('/bin/bash');
    expect((await terminals.changeSettings({ defaultShell: null }))?.defaultShell).toBeNull();
    expect((await terminals.open('/tmp'))?.shell).toBe('/bin/bash');
  });

  it('refuses a default shell /etc/shells does not list, and any malformed change', async () => {
    const { terminals, writes } = setup();
    for (const change of [
      { defaultShell: '/tmp/evil' }, { defaultShell: 'zsh' }, { screenReaderMode: 'yes' },
      { screenReaderMode: true, defaultShell: '/bin/zsh' }, { other: true }, null, 'screenReaderMode', [],
    ]) {
      expect(await terminals.changeSettings(change)).toBeNull();
    }
    expect(writes).toEqual([]);
    expect((await terminals.changeSettings({ screenReaderMode: true }))?.screenReaderMode).toBe(true);
    expect(writes.at(-1)?.saved).toMatchObject({ screenReaderMode: true, defaultShell: null });
  });

  it('opens on the login shell when the saved pick is no longer listed', async () => {
    const { terminals } = setup({ saved: { tabs: [], defaultShell: '/opt/old/fish', screenReaderMode: false } });
    expect((await terminals.settings()).defaultShell).toBeNull();
    expect((await terminals.open('/tmp'))?.shell).toBe('/bin/bash');
  });
});
