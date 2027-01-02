import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { dirname, join } from 'node:path';
import { finished } from 'node:stream/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LINUX_HOOK_SWITCHES } from '../../shared/factory-launch-checks';
import { UNCHECKED_DENY } from './codex-shell-check';
import { installCodexShellHelper, installHookShim, installOtelHeadersHelper, installSendGateHelper, packagedRelayClient } from './hook-shim';
import { SEND_UNCHECKED, sendDeny } from './send-gate';

/* How a run of a hook command ended: its exit status, its output, and the
   error code of the write of its stdin, such as EPIPE when the command
   stopped reading it, as Codex's write would fail. */
interface HookRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly error: string | null;
}

/* Runs `command` as Codex runs a hook, with `input` on its stdin. It runs on
   the test's own event loop, not spawnSync's: with Node 26.15.0's libuv
   1.53.0 on macOS 27.2, spawnSync's loop now and then never ends a 1 MiB
   input after the command read every byte of it, so a command that reads
   to the end waits for good (13 of 6,400 runs under load, against none of
   6,400 through spawn). Vitest's timeout fails a test whose command hangs
   anyway, and the kill after 10 s ends the command. */
async function runHook(command: string, args: readonly string[], input: string, env: NodeJS.ProcessEnv): Promise<HookRun> {
  const child = spawn(command, args, { env, timeout: 10_000, killSignal: 'SIGKILL' });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (part: string) => { stdout += part; });
  child.stderr.setEncoding('utf8').on('data', (part: string) => { stderr += part; });
  const written = finished(child.stdin).then(() => null, (error: NodeJS.ErrnoException) => error.code ?? error.message);
  child.stdin.end(input);
  const status = await new Promise<number | null>((resolve) => child.on('close', resolve));
  return { status, stdout, stderr, error: await written };
}

/* The tokens Codex's environment may hold when it runs a hook, each with a
   value that starts with `fixture-`. */
const COWORK_TOKENS = {
  COWORK_SESSION_TOKEN: 'fixture-session-only',
  COWORK_TELEMETRY_TOKEN: 'fixture-telemetry-only',
} as const;

/* Swaps the /bin/cat of each read of Codex's input in the helper script at
   `script` for a stand-in that adds its environment and a `drained` line to
   `record`, then runs /bin/cat. The script names /bin/cat by its absolute
   path, so no stand-in on PATH could take its place. Every read must run
   under `env -i`. */
function recordDrains(script: string, record: string): void {
  const standIn = join(dirname(record), 'drain');
  writeFileSync(standIn, `#!/bin/sh\n/usr/bin/env >>'${record}'\necho drained >>'${record}'\nexec /bin/cat\n`, { mode: 0o700 });
  const text = readFileSync(script, 'utf8');
  const reads = text.split('/bin/cat').length - 1;
  expect(reads).toBeGreaterThan(0);
  expect(text.split('/usr/bin/env -i /bin/cat >/dev/null').length - 1).toBe(reads);
  writeFileSync(script, text.replaceAll('/bin/cat', standIn));
}

/* Checks that `record` (recordDrains) holds one read of Codex's input, and
   no Cowork token's name or value in that read's environment. */
function expectOneCleanDrain(record: string): void {
  const recorded = readFileSync(record, 'utf8');
  expect(recorded.match(/^drained$/gm)).toHaveLength(1);
  expect(recorded).not.toContain('COWORK_');
  expect(recorded).not.toContain('fixture-');
}

describe.skipIf(process.platform === 'win32')('the account-local hook shim', () => {
  let home: string;

  beforeEach(() => { home = mkdtempSync('/tmp/cw-shim-'); });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });

  it('refreshes the helper target at the stable executable path on each start and preserves literal arguments', () => {
    const old = join(home, 'old helper.js');
    const next = join(home, "new checkout's helper.js");
    for (const [target, build] of [[old, 1], [next, 2]] as const) {
      writeFileSync(target, 'process.stdout.write(JSON.stringify(['
        + build + ', process.argv.slice(2), process.env.ELECTRON_RUN_AS_NODE, process.env.NODE_DEBUG]));');
    }
    const shim = join(home, 'bin', 'cowork-hook');
    const args = ['claude', join(home, "a session's folder")];
    const run = () => JSON.parse(execFileSync(shim, args, {
      encoding: 'utf8', env: { NODE_DEBUG: 'http', PATH: '/missing' },
    }));

    installHookShim(home, process.execPath, old);
    expect(run()).toEqual([1, args, '1', null]);
    installHookShim(home, process.execPath, next);
    expect(run()).toEqual([2, args, '1', null]);
    expect(statSync(shim).mode & 0o777).toBe(0o700);
    expect(readFileSync(shim, 'utf8')).not.toContain(old);
  });
});

