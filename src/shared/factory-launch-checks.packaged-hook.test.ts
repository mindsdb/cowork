import { describe, expect, it } from 'vitest';
import { LINUX_HOOK_SWITCHES, PACKAGED_HOOK_SWITCH, packagedHookArgs } from './factory-launch-checks';

const HOOK = ['claude', '/home/me/.cowork-preview/factory/sessions/s1'];

describe('packagedHookArgs', () => {
  it.each([
    ['darwin', []],
    ['linux', LINUX_HOOK_SWITCHES],
  ] as const)("gives the hook's own arguments on %s", (platform, switches) => {
    expect(packagedHookArgs(['/app', PACKAGED_HOOK_SWITCH, ...switches, ...HOOK], platform)).toEqual(HOOK);
  });

  it.each(['darwin', 'linux'])('is null on %s for a launch of the app itself', (platform) => {
    expect(packagedHookArgs(['/app'], platform)).toBeNull();
    expect(packagedHookArgs(['/app', '--flag', PACKAGED_HOOK_SWITCH, ...HOOK], platform)).toBeNull();
  });

  it.each([
    ['no switches', []],
    ['a switch missing', LINUX_HOOK_SWITCHES.slice(1)],
    ['another order', [...LINUX_HOOK_SWITCHES].reverse()],
  ])('gives no arguments on Linux with %s, so the app refuses the hook', (_case, switches) => {
    expect(packagedHookArgs(['/app', PACKAGED_HOOK_SWITCH, ...switches, ...HOOK], 'linux')).toEqual([]);
  });
});
