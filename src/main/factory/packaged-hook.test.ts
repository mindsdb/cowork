import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const test = vi.hoisted(() => ({ temp: '', setPath: vi.fn(), exit: vi.fn(), run: vi.fn<() => Promise<undefined>>() }));
vi.mock('electron', () => ({ app: {
  getPath: () => test.temp, setPath: test.setPath, exit: test.exit, setActivationPolicy: vi.fn(),
} }));
vi.mock('../cowork-home', () => ({ accountDataRoot: () => '/account' }));
vi.mock('./run-mode', () => ({ factoryRunEnabled: () => true }));
vi.mock('./cowork-hook', async (original) => ({ ...await original<typeof import('./cowork-hook')>(), runHookCommand: test.run }));

import { runPackagedHook } from './packaged-hook';

beforeEach(() => {
  vi.clearAllMocks();
  test.temp = mkdtempSync(join(tmpdir(), 'packaged-hook-'));
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(test.temp, { recursive: true, force: true });
});

const profiles = () => test.setPath.mock.calls as Array<[string, string]>;

it('gives Chromium a profile on Linux that nothing can create, during the hook or after it', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
  test.run.mockImplementation(async () => { expect(readdirSync(test.temp)).toEqual([]); return undefined; });
  await runPackagedHook(['codex-shell']);
  expect(test.run).toHaveBeenCalledOnce();
  expect(profiles().map(([name]) => name)).toEqual(['userData', 'sessionData']);
  for (const [, profile] of profiles()) {
    expect(() => mkdirSync(join(profile, 'Cache'), { recursive: true })).toThrow();
  }
  expect(readdirSync(test.temp)).toEqual([]);
  expect(test.exit).toHaveBeenCalledExactlyOnceWith(0);
});

it('gives Chromium a temporary profile on a Mac and removes it at the end', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
  test.run.mockImplementation(async () => { expect(existsSync(profiles()[0][1])).toBe(true); return undefined; });
  await runPackagedHook(['codex-shell']);
  expect(profiles().map(([name]) => name)).toEqual(['userData', 'sessionData']);
  expect(dirname(profiles()[0][1])).toBe(test.temp);
  expect(readdirSync(test.temp)).toEqual([]);
  expect(test.exit).toHaveBeenCalledExactlyOnceWith(0);
});