describe.skipIf(process.platform === 'win32')('the shim’s Codex branch', () => {
  let home: string;
  let helper: string;
  /* More than a pipe holds, so a shim that exits before reading it all
     leaves the writer's write to fail with EPIPE, as Codex's would. */
  const large = JSON.stringify({ hook_event_name: 'PostToolUse', tool_response: 'x'.repeat(1024 * 1024) });

  beforeEach(() => {
    home = mkdtempSync('/tmp/cw-codex-shim-');
    helper = join(home, 'helper.js');
    /* Prints its arguments, the credential on its fd 3, and how much of its stdin it read. */
    writeFileSync(helper, [
      'const { readFileSync } = require("node:fs");',
      'let token = null;',
      'try { token = readFileSync(3, "utf8"); } catch {}',
      'let size = 0;',
      'process.stdin.on("data", (part) => { size += part.length; }).on("end", () => {',
      '  process.stdout.write(JSON.stringify([process.argv.slice(2), token, size]));',
      '});',
    ].join('\n'));
  });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });

  /* Where each system's package holds the app and the relay client its hooks
     look for, and the switches the app starts with. */
  const PACKAGED = [
    ['darwin', ["Factory's Preview.app", 'Contents', 'MacOS', 'Preview'], ["Factory's Preview.app", 'Contents', 'Resources'], []],
    ['linux', ["Factory's (Preview)", 'preview'], ["Factory's (Preview)", 'resources'], LINUX_HOOK_SWITCHES],
  ] as const;
  const platform = process.platform;
  afterEach(() => { Object.defineProperty(process, 'platform', { value: platform }); });
  function installPackaged(value: string, path: readonly string[], resources: readonly string[], script: string) {
    Object.defineProperty(process, 'platform', { value });
    const exe = join(home, ...path);
    const client = join(home, ...resources, 'factory', 'hook-relay-client');
    expect(packagedRelayClient(exe)).toBe(client);
    for (const file of [exe, client]) mkdirSync(dirname(file), { recursive: true });
    writeFileSync(client, '', { mode: 0o700 });
    writeFileSync(exe, script, { mode: 0o700 });
    return { exe, client };
  }

  it.each(PACKAGED)('runs the packaged command on %s for Claude, Codex and the shell check with no Node mode or inherited environment', async (value, path, resources, switches) => {
    const { exe, client } = installPackaged(value, path, resources, [
      '#!/bin/sh', 'test -z "$ELECTRON_RUN_AS_NODE$NODE_OPTIONS" || exit 10',
      '/bin/cat >/dev/null', 'printf "%s\\n" "$@"',
    ].join('\n'));
    const entry = '--cowork-factory-hook';
    installHookShim(home, exe, entry);
    installCodexShellHelper(home, exe, entry);
    const env = { COWORK_HOOK_TOKEN: 'fixture', NODE_OPTIONS: 'fixture' };
    const call = (name: string, args: string[]) => runHook(join(home, 'bin', name), args, '{}', env);
    expect((await call('cowork-hook', ['claude', home])).stdout.trim().split('\n')).toEqual([entry, ...switches, 'claude', home]);
    expect((await call('cowork-hook', ['codex'])).stdout.trim().split('\n')).toEqual([entry, ...switches, 'codex', join(home, 'factory')]);
    expect((await call('cowork-codex-shell', [])).stdout.split('\n')).toEqual([entry, ...switches, 'codex-shell']);
    rmSync(client); // A staging preview can replace the app at the same path.
    expect((await call('cowork-hook', ['claude', home])).stdout).toBe('');
    expect(JSON.parse((await call('cowork-codex-shell', [])).stdout)).toEqual(UNCHECKED_DENY);
  });

  it.each(PACKAGED)("runs the packaged send gate on %s with the app's switches and its three folders, and denies once the app is gone", async (value, path, resources, switches) => {
    const folders = [join(home, "a session's folder"), join(home, 'tab config'), join(home, '.claude')];
    /* Prints the allow line only for the arguments the gate should pass. */
    const expected = ['--cowork-factory-hook', ...switches, 'send-gate', ...folders];
    const { exe } = installPackaged(value, path, resources, [
      '#!/bin/sh', 'test -z "$ELECTRON_RUN_AS_NODE$NODE_OPTIONS" || exit 10', '/bin/cat >/dev/null',
      `test "$(printf '%s|' "$@")" = "${expected.join('|')}|" && printf 'cowork-send-gate allow'`,
    ].join('\n'));
    installSendGateHelper(home, exe, '--cowork-factory-hook');
    const call = () => runHook(join(home, 'bin', 'cowork-send-gate'), folders, large, { NODE_OPTIONS: 'fixture' });
    expect(await call()).toEqual({ status: 0, stdout: '', stderr: '', error: null });
    rmSync(exe);
    expect(await call()).toEqual({ status: 0, stdout: JSON.stringify(sendDeny(SEND_UNCHECKED)), stderr: '', error: null });
  });

  /* Runs the shim as Codex runs a hook, with `input` on its stdin, and
     `token`, when given, as COWORK_HOOK_TOKEN beside `env`. */
  const run = (token: string | undefined, input: string, env: NodeJS.ProcessEnv = {}) => runHook(join(home, 'bin', 'cowork-hook'), ['codex'], input,
    { PATH: '/usr/bin:/bin', ...env, ...(token === undefined ? {} : { COWORK_HOOK_TOKEN: token }) });

  it.each(['a', 'aB3_-'.repeat(25), 'x'.repeat(128)])('hands the helper a credential of the token’s form on fd 3, and Codex’s input on stdin (%j)', async (token) => {
    installHookShim(home, process.execPath, helper);
    const result = await run(token, large);
    expect(result).toMatchObject({ status: 0, stderr: '', error: null });
    expect(JSON.parse(result.stdout)).toEqual([['codex', join(home, 'factory')], token, Buffer.byteLength(large)]);
  });

  it.each([undefined, '', 'a b', 'a"b', '$(id)', 'a\nb', 'x'.repeat(129)])(
    'starts no helper for the token %j, reads Codex’s input to its end, and exits 0 with no output',
    async (token) => {
      installHookShim(home, process.execPath, helper);
      expect(await run(token, large)).toEqual({ status: 0, stdout: '', stderr: '', error: null });
    },
  );

  it.each([
    ['its Electron', () => installHookShim(home, join(home, 'gone'), helper)],
    ['its helper', () => installHookShim(home, process.execPath, join(home, 'gone.js'))],
  ])('reads Codex’s input to its end and exits 0 with no output when %s is gone', async (_case, install) => {
    install();
    expect(await run('fixture-codex-only', large)).toEqual({ status: 0, stdout: '', stderr: '', error: null });
  });

  /* A helper may return before its input's end, as one whose stdin timer
     ran out first does. The shim reads what it left, so Codex's write never
     meets a closed pipe. */
  it('reads Codex’s input to its end when the helper exits without reading it', async () => {
    const early = join(home, 'early.js');
    writeFileSync(early, '');
    installHookShim(home, process.execPath, early);
    expect(await run('fixture-codex-only', large)).toEqual({ status: 0, stdout: '', stderr: '', error: null });
  });

  /* Each read of Codex's input runs in an empty environment, as every other
     child of the shim does, so it never holds COWORK_HOOK_TOKEN or another
     Cowork token from Codex's environment. */
  it.each([
    ['for a credential of another form', 'fixture-hook token', () => installHookShim(home, process.execPath, helper)],
    ['when its Electron is gone', 'fixture-hook-only', () => installHookShim(home, join(home, 'gone'), helper)],
    ['after a helper that exits without reading it', 'fixture-hook-only', () => {
      writeFileSync(join(home, 'early.js'), '');
      installHookShim(home, process.execPath, join(home, 'early.js'));
    }],
  ])('reads Codex’s input with no Cowork token in its environment %s', async (_case, token, install) => {
    install();
    const record = join(home, 'drain-env');
    recordDrains(join(home, 'bin', 'cowork-hook'), record);
    expect(await run(token, large, COWORK_TOKENS)).toEqual({ status: 0, stdout: '', stderr: '', error: null });
    expectOneCleanDrain(record);
  });

  /* The relay form hands a Codex hook to the relay's native client, so no
     hook starts an Electron while desktop main runs. The stand-in client
     prints its arguments, the credential on its fd 3, how much of its stdin
     it read, and whether its environment names or holds the credential. */
  describe('in the relay form', () => {
    let relay: { client: string; socketPath: string };
    let listener: Server;

    beforeEach(async () => {
      const client = join(home, 'client.js');
      writeFileSync(client, [
        'const { readFileSync } = require("node:fs");',
        'let token = null;',
        'try { token = readFileSync(3, "utf8"); } catch {}',
        'let size = 0;',
        'process.stdin.on("data", (part) => { size += part.length; }).on("end", () => {',
        '  const inEnv = "COWORK_HOOK_TOKEN" in process.env || Object.values(process.env).includes(token);',
        '  process.stdout.write(JSON.stringify(["client", process.argv.slice(2), token, size, inEnv]));',
        '});',
      ].join('\n'));
      relay = { client: join(home, 'hook-relay-client'), socketPath: join(home, 'hook.relay') };
      writeFileSync(relay.client, '#!/bin/sh\nexec \'' + process.execPath + '\' \'' + client + '\' "$@"\n', { mode: 0o700 });
      listener = createServer();
      listener.listen(relay.socketPath);
      await once(listener, 'listening');
    });
    afterEach(async () => {
      listener.close();
    });

    it.each(['a', 'aB3_-'.repeat(25), 'x'.repeat(128)])(
      'hands the client a credential of the token’s form on fd 3, never in its arguments or environment, and Codex’s input on stdin (%j)',
      async (token) => {
        installHookShim(home, process.execPath, helper, relay);
        const result = await run(token, large);
        expect(result).toMatchObject({ status: 0, stderr: '', error: null });
        expect(JSON.parse(result.stdout)).toEqual([
          'client', [relay.socketPath, process.execPath, helper, 'codex', join(home, 'factory')], token, Buffer.byteLength(large), false,
        ]);
      },
    );

    it.each([undefined, '', 'a b', 'a"b', '$(id)', 'a\nb', 'x'.repeat(129)])(
      'starts no client for the token %j, reads Codex’s input to its end, and exits 0 with no output',
      async (token) => {
        installHookShim(home, process.execPath, helper, relay);
        expect(await run(token, large)).toEqual({ status: 0, stdout: '', stderr: '', error: null });
      },
    );

    it('hands the hook to the client while the relay runs, though its Electron is gone', async () => {
      installHookShim(home, join(home, 'gone'), helper, relay);
      expect(JSON.parse((await run('fixture-codex-only', large)).stdout)[0]).toBe('client');
    });

    it('runs the helper itself once the relay’s socket is gone', async () => {
      installHookShim(home, process.execPath, helper, relay);
      listener.close();
      await once(listener, 'close');
      rmSync(relay.socketPath, { force: true });
      const result = await run('fixture-codex-only', large);
      expect(result).toMatchObject({ status: 0, stderr: '', error: null });
      expect(JSON.parse(result.stdout)).toEqual([['codex', join(home, 'factory')], 'fixture-codex-only', Buffer.byteLength(large)]);
    });

    /* A client built before the Codex hook exits at once for `codex`,
       without reading its input. The shim reads what it left, so Codex's
       write never meets a closed pipe, and with no Cowork token in the
       read's environment. */
    it('reads Codex’s input to its end, in an empty environment, when the client exits without reading it', async () => {
      writeFileSync(relay.client, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
      installHookShim(home, process.execPath, helper, relay);
      expect(await run('fixture-hook-only', large)).toEqual({ status: 0, stdout: '', stderr: '', error: null });
      const record = join(home, 'drain-env');
      recordDrains(join(home, 'bin', 'cowork-hook'), record);
      expect(await run('fixture-hook-only', large, COWORK_TOKENS)).toEqual({ status: 0, stdout: '', stderr: '', error: null });
      expectOneCleanDrain(record);
    });
  });
});

