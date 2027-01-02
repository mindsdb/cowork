import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type { ExecFileException } from 'child_process';
import type { PersonalHarness } from '../../shared/factory-cli';

const io = vi.hoisted(() => ({
  execFile: vi.fn(), end: vi.fn(), login: vi.fn(), show: vi.fn(), find: vi.fn(), shell: vi.fn(),
  fileRead: vi.fn(), diag: vi.fn(),
}));
vi.mock('child_process', () => ({ execFile: io.execFile }));
vi.mock('./claude-cli', () => ({ findOnTabPath: io.find }));
vi.mock('./login-shell-env', () => ({ readLoginShellEnv: io.shell }));
vi.mock('./launch-env', () => ({ buildTabEnv: (read: { env: NodeJS.ProcessEnv }) => ({ env: read.env }) }));
vi.mock('./harness-login-terminal', () => ({ runHarnessLoginInTerminal: io.login, showHarnessLoginTerminal: io.show }));
vi.mock('../../shared/diagnostics', () => ({ diagnostic: io.diag }));
// A read, open, or existence check is an access, even if the reader swallows
// its failure. Cover sync and async imports (including fs.promises).
vi.mock('fs/promises', () => {
  const guards = { readFile: io.fileRead, open: io.fileRead, access: io.fileRead, stat: io.fileRead, lstat: io.fileRead };
  return { ...guards, default: guards };
});
vi.mock('fs', () => {
  const guards = {
    readFileSync: io.fileRead, openSync: io.fileRead, accessSync: io.fileRead, existsSync: io.fileRead, statSync: io.fileRead, lstatSync: io.fileRead,
    readFile: io.fileRead, open: io.fileRead, createReadStream: io.fileRead,
    promises: { readFile: io.fileRead, open: io.fileRead, access: io.fileRead, stat: io.fileRead },
  };
  return { ...guards, default: guards };
});

import { openPersonalHarnessSignIn, readPersonalHarnessSignIn } from './personal-harness-sign-in';

const env = { HOME: '/own', CLAUDE_CONFIG_DIR: '/own/claude-config', CODEX_HOME: '/own/codex-config', PATH: '/own/bin' };
const fragment = 'testpref***sufix';
type Callback = (error: ExecFileException | null, stdout: string, stderr: string) => void;

