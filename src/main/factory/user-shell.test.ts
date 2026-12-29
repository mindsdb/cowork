import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const system = vi.hoisted(() => ({ shell: null as string | null, throws: false, bash: true }));
vi.mock('os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('os')>()),
  userInfo: () => {
    if (system.throws) throw new Error('no record');
    return { shell: system.shell };
  },
}));
vi.mock('fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('fs')>()),
  existsSync: (path: string) => path === '/bin/bash' && system.bash,
}));

import { userShell } from './user-shell';

const platform = process.platform;
beforeEach(() => { Object.assign(system, { shell: null, throws: false, bash: true }); });
afterEach(() => { Object.defineProperty(process, 'platform', { value: platform }); });

describe('userShell', () => {
  it('takes $SHELL when it is a path', () => {
    system.shell = '/usr/bin/fish';
    expect(userShell({ SHELL: '/bin/bash' })).toBe('/bin/bash');
  });

  it.each([{}, { SHELL: 'bash' }])("takes the account's shell when $SHELL is no path", (env) => {
    system.shell = '/usr/bin/fish';
    expect(userShell(env)).toBe('/usr/bin/fish');
  });

  it.each([
    ['darwin', true, '/bin/zsh'],
    ['linux', true, '/bin/bash'],
    ['linux', false, '/bin/sh'],
  ] as const)("falls back to the system's shell on %s, with bash there: %s", (value, bash, expected) => {
    Object.defineProperty(process, 'platform', { value });
    system.bash = bash;
    expect(userShell({})).toBe(expected);
    system.throws = true;
    expect(userShell({})).toBe(expected);
  });
});
