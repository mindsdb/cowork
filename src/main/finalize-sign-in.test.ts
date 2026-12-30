import { describe, expect, it, vi } from 'vitest';

vi.mock('../shared/diagnostics', () => ({ diagnostic: vi.fn() }));

import { finalizeSignIn, type FinalizeSignInDeps } from './finalize-sign-in';

const ORG = { id: 'org-1', name: 'Acme', personal: false } as never;

/* A sidecar and a session that each sit on a store root. Moving the sidecar
   restarts it when the two differ, as the real one does. */
function world(overrides: Partial<FinalizeSignInDeps> = {}) {
  const state = { session: 'B/first-org', sidecar: 'A/org', restarts: 0, calls: [] as string[] };
  const move = () => {
    if (state.sidecar !== state.session) { state.sidecar = state.session; state.restarts += 1; }
  };
  const deps: FinalizeSignInDeps = {
    selectOrganization: async () => {
      state.calls.push('select');
      state.session = 'B/org-1';
      return { token: 'jwt', organization: ORG };
    },
    sessionStoreRoot: () => state.session,
    isSidecarUp: () => true,
    moveSidecar: async () => { state.calls.push('move'); move(); return true; },
    awaitSignOutFlush: async () => { state.calls.push('flush'); return 'idle'; },
    commit: async () => { state.calls.push('commit'); move(); return { dataRootChanged: false }; },
    hasTermsConsent: () => true,
    reloadWindows: vi.fn(),
    ...overrides,
  };
  return { state, deps };
}

describe('finalizeSignIn', () => {
  it('restarts the server once when both the account and the organization change', async () => {
    const { state, deps } = world();
    await expect(finalizeSignIn(deps)).resolves.toEqual({ ok: true, organization: ORG });
    expect(state.calls).toEqual(['select', 'flush', 'move', 'commit']);
    expect(state.restarts).toBe(1);
    expect(state.sidecar).toBe('B/org-1');
  });

  it('reloads when the selection moved the session to another organization', async () => {
    const { deps } = world();
    await finalizeSignIn(deps);
    expect(deps.reloadWindows).toHaveBeenCalledOnce();
  });

  it('does not reload over onboarding, which still has the terms to save', async () => {
    const { deps } = world({ hasTermsConsent: () => false });
    await expect(finalizeSignIn(deps)).resolves.toMatchObject({ ok: true });
    expect(deps.reloadWindows).not.toHaveBeenCalled();
  });

  it('does not reload when the organization stayed the same', async () => {
    const { deps } = world({ selectOrganization: async () => ({ token: 'jwt', organization: ORG }) });
    await finalizeSignIn(deps);
    expect(deps.reloadWindows).not.toHaveBeenCalled();
  });

  it.each([
    ['fails', async () => ({ error: 'No organization.' })],
    ['throws', async () => { throw new Error('offline'); }],
  ])('still leaves the previous account\'s stores when the selection %s', async (_how, selectOrganization) => {
    const { state, deps } = world({ selectOrganization });
    await finalizeSignIn(deps).catch(() => {});
    expect(state.sidecar).toBe('B/first-org');
    expect(state.calls).not.toContain('commit');
  });

  it('waits for a sign-out restart before judging whether the server can move', async () => {
    let starting = true;
    const { deps } = world({
      awaitSignOutFlush: async () => { starting = false; return 'settled'; },
      moveSidecar: async () => !starting,
    });
    await expect(finalizeSignIn(deps)).resolves.toMatchObject({ ok: true });
  });

  it('refuses the sign-in when the server cannot leave the previous stores', async () => {
    const { state, deps } = world({ moveSidecar: async () => false });
    await expect(finalizeSignIn(deps)).resolves.toMatchObject({ ok: false, reason: expect.stringContaining('Could not open') });
    expect(state.calls).not.toContain('commit');
  });

  it('leaves starting a server to the commit when none is up', async () => {
    const { state, deps } = world({ isSidecarUp: () => false });
    await expect(finalizeSignIn(deps)).resolves.toMatchObject({ ok: true });
    expect(state.calls).toEqual(['select', 'flush', 'commit']);
  });
});