function answer(code: number | 'timeout', stdout: string, stderr: string): void {
  io.execFile.mockImplementation((_file: string, _args: string[], _options: unknown, cb: Callback) => {
    const error = code === 0 ? null : Object.assign(new Error(stderr || stdout), {
      code: code === 'timeout' ? null : code, killed: code === 'timeout', signal: code === 'timeout' ? 'SIGKILL' as const : undefined,
    });
    cb(error, stdout, stderr);
    return { stdin: { end: io.end } };
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  io.shell.mockResolvedValue({ ok: true, shell: '/bin/sh', env });
  io.show.mockResolvedValue(undefined);
  io.find.mockImplementation((name: string) => '/own/bin/' + name);
  io.fileRead.mockImplementation(() => { throw new Error('desktop main accessed a credential file'); });
});

afterEach(() => {
  expect(io.fileRead).not.toHaveBeenCalled();
  expect(io.diag).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

describe('personal harness sign-in', () => {
  it.each([
    ['claudeOwn', 0, '{"loggedIn":true,"authMethod":"claude.ai"}', '', 'signed_in'],
    ['claudeOwn', 1, '{"loggedIn":false,"authMethod":"none"}', '', 'signed_out'],
    ['claudeOwn', 1, '{}', fragment, 'unknown'],
    ['claudeOwn', 1, 'broken', '', 'unknown'],
    ['claudeOwn', 0, '{"loggedIn":false,"authMethod":"claude.ai"}', '', 'unknown'],
    ['codexOwn', 0, fragment, 'Logged in using ChatGPT', 'signed_in'],
    ['codexOwn', 0, '', 'API key configured - ' + fragment + '\nAuthentication is checked when you send a request.', 'signed_in'],
    ['codexOwn', 1, '', 'Not logged in\n', 'signed_out'],
    ['codexOwn', 1, fragment, 'Error checking login status: ' + fragment, 'unknown'],
    ['codexOwn', 0, '', 'unrecognized', 'unknown'],
    ['codexOwn', 0, '', 'Logged in using something unrecognized', 'unknown'],
    ['codexOwn', 0, '', 'Logged in using ChatGPT, but status unavailable', 'unknown'],
    ['codexOwn', 0, '', 'Logged in using ChatGPT\nNot logged in', 'unknown'],
    ['codexOwn', 1, '', 'Error checking login status\nNot logged in', 'unknown'],
    ['codexOwn', 0, '', 'API key configured - unreadable', 'unknown'],
    ['codexOwn', 0, '', 'API key configured - ***\nAuthentication is checked when you send a request.', 'signed_in'],
    ['codexOwn', 0, '', 'Logged in using an API key - ' + fragment, 'signed_in'],
    ['codexOwn', 0, '', 'Logged in using workload identity\nAPI service account ID: local-id\nAPI project ID: local-project', 'signed_in'],
    ['codexOwn', 0, '', 'WARNING: proceeding, even though we could not create PATH aliases: permission denied\nLogged in using ChatGPT', 'signed_in'],
    ['codexOwn', 'timeout', '', 'Not logged in', 'unknown'],
  ] as const)('returns an enum for %s, exit %s, and keeps every CLI stream in main', async (harness, code, stdout, stderr, expected) => {
    const logs = [vi.spyOn(console, 'log'), vi.spyOn(console, 'info'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error'), vi.spyOn(console, 'debug')];
    answer(code, stdout, stderr);
    const cli = harness === 'claudeOwn' ? 'claude' : 'codex';
    await expect(readPersonalHarnessSignIn(harness)).resolves.toBe(expected);
    expect(io.execFile).toHaveBeenCalledExactlyOnceWith('/own/bin/' + cli, cli === 'claude' ? ['auth', 'status'] : ['login', 'status'],
      expect.objectContaining({ env, timeout: 3000, maxBuffer: 65536, killSignal: 'SIGKILL' }), expect.any(Function));
    expect(io.end).toHaveBeenCalledOnce();
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });

  it('refreshes a missing executable and gives unknown without trying to log in', async () => {
    io.find.mockReturnValue(null);
    await expect(readPersonalHarnessSignIn('codexOwn')).resolves.toBe('unknown');
    expect(io.shell.mock.calls).toEqual([[{ fresh: false }], [{ fresh: true }]]);
    expect(io.execFile).not.toHaveBeenCalled();
    expect(io.login).not.toHaveBeenCalled();
  });

  it('never probes or opens a login in a fallback profile when the login shell is unreadable', async () => {
    io.shell.mockResolvedValue({ ok: false, reason: 'timed_out' });
    await expect(readPersonalHarnessSignIn('codexOwn')).resolves.toBe('unknown');
    await expect(openPersonalHarnessSignIn('codexOwn')).resolves.toBe(false);
    expect(io.find).not.toHaveBeenCalled();
    expect(io.execFile).not.toHaveBeenCalled();
    expect(io.login).not.toHaveBeenCalled();
  });

  it('shares a single fresh shell read when both CLI lookups miss the cached PATH', async () => {
    io.find.mockReturnValue(null);
    const states = await Promise.all([readPersonalHarnessSignIn('codexOwn'), readPersonalHarnessSignIn('claudeOwn')]);
    expect(states).toEqual(['unknown', 'unknown']);
    expect(io.shell.mock.calls.filter(([options]) => options.fresh)).toHaveLength(1);
  });

  it('only starts login for a fresh signed-out result and joins a pending login, bringing its window forward', async () => {
    answer(1, '', 'Not logged in');
    let finish!: (success: boolean) => void;
    io.login.mockImplementation(() => new Promise<boolean>(resolve => { finish = resolve; }));
    const first = openPersonalHarnessSignIn('codexOwn');
    expect(io.show).not.toHaveBeenCalled();
    io.show.mockRejectedValueOnce(new Error('no Terminal'));
    const second = openPersonalHarnessSignIn('codexOwn');
    expect(second).toBe(first);
    expect(io.show).toHaveBeenCalledExactlyOnceWith('codexOwn');
    await vi.waitFor(() => expect(io.login).toHaveBeenCalledExactlyOnceWith('codexOwn', '/own/bin/codex', ['login'], env));
    expect(io.shell).toHaveBeenCalledExactlyOnceWith({ fresh: true });
    finish(false);
    await expect(first).resolves.toBe(false);
    io.login.mockResolvedValue(true);
    await expect(openPersonalHarnessSignIn('codexOwn')).resolves.toBe(true);
    expect(io.login).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['codexOwn', 0, '', 'Logged in using ChatGPT', true],
    ['codexOwn', 1, '', 'Error checking login status', false],
    ['claudeOwn', 1, 'bad JSON', '', false],
  ] as const)('skips a stale or inconclusive sign-in action for %s', async (harness: PersonalHarness, code, stdout, stderr, result) => {
    answer(code, stdout, stderr);
    await expect(openPersonalHarnessSignIn(harness)).resolves.toBe(result);
    expect(io.login).not.toHaveBeenCalled();
  });

  it('starts Claude’s own interactive auth command and reports a launch failure', async () => {
    answer(1, '{"loggedIn":false,"authMethod":"none"}', '');
    io.login.mockRejectedValue(new Error(fragment));
    await expect(openPersonalHarnessSignIn('claudeOwn')).resolves.toBe(false);
    expect(io.login).toHaveBeenCalledExactlyOnceWith('claudeOwn', '/own/bin/claude', ['auth', 'login'], env);
  });
});
