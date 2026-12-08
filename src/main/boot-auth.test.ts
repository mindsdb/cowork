import fs from 'fs';
import os from 'os';
import path from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { runBootAuth, type BootAuthDeps } from './boot-auth';
import type { TokenRefreshResult } from './minds-auth';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

let envPath: string;

beforeEach(() => {
  envPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'boot-auth-')), '.env');
});

function deps(overrides: Partial<BootAuthDeps> = {}): BootAuthDeps {
  return {
    antonInstalled: true,
    getRefreshToken: () => 'stored-refresh',
    refreshTokensOnly: vi.fn(async (): Promise<TokenRefreshResult> => ({ status: 'ok', token: 'access' })),
    getEnvPath: () => envPath,
    resolveBootServer: vi.fn(),
    bootUpdateDone: vi.fn(),
    ...overrides,
  };
}

describe('runBootAuth, backend installed', () => {
  it('awaits the session refresh before handing back to start the server', async () => {
    const refresh = deferred<TokenRefreshResult>();
    const d = deps({ refreshTokensOnly: vi.fn(() => refresh.promise) });
    let returned = false;
    const run = runBootAuth(d).then((next) => { returned = true; return next; });
    await Promise.resolve();
    expect(d.refreshTokensOnly).toHaveBeenCalledOnce();
    expect(returned).toBe(false);
    refresh.resolve({ status: 'handoff_pending', token: 'access' });
    expect(await run).toBe('start-server');
    // app.ts releases the gates after the server starts, not this step.
    expect(d.resolveBootServer).not.toHaveBeenCalled();
    expect(d.bootUpdateDone).not.toHaveBeenCalled();
  });

  it('makes no refresh call when no session is stored', async () => {
    const d = deps({ getRefreshToken: () => null });
    expect(await runBootAuth(d)).toBe('start-server');
    expect(d.refreshTokensOnly).not.toHaveBeenCalled();
  });

  it('strips only the API key lines when the session is dead', async () => {
    fs.writeFileSync(envPath, 'ANTON_TERMS_CONSENT=true\nANTON_MINDS_API_KEY=old\nANTON_OPENAI_API_KEY=old\nANTON_MINDS_ENABLED=true', 'utf-8');
    const d = deps({ refreshTokensOnly: vi.fn(async (): Promise<TokenRefreshResult> => ({ status: 'invalid_grant' })) });
    await runBootAuth(d);
    expect(fs.readFileSync(envPath, 'utf-8')).toBe('ANTON_TERMS_CONSENT=true\nANTON_MINDS_ENABLED=true');
  });

  it('keeps the .env on a transient failure', async () => {
    fs.writeFileSync(envPath, 'ANTON_MINDS_API_KEY=kept', 'utf-8');
    const d = deps({ refreshTokensOnly: vi.fn(async (): Promise<TokenRefreshResult> => ({ status: 'transient' })) });
    await runBootAuth(d);
    expect(fs.readFileSync(envPath, 'utf-8')).toBe('ANTON_MINDS_API_KEY=kept');
  });
});

describe('runBootAuth, backend not installed', () => {
  it('releases both boot gates at once when no session is stored', async () => {
    const d = deps({ antonInstalled: false, getRefreshToken: () => null });
    expect(await runBootAuth(d)).toBe('not-installed');
    expect(d.refreshTokensOnly).not.toHaveBeenCalled();
    expect(d.resolveBootServer).toHaveBeenCalledOnce();
    expect(d.bootUpdateDone).toHaveBeenCalledOnce();
  });
});
