import { readFileSync } from 'fs';
import * as os from 'os';
import { resolve } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const execFileMock = vi.hoisted(() => vi.fn());
vi.mock('child_process', () => ({ execFile: execFileMock }));

import {
  factoryAgentEnv,
  parseLoginShellOutput,
  readLoginShellEnv,
  resetLoginShellEnvCache,
  LINUX_SESSION_NAMES,
  SHELL_LAUNCH_NAMES,
} from './login-shell-env';

const START = '__cowork_login_env_start__';
const END = '__cowork_login_env_end__';

type ExecError = Error & { code?: number | string; killed?: boolean; signal?: string };
type ExecCallback = (error: ExecError | null, stdout: string) => void;

interface FakeChild {
  readonly stdin: { readonly end: ReturnType<typeof vi.fn> };
}

/* The child execFile returns; the read only closes its stdin. */
function fakeChild(): FakeChild {
  return { stdin: { end: vi.fn() } };
}

function shellAnswers(answer: (callback: ExecCallback) => void): void {
  execFileMock.mockImplementation((_file: string, _args: string[], _options: object, callback: ExecCallback) => {
    answer(callback);
    return fakeChild();
  });
}

function shellPrints(stdout: string): void {
  shellAnswers((callback) => callback(null, stdout));
}

function shellFails(error: ExecError): void {
  shellAnswers((callback) => callback(error, ''));
}

function envOutput(entries: Record<string, string>): string {
  return Object.entries(entries).map(([name, value]) => `${name}=${value}`).join('\0') + '\0';
}

const platform = process.platform;

beforeEach(() => {
  resetLoginShellEnvCache();
  execFileMock.mockReset();
  Object.defineProperty(process, 'platform', { value: 'darwin' });
});

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform });
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('parseLoginShellOutput', () => {
  it('keeps only the variables between the markers', () => {
    const stdout = `Welcome banner ${START}fake\n${START}${envOutput({ PATH: '/usr/bin', MULTI: 'a\nb=c' })}${END}logout noise`;
    expect(parseLoginShellOutput(stdout)).toEqual({ PATH: '/usr/bin', MULTI: 'a\nb=c' });
  });

  it('answers null when a marker is missing', () => {
    expect(parseLoginShellOutput(`${START}PATH=/usr/bin\0`)).toBeNull();
    expect(parseLoginShellOutput('PATH=/usr/bin\0')).toBeNull();
  });

  it('answers null for nothing between the markers, which a failed env leaves', () => {
    expect(parseLoginShellOutput(`${START}${END}`)).toBeNull();
  });

  it('answers null for newline-separated output, which an env without -0 prints', () => {
    expect(parseLoginShellOutput(`${START}PATH=/usr/bin\nHOME=/Users/me\n${END}`)).toBeNull();
  });

  it('answers null for an environment without PATH', () => {
    expect(parseLoginShellOutput(`${START}${envOutput({ HOME: '/Users/me' })}${END}`)).toBeNull();
  });

  it("drops the shell's own PWD, OLDPWD, SHLVL and _", () => {
    const stdout = `${START}${envOutput({
      PATH: '/usr/bin',
      PWD: '/Users/me/cowork',
      OLDPWD: '/Users/me/cowork',
      SHLVL: '2',
      _: '/usr/bin/env',
      KEPT: 'yes',
    })}${END}`;
    expect(parseLoginShellOutput(stdout)).toEqual({ PATH: '/usr/bin', KEPT: 'yes' });
  });
});

