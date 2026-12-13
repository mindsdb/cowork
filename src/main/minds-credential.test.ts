import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { IPC } from '../shared/ipc-channels';

const getAllWindows = vi.hoisted(() => vi.fn(() => [] as Array<{
  isDestroyed: () => boolean;
  webContents: { send: ReturnType<typeof vi.fn> };
}>));

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', getVersion: () => '0.0.0-test', isPackaged: false },
  shell: { openExternal: vi.fn() },
  BrowserWindow: { getAllWindows },
}));

vi.mock('./token-store', () => ({
  getAccessToken: vi.fn(),
  getRefreshToken: vi.fn(),
  isAccessTokenExpired: vi.fn(() => false),
}));
vi.mock('./server-process', () => ({
  getRunningSidecarOrgId: vi.fn(() => null),
  getServerPort: vi.fn(() => 8765),
  isServerRunning: vi.fn(() => true),
  isServerStarting: vi.fn(() => false),
}));
vi.mock('./server-auth', () => ({
  authHeader: () => ({ Authorization: 'Bearer owner-token' }),
}));
vi.mock('./keychain-service', () => ({
  getMindsApiKey: vi.fn(async () => null),
  setMindsApiKey: vi.fn(async () => {}),
  deleteMindsApiKey: vi.fn(async () => {}),
}));
// Same value `resolveAccountRoot` returns for the account this session is
// signed in as: null (the account owning the shared default root) unless a
// test overrides it to exercise a different, partitioned account.
vi.mock('./account-data', () => ({
  readActiveAccount: vi.fn(() => ({ kind: 'unknown' })),
  resolveAccountRoot: vi.fn(() => null),
}));
vi.mock('./cowork-home', () => ({
  coworkHome: vi.fn(() => '/test-cowork-home'),
}));

import { getAccessToken, getRefreshToken, isAccessTokenExpired } from './token-store';
import { getRunningSidecarOrgId, getServerPort, isServerRunning, isServerStarting } from './server-process';
import { getMindsApiKey, setMindsApiKey, deleteMindsApiKey } from './keychain-service';
import { resolveAccountRoot } from './account-data';
import {
  beginMindsResumeCredentialGate,
  isMindsResumeCredentialGateActive,
  settleMindsResumeCredentialGate,
  waitForMindsResumeCredential,
} from './minds-resume-gate';
import {
  establishMindsCredential,
  resolveMindsCredential,
  hasUserSuppliedMindsCredential,
  pushMindsCredential,
  syncMindsCredential,
  syncMindsCredentialSelection,
  syncUsableMindsCredential,
  setUserSuppliedMindsKey,
  clearUserSuppliedMindsKey,
  forgetMindsCredential,
  onInferenceIdentityChanged,
  factoryInferenceIdentityReady,
  isMindsCredentialSidecarReachable,
} from './minds-credential';

interface Call { method: string; url: string; body?: string; auth?: string }

function installFetch(status = 200): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = vi.fn(async (input: unknown, init?: RequestInit) => {
    calls.push({
      method: (init?.method || 'GET').toUpperCase(),
      url: String(input),
      body: typeof init?.body === 'string' ? init.body : undefined,
      auth: (init?.headers as Record<string, string> | undefined)?.Authorization,
    });
    return { ok: status >= 200 && status < 300, status, json: async () => ({}) };
  }) as unknown as typeof fetch;
  return calls;
}

beforeEach(async () => {
  settleMindsResumeCredentialGate(true);
  vi.clearAllMocks();
  getAllWindows.mockReturnValue([]);
  (getAccessToken as Mock).mockReturnValue('session-token');
  (getMindsApiKey as Mock).mockResolvedValue(null);
  (resolveAccountRoot as Mock).mockReturnValue(null);
  (isServerRunning as Mock).mockReturnValue(true);
  (isServerStarting as Mock).mockReturnValue(false);
  (getServerPort as Mock).mockReturnValue(8765);
  (getRefreshToken as Mock).mockReturnValue('a-refresh-token');
  (isAccessTokenExpired as Mock).mockReturnValue(false);
  // Drain a pending invalidation left by a deliberately refused prior test.
  installFetch();
  await pushMindsCredential(null);
  vi.clearAllMocks();
});

