import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installHookShim } from './hook-shim';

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