describe.skipIf(process.platform === 'win32')('the telemetry headers helper', () => {
  let home: string;

  beforeEach(() => { home = mkdtempSync('/tmp/cw-otel-'); });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });

  const run = (token: string | undefined) => {
    try {
      return { status: 0, out: execFileSync(join(home, 'bin', 'cowork-otel-headers'), [], {
        encoding: 'utf8', env: token === undefined ? {} : { COWORK_TELEMETRY_TOKEN: token },
      }) };
    } catch (error) {
      return { status: (error as { status: number }).status, out: (error as { stdout: string }).stdout };
    }
  };

  it('prints the bearer header from the token in its environment', () => {
    installOtelHeadersHelper(home);
    const token = 'aB3_-'.repeat(8);
    expect(run(token)).toEqual({ status: 0, out: `{"Authorization":"Bearer ${token}"}\n` });
    expect(statSync(join(home, 'bin', 'cowork-otel-headers')).mode & 0o777).toBe(0o700);
  });

  it.each([0o600, 0o666, 0o777].map((mode) => [mode.toString(8), mode] as const))('puts a helper whose mode drifted to 0%s back to 0700', (_octal, mode) => {
    installOtelHeadersHelper(home);
    const helper = join(home, 'bin', 'cowork-otel-headers');
    chmodSync(helper, mode);
    installOtelHeadersHelper(home);
    expect(statSync(helper).mode & 0o777).toBe(0o700);
    expect(run('x'.repeat(43))).toEqual({ status: 0, out: `{"Authorization":"Bearer ${'x'.repeat(43)}"}\n` });
  });

  it.each([undefined, '', 'a"b', 'a b', 'a\\nb', '$(id)'])('prints nothing for the token %j', (token) => {
    installOtelHeadersHelper(home);
    expect(run(token)).toEqual({ status: 1, out: '' });
  });
});