describe('readLoginShellEnv', () => {
  it('runs the interactive login shell once with SIGKILL after 10 seconds, and caches the read', async () => {
    shellPrints(`${START}${envOutput({ PATH: '/opt/bin' })}${END}`);
    const first = await readLoginShellEnv();
    await readLoginShellEnv();
    expect(first).toMatchObject({ ok: true, env: { PATH: '/opt/bin' } });
    expect(execFileMock).toHaveBeenCalledTimes(1);
    const [, args, options] = execFileMock.mock.calls[0];
    expect(args[0]).toBe('-ilc');
    expect(options).toMatchObject({ timeout: 10_000, killSignal: 'SIGKILL' });
  });

  it('runs /usr/bin/env -0 by its path, and prints the end marker only after env succeeded', async () => {
    shellPrints(`${START}${envOutput({ PATH: '/opt/bin' })}${END}`);
    await readLoginShellEnv();
    const [, args] = execFileMock.mock.calls[0];
    expect(args[1]).toBe(`printf '%s' '${START}' && /usr/bin/env -0 && printf '%s' '${END}'`);
  });

  it("starts the shell in the home folder from main's launch variables alone", async () => {
    vi.stubEnv('HOME', '/Users/me');
    vi.stubEnv('PATH', '/usr/bin:/bin');
    vi.stubEnv('SSH_AUTH_SOCK', '/private/tmp/agent.sock');
    vi.stubEnv('UV_TOOL_DIR', '/Users/me/.cowork-factory/uv/tools');
    vi.stubEnv('UV_TOOL_BIN_DIR', '/Users/me/.cowork-factory/uv/bin');
    vi.stubEnv('PWD', '/Users/me/cowork');
    vi.stubEnv('MAIN_ONLY_PROBE', 'main');
    shellPrints(`${START}${envOutput({ PATH: '/opt/bin' })}${END}`);
    await readLoginShellEnv();
    const [, , options] = execFileMock.mock.calls[0];
    expect(options.cwd).toBe(os.homedir());
    expect(options.env).toMatchObject({ HOME: '/Users/me', PATH: '/usr/bin:/bin', SSH_AUTH_SOCK: '/private/tmp/agent.sock' });
    expect(Object.keys(options.env).every((name) => SHELL_LAUNCH_NAMES.includes(name))).toBe(true);
    expect(options.env).not.toHaveProperty('UV_TOOL_DIR');
    expect(options.env).not.toHaveProperty('MAIN_ONLY_PROBE');
    expect(options.env).not.toHaveProperty('PWD');
  });

  it("starts the shell from the variables scripts/factory-dev.sh passes to a factory run's app", () => {
    const script = readFileSync(resolve(__dirname, '../../../scripts/factory-dev.sh'), 'utf-8');
    const names = (list: string) => new RegExp(`^${list}=\\(([^)]*)\\)$`, 'm').exec(script)?.[1].trim().split(/\s+/);
    expect(names('PASSED_THROUGH')).toEqual(SHELL_LAUNCH_NAMES);
    expect(names('LINUX_SESSION')).toEqual(LINUX_SESSION_NAMES);
  });

  it.each([['linux', true], ['darwin', false]] as const)('passes the desktop session on to the shell on %s: %s', async (value, passed) => {
    Object.defineProperty(process, 'platform', { value });
    for (const name of LINUX_SESSION_NAMES) vi.stubEnv(name, `value of ${name}`);
    shellPrints(`${START}${envOutput({ PATH: '/opt/bin' })}${END}`);
    await readLoginShellEnv();
    const [, , options] = execFileMock.mock.calls[0];
    for (const name of LINUX_SESSION_NAMES) expect(options.env[name]).toBe(passed ? `value of ${name}` : undefined);
  });

  it("closes the shell's stdin, so an rc file that reads input ends the read", async () => {
    const child = fakeChild();
    execFileMock.mockImplementation((_file: string, _args: string[], _options: object, callback: ExecCallback) => {
      callback(null, `${START}${envOutput({ PATH: '/opt/bin' })}${END}`);
      return child;
    });
    await readLoginShellEnv();
    expect(child.stdin.end).toHaveBeenCalledTimes(1);
  });

  it('shares one read among concurrent callers', async () => {
    let answer: ExecCallback | null = null;
    execFileMock.mockImplementation((_file: string, _args: string[], _options: object, callback: ExecCallback) => {
      answer = callback;
      return fakeChild();
    });
    const reads = Promise.all([readLoginShellEnv(), readLoginShellEnv(), readLoginShellEnv()]);
    answer!(null, `${START}${envOutput({ PATH: '/opt/bin' })}${END}`);
    expect((await reads).every((read) => read.ok)).toBe(true);
    expect(execFileMock).toHaveBeenCalledTimes(1);
  });

  it('reads again when asked for a fresh read, and keeps the fresh read for later callers', async () => {
    shellPrints(`${START}${envOutput({ PATH: '/one' })}${END}`);
    await readLoginShellEnv();
    shellPrints(`${START}${envOutput({ PATH: '/two' })}${END}`);
    expect(await readLoginShellEnv({ fresh: true })).toMatchObject({ ok: true, env: { PATH: '/two' } });
    expect(await readLoginShellEnv()).toMatchObject({ ok: true, env: { PATH: '/two' } });
    expect(execFileMock).toHaveBeenCalledTimes(2);
  });

  it('keeps the last good read for later callers when a fresh read fails', async () => {
    shellPrints(`${START}${envOutput({ PATH: '/good' })}${END}`);
    await readLoginShellEnv();
    shellFails(Object.assign(new Error('exit 1'), { code: 1 }));
    expect(await readLoginShellEnv({ fresh: true })).toMatchObject({ ok: false, reason: 'shell_failed' });
    expect(await readLoginShellEnv()).toMatchObject({ ok: true, env: { PATH: '/good' } });
    expect(execFileMock).toHaveBeenCalledTimes(2);
  });

  it('gives callers that join during a fresh read the last good read, never the fresh read\'s failure', async () => {
    shellPrints(`${START}${envOutput({ PATH: '/good', MY: '1' })}${END}`);
    await readLoginShellEnv();
    let answerFresh: ExecCallback | null = null;
    shellAnswers((callback) => { answerFresh = callback; });
    const fresh = readLoginShellEnv({ fresh: true });
    const plain = factoryAgentEnv();
    answerFresh!(Object.assign(new Error('exit 1'), { code: 1 }), '');
    expect(await fresh).toMatchObject({ ok: false, reason: 'shell_failed' });
    expect(await plain).toEqual({ env: { PATH: '/good', MY: '1' }, fallback: null });
    expect(await factoryAgentEnv()).toEqual({ env: { PATH: '/good', MY: '1' }, fallback: null });
    expect(execFileMock).toHaveBeenCalledTimes(2);
  });

  it('keeps a read that succeeded while a later fresh read ran, when the fresh read fails', async () => {
    const answers: ExecCallback[] = [];
    shellAnswers((callback) => { answers.push(callback); });
    const first = readLoginShellEnv();
    const fresh = readLoginShellEnv({ fresh: true });
    const joiner = readLoginShellEnv();
    answers[0](null, `${START}${envOutput({ PATH: '/good' })}${END}`);
    expect(await first).toMatchObject({ ok: true, env: { PATH: '/good' } });
    answers[1](Object.assign(new Error('exit 1'), { code: 1 }), '');
    expect(await fresh).toMatchObject({ ok: false, reason: 'shell_failed' });
    expect(await joiner).toBe(await fresh);
    const later = readLoginShellEnv();
    expect(execFileMock).toHaveBeenCalledTimes(2);
    expect(await later).toMatchObject({ ok: true, env: { PATH: '/good' } });
  });

  it('keeps the earlier of two fresh reads when it succeeds and the later one fails', async () => {
    const answers: ExecCallback[] = [];
    shellAnswers((callback) => { answers.push(callback); });
    const stale = readLoginShellEnv();
    answers[0](null, `${START}${envOutput({ PATH: '/old' })}${END}`);
    await stale;
    const earlier = readLoginShellEnv({ fresh: true });
    const later = readLoginShellEnv({ fresh: true });
    answers[1](null, `${START}${envOutput({ PATH: '/new-with-cli' })}${END}`);
    expect(await earlier).toMatchObject({ ok: true, env: { PATH: '/new-with-cli' } });
    answers[2](Object.assign(new Error('exit 1'), { code: 1 }), '');
    expect(await later).toMatchObject({ ok: false, reason: 'shell_failed' });
    expect(await readLoginShellEnv()).toMatchObject({ ok: true, env: { PATH: '/new-with-cli' } });
    expect(execFileMock).toHaveBeenCalledTimes(3);
  });

  it('keeps the later-started of two successful reads, whichever ends first', async () => {
    const answers: ExecCallback[] = [];
    shellAnswers((callback) => { answers.push(callback); });
    const earlier = readLoginShellEnv({ fresh: true });
    const later = readLoginShellEnv({ fresh: true });
    answers[1](null, `${START}${envOutput({ PATH: '/later' })}${END}`);
    await later;
    answers[0](null, `${START}${envOutput({ PATH: '/earlier' })}${END}`);
    await earlier;
    expect(await readLoginShellEnv()).toMatchObject({ ok: true, env: { PATH: '/later' } });
    expect(execFileMock).toHaveBeenCalledTimes(2);
  });

  it('lets a plain read that failed after a fresh read started leave later callers joining the fresh read', async () => {
    const answers: ExecCallback[] = [];
    shellAnswers((callback) => { answers.push(callback); });
    const first = readLoginShellEnv();
    const fresh = readLoginShellEnv({ fresh: true });
    answers[0](Object.assign(new Error('exit 1'), { code: 1 }), '');
    expect(await first).toMatchObject({ ok: false, reason: 'shell_failed' });
    const plain = readLoginShellEnv();
    expect(execFileMock).toHaveBeenCalledTimes(2);
    answers[1](null, `${START}${envOutput({ PATH: '/fresh' })}${END}`);
    expect(await plain).toBe(await fresh);
    expect(execFileMock).toHaveBeenCalledTimes(2);
  });

  it('lets a read started before a reset change nothing when it ends', async () => {
    const answers: ExecCallback[] = [];
    shellAnswers((callback) => { answers.push(callback); });
    const before = readLoginShellEnv();
    resetLoginShellEnvCache();
    answers[0](null, `${START}${envOutput({ PATH: '/before-reset' })}${END}`);
    await before;
    const after = readLoginShellEnv();
    answers[1](null, `${START}${envOutput({ PATH: '/after-reset' })}${END}`);
    expect(await after).toMatchObject({ ok: true, env: { PATH: '/after-reset' } });
    expect(execFileMock).toHaveBeenCalledTimes(2);
  });

  it('does not cache a read that threw, so the next caller reads again', async () => {
    execFileMock.mockImplementationOnce(() => { throw new Error('spawn EAGAIN'); });
    shellPrints(`${START}${envOutput({ PATH: '/ok' })}${END}`);
    await expect(readLoginShellEnv()).rejects.toThrow('spawn EAGAIN');
    expect(await factoryAgentEnv()).toEqual({ env: { PATH: '/ok' }, fallback: null });
    expect(execFileMock).toHaveBeenCalledTimes(2);
  });

  it('lets a read that threw after a fresh read started change nothing', async () => {
    let answerFresh: ExecCallback | null = null;
    execFileMock.mockImplementationOnce(() => { throw new Error('spawn EAGAIN'); });
    execFileMock.mockImplementationOnce((_file: string, _args: string[], _options: object, callback: ExecCallback) => {
      answerFresh = callback;
      return fakeChild();
    });
    const first = readLoginShellEnv();
    const fresh = readLoginShellEnv({ fresh: true });
    await expect(first).rejects.toThrow('spawn EAGAIN');
    const plain = readLoginShellEnv();
    answerFresh!(null, `${START}${envOutput({ PATH: '/fresh' })}${END}`);
    expect(await plain).toBe(await fresh);
    expect(execFileMock).toHaveBeenCalledTimes(2);
  });

  it('shares a fresh read with other callers while no read has succeeded', async () => {
    let answer: ExecCallback | null = null;
    shellAnswers((callback) => { answer = callback; });
    const fresh = readLoginShellEnv({ fresh: true });
    const plain = readLoginShellEnv();
    answer!(null, `${START}${envOutput({ PATH: '/opt/bin' })}${END}`);
    expect(await plain).toBe(await fresh);
    expect(execFileMock).toHaveBeenCalledTimes(1);
  });

  it('reports a killed shell as timed out, not as an empty environment', async () => {
    shellFails(Object.assign(new Error('killed'), { killed: true, signal: 'SIGKILL' }));
    expect(await readLoginShellEnv()).toMatchObject({ ok: false, reason: 'timed_out' });
  });

  it('reports a shell that never answers as timed out after the hard ceiling', async () => {
    vi.useFakeTimers();
    execFileMock.mockImplementation(() => fakeChild());
    const read = readLoginShellEnv();
    await vi.advanceTimersByTimeAsync(10_999);
    let settled = false;
    void read.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await read).toMatchObject({ ok: false, reason: 'timed_out' });
  });

  it('clears the hard-ceiling timer once the shell answers', async () => {
    vi.useFakeTimers();
    shellPrints(`${START}${envOutput({ PATH: '/opt/bin' })}${END}`);
    await readLoginShellEnv();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reads again after a failed read instead of keeping the failure', async () => {
    shellFails(Object.assign(new Error('killed'), { killed: true, signal: 'SIGKILL' }));
    expect(await readLoginShellEnv()).toMatchObject({ ok: false, reason: 'timed_out' });
    shellPrints(`${START}${envOutput({ PATH: '/later' })}${END}`);
    expect(await readLoginShellEnv()).toMatchObject({ ok: true, env: { PATH: '/later' } });
    expect(execFileMock).toHaveBeenCalledTimes(2);
  });

  it('reports a failing rc file with its exit code', async () => {
    shellFails(Object.assign(new Error('exit 2'), { code: 2 }));
    expect(await readLoginShellEnv()).toMatchObject({ ok: false, reason: 'shell_failed', detail: '2' });
  });

  it('reports output without the markers as no output', async () => {
    shellPrints('PATH=/usr/bin\0');
    expect(await readLoginShellEnv()).toMatchObject({ ok: false, reason: 'no_output' });
  });

  it('reports an empty environment between the markers as no output, and does not cache it', async () => {
    shellPrints(`${START}${END}`);
    expect(await readLoginShellEnv()).toMatchObject({ ok: false, reason: 'no_output' });
    shellPrints(`${START}${envOutput({ PATH: '/later' })}${END}`);
    expect(await readLoginShellEnv()).toMatchObject({ ok: true, env: { PATH: '/later' } });
  });

  it("keeps only a recognized startup filename and line number from stderr", async () => {
    execFileMock.mockImplementation((_file: string, _args: string[], _options: object, callback: (error: Error, stdout: string, stderr: string) => void) => {
      callback(Object.assign(new Error('exit 1'), { code: 1 }), '', 'x'.repeat(20_000) + '\n/Users/me/.zshrc:12: command not found: nvm_use\n');
    });
    const read = await readLoginShellEnv();
    expect(read).toMatchObject({ ok: false, reason: 'shell_failed', detail: '1' });
    const stderr = read.ok ? null : read.stderr;
    expect(stderr).toBe('~/.zshrc:12');
  });

  it('carries no stderr when the shell printed none', async () => {
    execFileMock.mockImplementation((_file: string, _args: string[], _options: object, callback: (error: Error, stdout: string, stderr: string) => void) => {
      callback(Object.assign(new Error('exit 1'), { code: 1 }), '', '');
    });
    expect(await readLoginShellEnv()).toMatchObject({ ok: false, stderr: null });
  });
});