describe('isMindsCredentialSidecarReachable', () => {
  // `pushMindsCredentialNow` flattens "no sidecar yet" and "the sidecar
  // refused" into the same false. Only the second deserves a warning and a
  // retry timer, so this predicate has to answer for both liveness states.
  it('is true while the sidecar runs', () => {
    (isServerRunning as Mock).mockReturnValue(true);
    (isServerStarting as Mock).mockReturnValue(false);
    expect(isMindsCredentialSidecarReachable()).toBe(true);
  });

  it('is false while the sidecar is still starting', () => {
    (isServerRunning as Mock).mockReturnValue(false);
    (isServerStarting as Mock).mockReturnValue(true);
    expect(isMindsCredentialSidecarReachable()).toBe(false);
  });

  it('is false at boot, before any sidecar exists', () => {
    (isServerRunning as Mock).mockReturnValue(false);
    (isServerStarting as Mock).mockReturnValue(false);
    expect(isMindsCredentialSidecarReachable()).toBe(false);
  });
});

describe('resolveMindsCredential', () => {
  it('presents the session token when the user supplied no key of their own', async () => {
    expect(await resolveMindsCredential()).toBe('session-token');
  });

  it('prefers a user-supplied key over the session token', async () => {
    // An explicit choice: someone who pasted their own key expects their turns
    // to run on it even while they are also signed in.
    (getMindsApiKey as Mock).mockResolvedValue('mdb_users_own');
    expect(await resolveMindsCredential()).toBe('mdb_users_own');
  });

  it('discards a keychain read from an account that switched while it was pending', async () => {
    (getMindsApiKey as Mock).mockImplementationOnce(async () => {
      (resolveAccountRoot as Mock).mockReturnValue('next-account');
      return 'mdb_previous';
    }).mockResolvedValueOnce('mdb_selected');
    expect(await resolveMindsCredential()).toBe('mdb_selected');
  });

  it('has nothing to present when signed out with no key stored', async () => {
    (getAccessToken as Mock).mockReturnValue(null);
    expect(await resolveMindsCredential()).toBeNull();
  });

  it('identifies a user-supplied key as independent of the Keycloak session', async () => {
    (getMindsApiKey as Mock).mockResolvedValue('mdb_users_own');
    await expect(hasUserSuppliedMindsCredential()).resolves.toBe(true);
  });

  it('does not call the session JWT user-supplied', async () => {
    await expect(hasUserSuppliedMindsCredential()).resolves.toBe(false);
  });
});

