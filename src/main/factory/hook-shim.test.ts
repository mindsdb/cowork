import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installCodexShellHelper, installHookShim, installOtelHeadersHelper } from './hook-shim';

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
});