describe('factoryAgentEnv', () => {
  it("drops Cowork's own variables and keeps the user's", async () => {
    shellPrints(`${START}${envOutput({
      PATH: '/usr/local/bin:/usr/bin',
      MY_TOOL_HOME: '/Users/me/tool',
      COWORK_SERVER_PORT: '26866',
      COWORK_DEV_HOME: '/Users/me/.cowork-factory',
      MINDSHUB_API_KEY: 'secret',
      MINDS_API_HOST: 'https://example.invalid',
    })}${END}`);
    const result = await factoryAgentEnv();
    expect(result.fallback).toBeNull();
    expect(result.env).toEqual({ PATH: '/usr/local/bin:/usr/bin', MY_TOOL_HOME: '/Users/me/tool' });
  });

  it("falls back to main's own launch variables, filtered, and says so", async () => {
    shellFails(Object.assign(new Error('exit 1'), { code: 1 }));
    vi.stubEnv('PATH', '/usr/bin:/bin');
    vi.stubEnv('HOME', '/Users/me');
    vi.stubEnv('UV_TOOL_DIR', '/Users/me/.cowork-factory/uv/tools');
    vi.stubEnv('UV_TOOL_BIN_DIR', '/Users/me/.cowork-factory/uv/bin');
    vi.stubEnv('PWD', '/Users/me/cowork');
    vi.stubEnv('OLDPWD', '/Users/me');
    vi.stubEnv('SHLVL', '2');
    vi.stubEnv('_', '/usr/bin/env');
    vi.stubEnv('COWORK_SERVER_PORT', '26866');
    vi.stubEnv('MAIN_ONLY_PROBE', 'main');
    const result = await factoryAgentEnv();
    expect(result.fallback).toMatchObject({ reason: 'shell_failed', detail: '1' });
    expect(result.env).toMatchObject({ PATH: '/usr/bin:/bin', HOME: '/Users/me' });
    for (const name of ['UV_TOOL_DIR', 'UV_TOOL_BIN_DIR', 'PWD', 'OLDPWD', 'SHLVL', '_', 'COWORK_SERVER_PORT', 'MAIN_ONLY_PROBE']) {
      expect(result.env).not.toHaveProperty(name);
    }
  });
});