describe('pushMindsCredential', () => {
  it('retires hosted tokens before switching the selected key, including offline, while preserving them on renewal', async () => {
    const events: string[] = [];
    await pushMindsCredential('session-one');
    onInferenceIdentityChanged(async () => {
      expect(factoryInferenceIdentityReady()).toBe(false);
      events.push('retired');
    });
    try {
      globalThis.fetch = vi.fn(async () => { events.push('published'); return new Response(null, { status: 204 }); });
      await pushMindsCredential('session-two');
      await pushMindsCredential('mdb_test_a');
      await pushMindsCredential('mdb_test_a');
      expect(events).toEqual(['published', 'retired', 'published', 'published']);
      (isServerRunning as Mock).mockReturnValue(false);
      await pushMindsCredential('mdb_test_b');
      expect(factoryInferenceIdentityReady()).toBe(false);
      (isServerRunning as Mock).mockReturnValue(true);
      await pushMindsCredential('mdb_test_b');
      await pushMindsCredential('session-three');
      expect(factoryInferenceIdentityReady()).toBe(true);
      expect(events.slice(4)).toEqual(['retired', 'published', 'retired', 'published']);
    } finally {
      onInferenceIdentityChanged(undefined);
    }
  });

  it('does not deliver a saved key to a different account when the account changes during retirement', async () => {
    const token = (sub: string) => 'e30.' + Buffer.from(JSON.stringify({ sub })).toString('base64url') + '.test';
    (getAccessToken as Mock).mockReturnValue(token('first'));
    await pushMindsCredential('mdb_test_old');
    const calls = installFetch();
    onInferenceIdentityChanged(async () => { (getAccessToken as Mock).mockReturnValue(token('next')); });
    try {
      expect(await pushMindsCredential('mdb_test_changed')).toBe(false);
      expect(calls).toHaveLength(0);
      expect(factoryInferenceIdentityReady()).toBe(false);
    } finally {
      onInferenceIdentityChanged(undefined);
    }
  });

  it('notifies live renderers only after the sidecar accepts the credential, without sending secrets', async () => {
    const send = vi.fn();
    const closedSend = vi.fn();
    const closingSend = vi.fn(() => { throw new Error('Window closed'); });
    getAllWindows.mockReturnValue([
      { isDestroyed: () => true, webContents: { send: closedSend } },
      { isDestroyed: () => false, webContents: { send: closingSend } },
      { isDestroyed: () => false, webContents: { send } },
    ]);
    let accept!: (response: Response) => void;
    globalThis.fetch = vi.fn(() => new Promise<Response>((resolve) => { accept = resolve; }));
    const pending = pushMindsCredential('private-credential', { invalidateCatalog: true });
    await Promise.resolve();
    expect(send).not.toHaveBeenCalled();
    accept(new Response(null, { status: 204 }));
    await expect(pending).resolves.toBe(true);
    expect(send.mock.calls).toEqual([[IPC.MINDSHUB_CREDENTIAL_CHANGED]]);
    expect(closedSend).not.toHaveBeenCalled();
    expect(closingSend).toHaveBeenCalledOnce();
  });

  it('also invalidates availability after credentials are cleared', async () => {
    const send = vi.fn();
    getAllWindows.mockReturnValue([{ isDestroyed: () => false, webContents: { send } }]);
    installFetch();
    await expect(pushMindsCredential(null, { invalidateCatalog: true })).resolves.toBe(true);
    expect(send.mock.calls).toEqual([[IPC.MINDSHUB_CREDENTIAL_CHANGED]]);
  });

  it('does not announce a credential the server refused', async () => {
    const send = vi.fn();
    getAllWindows.mockReturnValue([{ isDestroyed: () => false, webContents: { send } }]);
    installFetch(503);
    const output = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await expect(pushMindsCredential('private-credential', { invalidateCatalog: true })).resolves.toBe(false);
      expect(send).not.toHaveBeenCalled();
      const lines = output.mock.calls.map(([line]) => String(line));
      const returned = lines.find((line) => line.includes('minds_credential_hand_over_returned'));
      expect(JSON.parse(String(returned))).toMatchObject({
        event: 'minds_credential_hand_over_returned', status_code: 503,
      });
      for (const line of lines) expect(line).not.toContain('private-credential');
    } finally {
      output.mockRestore();
    }
  });

  it('PUTs the value to the sidecar carrying the server bearer token', async () => {
    // authHeader() matters: a main-process fetch never passes through the
    // renderer's webRequest injection hook, so without it the PUT 401s under
    // COWORK_REQUIRE_AUTH and the app looks unconfigured with no visible cause.
    const calls = installFetch();
    expect(await pushMindsCredential('a-token')).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('PUT');
    expect(calls[0].url).toBe('http://127.0.0.1:8765/api/v1/runtime-credential/minds');
    expect(calls[0].auth).toBe('Bearer owner-token');
    expect(JSON.parse(calls[0].body as string)).toEqual({ value: 'a-token' });
  });

  it('warns when a session token goes over with no organization to pin', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    installFetch();
    await pushMindsCredential('a-token');
    await pushMindsCredential('mdb_users_own');
    vi.mocked(getRunningSidecarOrgId).mockReturnValueOnce('org-a');
    await pushMindsCredential('a-token');

    const noOrg = warn.mock.calls.filter(([msg]) => String(msg).includes('minds_credential_hand_over_without_organization'));
    expect(noOrg).toHaveLength(1);
    warn.mockRestore();
  });

  it('hands sign-out a live token to revoke turn keys with, and only on sign-out', async () => {
    const calls = installFetch();
    await pushMindsCredential(null, { revokeToken: 'live-token' });
    await pushMindsCredential('a-token', { revokeToken: 'live-token' });

    expect(JSON.parse(calls[0].body as string)).toEqual({ value: '', revoke_token: 'live-token' });
    expect(JSON.parse(calls[1].body as string)).toEqual({ value: 'a-token' });
  });

  it('sends the organization the sidecar was started on, so its turns stay billed there', async () => {
    vi.mocked(getRunningSidecarOrgId).mockReturnValueOnce('org-a');
    const calls = installFetch();
    expect(await pushMindsCredential('a-token')).toBe(true);
    expect(JSON.parse(calls[0].body as string)).toEqual({ value: 'a-token', organization_id: 'org-a' });
  });

  it('sends the mounted organization for billing and the token organization for Factory access', async () => {
    const claims = { sub: 'active-account', active_organization: { id: 'active-org' } };
    const token = 'test.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.test';
    vi.mocked(getAccessToken).mockReturnValue(token);
    vi.mocked(getRunningSidecarOrgId).mockReturnValueOnce('mounted-org');
    const calls = installFetch();

    expect(await pushMindsCredential(token)).toBe(true);
    expect(JSON.parse(calls[0].body as string)).toEqual({
      value: token,
      accountId: 'active-account',
      activeOrganizationId: 'active-org',
      organization_id: 'mounted-org',
    });
  });

  it('does not release a resume gate merely because a generic stale-token push landed', async () => {
    beginMindsResumeCredentialGate();
    installFetch();

    expect(await pushMindsCredential('expired-session-token')).toBe(true);
    expect(isMindsResumeCredentialGateActive()).toBe(true);

    let released = false;
    const waiting = waitForMindsResumeCredential().then((ready) => {
      released = true;
      return ready;
    });
    await Promise.resolve();
    expect(released).toBe(false);

    settleMindsResumeCredentialGate(true);
    await expect(waiting).resolves.toBe(true);
  });

  it('serializes handovers so an older PUT cannot finish after a newer value', async () => {
    const calls: string[] = [];
    const releases: Array<() => void> = [];
    globalThis.fetch = vi.fn(async (_input: unknown, init?: RequestInit) => {
      calls.push(JSON.parse(String(init?.body)).value);
      await new Promise<void>((resolve) => { releases.push(resolve); });
      return { ok: true, status: 204 };
    }) as unknown as typeof fetch;

    const oldPush = pushMindsCredential('expired-session-token');
    await Promise.resolve();
    expect(calls).toEqual(['expired-session-token']);

    const freshPush = pushMindsCredential('fresh-session-token');
    await Promise.resolve();
    expect(calls).toEqual(['expired-session-token']);

    releases[0]();
    await expect(oldPush).resolves.toBe(true);
    await Promise.resolve();
    expect(calls).toEqual(['expired-session-token', 'fresh-session-token']);

    releases[1]();
    await expect(freshPush).resolves.toBe(true);
  });

  it('queues selection before an async keychain read can invert sync order', async () => {
    let releaseOldSelection!: (value: string | null) => void;
    (getMindsApiKey as Mock)
      .mockReturnValueOnce(new Promise<string | null>((resolve) => {
        releaseOldSelection = resolve;
      }))
      .mockResolvedValueOnce(null);
    const calls = installFetch();

    const oldSync = syncMindsCredentialSelection();
    await Promise.resolve();
    const freshSync = syncMindsCredentialSelection();
    (getAccessToken as Mock).mockReturnValue('fresh-session-token');

    releaseOldSelection('mdb_old_selection');
    await expect(oldSync).resolves.toEqual({ landed: true, usable: true });
    await expect(freshSync).resolves.toEqual({ landed: true, usable: true });

    expect(calls.map((call) => JSON.parse(call.body as string).value)).toEqual([
      'mdb_old_selection',
      'fresh-session-token',
    ]);
  });

  it('keeps the handoff queue usable after an unexpected selection rejection', async () => {
    (getAccessToken as Mock)
      .mockImplementationOnce(() => { throw new Error('token store unavailable'); })
      .mockReturnValue('session-token');
    const calls = installFetch();

    await expect(syncMindsCredentialSelection()).rejects.toThrow('token store unavailable');
    await expect(syncMindsCredentialSelection()).resolves.toEqual({ landed: true, usable: true });

    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0].body as string)).toEqual({ value: 'session-token' });
  });

  it('sends a blank value to clear, never the literal null', async () => {
    const calls = installFetch();
    await pushMindsCredential(null);
    expect(JSON.parse(calls[0].body as string)).toEqual({ value: '' });
  });

  it('does not call a sidecar that reports running with no port yet', async () => {
    // startServer resolves the port after the process is up, so there is a
    // window where the flags say running and the port is still 0. Sending to
    // `127.0.0.1:0` would hang the caller rather than fail.
    (getServerPort as Mock).mockReturnValue(0);
    const calls = installFetch();
    expect(await pushMindsCredential('a-token')).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it('does not call a sidecar that is down', async () => {
    (isServerRunning as Mock).mockReturnValue(false);
    (isServerStarting as Mock).mockReturnValue(false);
    const calls = installFetch();
    expect(await pushMindsCredential('a-token')).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it('does not call a sidecar that is only starting', async () => {
    (isServerRunning as Mock).mockReturnValue(false);
    (isServerStarting as Mock).mockReturnValue(true);
    const calls = installFetch();
    expect(await pushMindsCredential('a-token')).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it('reports a refusal rather than throwing', async () => {
    installFetch(401);
    expect(await pushMindsCredential('a-token')).toBe(false);
  });

  it('reports a network failure rather than throwing', async () => {
    globalThis.fetch = vi.fn(async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch;
    expect(await pushMindsCredential('a-token')).toBe(false);
  });

  it('names an older sidecar as the cause when the route is not there', async () => {
    // The app updates in one step and the sidecar in another, so a build can
    // talk to a sidecar that predates the hand-over route. Reported as a 404
    // with no explanation, that surfaces to a signed-in user as a card telling
    // them to connect a provider — a wiring failure dressed as a billing one.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    installFetch(404);

    expect(await pushMindsCredential('a-token')).toBe(false);
    expect(warn.mock.calls.flat().join(' ')).toContain('predates this build');

    warn.mockRestore();
  });
});

describe('syncMindsCredential', () => {
  it('pairs a selected device key with the active desktop account and organization, clearing both on sign-out', async () => {
    const claims = { sub: 'active-account', active_organization: { id: 'active-org' } };
    (getAccessToken as Mock).mockReturnValue('test.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.test');
    (getMindsApiKey as Mock).mockResolvedValue('mdb_test');
    const calls = installFetch();
    await syncMindsCredential();
    expect(JSON.parse(calls[0].body as string)).toMatchObject({ accountId: 'active-account', activeOrganizationId: 'active-org' });
    await forgetMindsCredential();
    expect(JSON.parse(calls[1].body as string)).toEqual({ value: '' });
  });

  it('hands over whatever resolveMindsCredential picked', async () => {
    (getMindsApiKey as Mock).mockResolvedValue('mdb_users_own');
    const calls = installFetch();
    await syncMindsCredential();
    expect(JSON.parse(calls[0].body as string)).toEqual({ value: 'mdb_users_own' });
  });

  it('never rejects, because two callers start it with void', async () => {
    // The refresh path and the invalid-grant path both fire this without
    // awaiting, so a rejection surfaces as an unhandled promise rejection in
    // the main process rather than as a failed push.
    (getMindsApiKey as Mock).mockRejectedValue(new Error('keychain exploded'));
    installFetch();
    await expect(syncMindsCredential()).resolves.toBe(true);
  });

  it('falls back to the session token when the keychain cannot be read', async () => {
    // Both stores failing must not cost a signed-in user their credential too.
    (getMindsApiKey as Mock).mockRejectedValue(new Error('no secret service'));
    const calls = installFetch();
    await syncMindsCredential();
    expect(JSON.parse(calls[0].body as string)).toEqual({ value: 'session-token' });
  });
});

describe('syncUsableMindsCredential', () => {
  it('reports a user-supplied key as usable after handing it over', async () => {
    (getMindsApiKey as Mock).mockResolvedValue('mdb_users_own');
    installFetch();
    await expect(syncUsableMindsCredential()).resolves.toBe(true);
  });

  it('clears the sidecar but reports false when no credential is selected', async () => {
    (getAccessToken as Mock).mockReturnValue(null);
    const calls = installFetch();

    await expect(syncUsableMindsCredential()).resolves.toBe(false);
    expect(JSON.parse(calls[0].body as string)).toEqual({ value: '' });
  });

  it('does not call an expired session JWT usable merely because it landed', async () => {
    (isAccessTokenExpired as Mock).mockReturnValue(true);
    installFetch();

    await expect(syncUsableMindsCredential()).resolves.toBe(false);
  });

  // The usable/landed quadrant the other three cases miss: they all hold
  // landed = true and vary only usable, so nothing discriminated the `landed`
  // half of the conjunct. A refused hand-over is precisely the ENG-2116
  // failure, and this is the single boolean deciding whether a held turn may
  // go out. The sibling `clearUserSuppliedMindsKey` already pins the same idea.
  it('does not call a usable credential ready when the sidecar refuses it', async () => {
    (getAccessToken as Mock).mockReturnValue('fresh-session-token');
    (isAccessTokenExpired as Mock).mockReturnValue(false);
    (getMindsApiKey as Mock).mockResolvedValue(null);
    installFetch(500);

    await expect(syncUsableMindsCredential()).resolves.toBe(false);
  });
});

describe('a user-supplied key', () => {
  it('is stored in the keychain and handed over immediately', async () => {
    beginMindsResumeCredentialGate();
    const calls = installFetch();
    expect(await setUserSuppliedMindsKey('mdb_pasted')).toBe(true);
    expect(setMindsApiKey).toHaveBeenCalledWith(null, 'mdb_pasted');
    expect(JSON.parse(calls[0].body as string)).toEqual({ value: 'mdb_pasted' });
    expect(isMindsResumeCredentialGateActive()).toBe(false);
  });

  it.each(['account store', 'active organization'])('holds the saved key when the %s changes during the keychain write', async (change) => {
    const token = (org: string) => 'test.' + Buffer.from(JSON.stringify({ sub: 'account-a', active_organization: { id: org } })).toString('base64url') + '.test';
    vi.mocked(getAccessToken).mockReturnValue(token('org-a'));
    vi.mocked(setMindsApiKey).mockImplementationOnce(async () => {
      if (change === 'account store') vi.mocked(resolveAccountRoot).mockReturnValue('account-b');
      else vi.mocked(getAccessToken).mockReturnValue(token('org-b'));
    });
    beginMindsResumeCredentialGate();
    const calls = installFetch();

    await expect(setUserSuppliedMindsKey('mdb_synthetic')).resolves.toBe(false);
    expect(setMindsApiKey).toHaveBeenCalledWith(null, 'mdb_synthetic');
    expect(calls).toHaveLength(0);
    expect(isMindsResumeCredentialGateActive()).toBe(true);
  });

  it('does not release the resume gate when the sidecar refuses the new key', async () => {
    beginMindsResumeCredentialGate();
    installFetch(500);

    await expect(setUserSuppliedMindsKey('mdb_pasted')).resolves.toBe(false);
    expect(isMindsResumeCredentialGateActive()).toBe(true);
  });

  // The regression this scoping exists to stop: account A's key must not be
  // readable by, or overwritable as, a different account B switched into on
  // the same machine. `resolveAccountRoot` is null for the account that owns
  // the shared default root and an accountId for anyone else, so a real
  // account switch (not just the default-root owner refreshing their own key)
  // must read and write a namespace scoped to that other account, not the
  // shared one.
  it('scopes the stored key to the account this session resolves to', async () => {
    (resolveAccountRoot as Mock).mockReturnValue('account-b');
    installFetch();

    await setUserSuppliedMindsKey('mdb_b_own');
    expect(setMindsApiKey).toHaveBeenCalledWith('account-b', 'mdb_b_own');

    await clearUserSuppliedMindsKey();
    expect(deleteMindsApiKey).toHaveBeenCalledWith('account-b');

    await resolveMindsCredential();
    expect(getMindsApiKey).toHaveBeenCalledWith('account-b');
  });

  it('falls back to the session credential when removed', async () => {
    // Without the push, the sidecar would keep running on the key the user just
    // removed until something else happened to push.
    const calls = installFetch();
    await clearUserSuppliedMindsKey();
    expect(deleteMindsApiKey).toHaveBeenCalled();
    expect(JSON.parse(calls[0].body as string)).toEqual({ value: 'session-token' });
  });

  it('does not release the resume gate onto an expired fallback session', async () => {
    beginMindsResumeCredentialGate();
    (isAccessTokenExpired as Mock).mockReturnValue(true);
    installFetch();

    await expect(clearUserSuppliedMindsKey()).resolves.toBe(true);
    expect(isMindsResumeCredentialGateActive()).toBe(true);
  });

  it('does not release the resume gate when the fallback handoff is refused', async () => {
    beginMindsResumeCredentialGate();
    installFetch(500);

    await expect(clearUserSuppliedMindsKey()).resolves.toBe(false);
    expect(isMindsResumeCredentialGateActive()).toBe(true);
  });
});

describe('forgetMindsCredential (sign-out)', () => {
  it('finishes sign-out with an empty sidecar and keychain after a concurrent Settings save', async () => {
    let stored: string | null = null;
    let release!: () => void;
    const writing = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(setMindsApiKey).mockImplementationOnce(async (_scope, key) => {
      await writing;
      stored = key;
    });
    vi.mocked(getMindsApiKey).mockImplementation(async () => stored);
    vi.mocked(deleteMindsApiKey).mockImplementationOnce(async () => { stored = null; });
    const calls = installFetch();
    const save = setUserSuppliedMindsKey('mdb_pasted');
    await vi.waitFor(() => expect(setMindsApiKey).toHaveBeenCalledOnce());
    const signOut = forgetMindsCredential();
    await expect(setUserSuppliedMindsKey('mdb_late')).resolves.toBe(false);
    release();
    await expect(save).resolves.toBe(false);
    await signOut;
    vi.mocked(getAccessToken).mockReturnValue(null);
    expect(JSON.parse(calls.at(-1)!.body as string).value).toBe('');
    await expect(resolveMindsCredential()).resolves.toBeNull();
  });

  it('discards a save queued under a different account before persisting the key', async () => {
    const save = setUserSuppliedMindsKey('mdb_pasted');
    vi.mocked(resolveAccountRoot).mockReturnValue('account-b');
    await expect(save).resolves.toBe(false);
    expect(setMindsApiKey).not.toHaveBeenCalled();
  });

  it('still clears the sidecar when the keychain delete throws', async () => {
    // keychain-fallback's write is unguarded, so on a machine with no OS secure
    // store this can throw. Letting it through would skip the step that
    // actually stops this install's turns — and, at the sign-out call site,
    // everything after it too.
    (deleteMindsApiKey as Mock).mockRejectedValue(new Error('no secret service'));
    const calls = installFetch();

    await expect(forgetMindsCredential()).resolves.toBeUndefined();
    expect(JSON.parse(calls[0].body as string)).toEqual({ value: '' });
  });

  it('clears the keychain AND the sidecar, not one or the other', async () => {
    // Clearing the sidecar alone leaves the keychain entry, and the next
    // sidecar start pushes it straight back — a signed-out install quietly
    // running on a credential again.
    (getMindsApiKey as Mock).mockResolvedValue('mdb_users_own');
    const calls = installFetch();
    await forgetMindsCredential();
    expect(deleteMindsApiKey).toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0].body as string)).toEqual({ value: '' });
  });
});

// Boot routing is held across this call, and `resolveBootTarget` reads
// `config_ready` before it ever reaches `awaitBootReady()` — so whatever this
// decides is what the launch routes on. Nothing about it is visible at runtime:
// a push that silently stops happening looks exactly like a signed-out app.
describe('establishMindsCredential (boot)', () => {
  it('hands over a key the user supplied even with no Keycloak session', async () => {
    // The regression this exists to stop. Gating the boot push on a refresh
    // token left a BYOK install unconfigured after every restart: the key is in
    // the keychain and there is no session at all.
    (getRefreshToken as Mock).mockReturnValue(null);
    (getAccessToken as Mock).mockReturnValue(null);
    (getMindsApiKey as Mock).mockResolvedValue('mdb_users_own');
    const calls = installFetch();

    expect(await establishMindsCredential(vi.fn())).toBe(true);
    expect(JSON.parse(calls[0].body as string)).toEqual({ value: 'mdb_users_own' });
  });

  it('refreshes a stale session token before handing it over', async () => {
    // The in-memory token is process-lifetime only, so after a sleep past its
    // expiry the value on hand is one the gateway would refuse.
    (isAccessTokenExpired as Mock).mockReturnValue(true);
    const refresh = vi.fn(async () => { (getAccessToken as Mock).mockReturnValue('fresh-token'); });
    const calls = installFetch();

    await establishMindsCredential(refresh);

    expect(refresh).toHaveBeenCalled();
    expect(JSON.parse(calls[0].body as string)).toEqual({ value: 'fresh-token' });
  });

  it('does not refresh when the cached token is still good', async () => {
    const refresh = vi.fn();
    installFetch();
    await establishMindsCredential(refresh);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('pushes nothing when there is no credential to hand over', async () => {
    // Signed out with no key stored. Pushing a blank here would only clear what
    // the sidecar already lacks, and it would report a failed boot push.
    (getRefreshToken as Mock).mockReturnValue(null);
    (getAccessToken as Mock).mockReturnValue(null);
    const calls = installFetch();

    expect(await establishMindsCredential(vi.fn())).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it('reports a sidecar that would not take the credential', async () => {
    // Boot routing reads this: a false here means config_ready is still false
    // and the launch is about to route to onboarding.
    installFetch(500);
    expect(await establishMindsCredential(vi.fn())).toBe(false);
  });
});
