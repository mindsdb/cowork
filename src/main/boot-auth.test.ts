import fs from 'fs';
import os from 'os';
import path from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { runBootAuth, type BootAuthDeps } from './boot-auth';
import { decideConfigured, type ConfiguredAnswer } from './boot-configured';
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

  /*
   * The routing answer is read where checkConfigured reads it: the moment
   * bootServerSettled resolves, with no sidecar running and the access token
   * only in memory.
   */
  function signedInBoot(outcome: TokenRefreshResult) {
    let accessToken: string | null = null;
    let answer: ConfiguredAnswer | null = null;
    const order: string[] = [];
    const d = deps({
      antonInstalled: false,
      refreshTokensOnly: vi.fn(async (): Promise<TokenRefreshResult> => {
        order.push('refresh');
        accessToken = outcome.status === 'handoff_pending' ? outcome.token : null;
        return outcome;
      }),
      resolveBootServer: vi.fn(() => {
        order.push('resolve');
        void decideConfigured({
          env: { ANTON_TERMS_CONSENT: 'true', ANTON_MINDS_ENABLED: 'true' },
          signOutRoutingActive: () => false,
          readServer: async () => ({ kind: 'unreachable' }),
          hasMindsCredential: async () => accessToken !== null,
        }).then((a) => { answer = a; });
      }),
    });
    return { d, order, answer: () => answer };
  }

  it('refreshes a stored session before routing, so a signed-in user goes to setup', async () => {
    const boot = signedInBoot({ status: 'handoff_pending', token: 'access' });
    expect(await runBootAuth(boot.d)).toBe('not-installed');
    await vi.waitFor(() => expect(boot.answer()).not.toBeNull());
    expect(boot.answer()).toEqual({ configured: true, provider: 'minds_cloud' });
    expect(boot.order).toEqual(['refresh', 'resolve']);
    expect(boot.d.bootUpdateDone).toHaveBeenCalledOnce();
  });

  it('sends a dead session to sign-in, with the API keys stripped first', async () => {
    fs.writeFileSync(envPath, 'ANTON_TERMS_CONSENT=true\nANTON_MINDS_API_KEY=old\nANTON_MINDS_ENABLED=true', 'utf-8');
    const boot = signedInBoot({ status: 'invalid_grant' });
    expect(await runBootAuth(boot.d)).toBe('not-installed');
    await vi.waitFor(() => expect(boot.answer()).not.toBeNull());
    expect(fs.readFileSync(envPath, 'utf-8')).toBe('ANTON_TERMS_CONSENT=true\nANTON_MINDS_ENABLED=true');
    expect(boot.answer()).toEqual({ configured: false, provider: '' });
    expect(boot.order).toEqual(['refresh', 'resolve']);
  });
});