describe.skipIf(process.platform === 'win32')('the shell check’s helper', () => {
  let home: string;

  beforeEach(() => { home = mkdtempSync('/tmp/cw-shell-'); });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });

  it('runs the latest build’s helper with only the shell-check argument, its stdin and a clean environment, and keeps mode 0700', () => {
    const old = join(home, 'old helper.js');
    const next = join(home, "new checkout's helper.js");
    for (const [target, build] of [[old, 1], [next, 2]] as const) {
      writeFileSync(target, 'let input = ""; process.stdin.on("data", (part) => { input += part; }).on("end", () => process.stdout.write(JSON.stringify(['
        + build + ', process.argv.slice(2), input, process.env.ELECTRON_RUN_AS_NODE, process.env.NODE_DEBUG])));');
    }
    const helper = join(home, 'bin', 'cowork-codex-shell');
    const run = () => JSON.parse(execFileSync(helper, [], { input: '{"tool_name":"Bash"}', encoding: 'utf8', env: { NODE_DEBUG: 'http', PATH: '/missing' } }));

    installCodexShellHelper(home, process.execPath, old);
    expect(run()).toEqual([1, ['codex-shell'], '{"tool_name":"Bash"}', '1', null]);
    chmodSync(helper, 0o666);
    installCodexShellHelper(home, process.execPath, next);
    expect(run()).toEqual([2, ['codex-shell'], '{"tool_name":"Bash"}', '1', null]);
    expect(statSync(helper).mode & 0o777).toBe(0o700);
    expect(readFileSync(helper, 'utf8')).not.toContain(old);
  });

  /* More than a pipe holds, so a script that prints the deny before reading
     it all leaves the writer's write to fail with EPIPE, and Codex, whose
     hook then fails, runs the command. */
  const large = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'x'.repeat(1024 * 1024) } });
  const runLarge = (env: NodeJS.ProcessEnv = {}) => runHook(join(home, 'bin', 'cowork-codex-shell'), [], large, { PATH: '/usr/bin:/bin', ...env });
  const writeHelper = (name: string, source: string) => {
    const path = join(home, name);
    writeFileSync(path, source);
    return path;
  };

  it.each([
    ['its Electron is gone', () => installCodexShellHelper(home, join(home, 'gone'), writeHelper('helper.js', ''))],
    ['its helper is gone', () => installCodexShellHelper(home, process.execPath, join(home, 'gone.js'))],
    ['its helper exits 1 before reading its input', () => installCodexShellHelper(home, process.execPath, writeHelper('fails.js', 'process.exit(1);'))],
    ['its helper exits 1 partway through its input', () => installCodexShellHelper(home, process.execPath, writeHelper('partway.js',
      'process.stdin.once("data", () => process.exit(1));'))],
  ])('prints the check’s own deny after reading Codex’s input to its end when %s', async (_case, install) => {
    install();
    expect(await runLarge()).toEqual({ status: 0, stdout: JSON.stringify(UNCHECKED_DENY), stderr: '', error: null });
  });

  it('reads Codex’s input with no Cowork token in its environment before it prints the deny', async () => {
    installCodexShellHelper(home, join(home, 'gone'), writeHelper('helper.js', ''));
    const record = join(home, 'drain-env');
    recordDrains(join(home, 'bin', 'cowork-codex-shell'), record);
    expect(await runLarge({ COWORK_HOOK_TOKEN: 'fixture-hook-only', ...COWORK_TOKENS }))
      .toEqual({ status: 0, stdout: JSON.stringify(UNCHECKED_DENY), stderr: '', error: null });
    expectOneCleanDrain(record);
  });

  it('prints the helper’s answer, not the deny, when the helper reads a large input and succeeds', async () => {
    installCodexShellHelper(home, process.execPath, writeHelper('allows.js',
      'let size = 0; process.stdin.on("data", (part) => { size += part.length; }).on("end", () => process.stdout.write(JSON.stringify({ size })));'));
    expect(await runLarge()).toEqual({ status: 0, stdout: JSON.stringify({ size: Buffer.byteLength(large) }), stderr: '', error: null });
  });
});
