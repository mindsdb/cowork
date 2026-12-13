import { diagnostic } from '../shared/diagnostics';
// The MindsHub credential the sidecar runs on, held in this process and pushed
// over loopback instead of written to disk.
//
// The sidecar is a separate Python process, so a credential has to cross that
// boundary somehow. It used to cross as a file: a minted `mdb_` key written to
// `~/.cowork/.env` and to the settings table, where it sat with no expiry. A
// 10-minute access token cannot live there, and this is what replaces it —
// main holds the value and pushes it to `PUT /api/v1/runtime-credential/minds`,
// which the sidecar keeps in memory and overlays onto its settings.
//
// The same hand-over carries both credentials the app supports. A user who
// supplies their own `mdb_` key gets it stored in the OS keychain and pushed
// down the same path, so choosing BYOK does not put a long-lived bearer back on
// disk either.
//
// **Nothing here survives the sidecar restarting**, which is the point and also
// the trap. The sidecar restarts for an auto-update, a health failure, a crash
// and every app launch, and a credential held only in its memory is gone each
// time. Every one of those paths has to hand the credential over again, so it
// is not wired per path: `index.ts` registers
// `handOffMindsCredentialToStartedSidecar` with `setServerStartedHook`, and
// `startServer` runs it after every successful start. Sign-in and the
// token-refresh tick push on top of that, because both produce a new credential
// without restarting anything.
//
// This module deliberately does not import from minds-auth: that module calls
// into this one after every token refresh, and importing back would be a cycle.
// The current token is read straight from the store, which minds-auth has
// already written by the time it calls.

import { BrowserWindow } from 'electron';
import { createHash } from 'node:crypto';
import { IPC } from '../shared/ipc-channels';
import { getAccessToken, getRefreshToken, isAccessTokenExpired } from './token-store';
import { getRunningSidecarOrgId, getServerPort, isServerRunning } from './server-process';
import { authHeader } from './server-auth';
import { desktopIdentityFromToken, sameDesktopIdentity, type DesktopIdentity } from './jwt';
import { getMindsApiKey, setMindsApiKey, deleteMindsApiKey } from './keychain-service';
import { settleMindsResumeCredentialGate } from './minds-resume-gate';
import { readActiveAccount, resolveAccountRoot } from './account-data';
import { coworkHome } from './cowork-home';

const PUSH_TIMEOUT_MS = 10_000;

/**
 * The keychain namespace for the stored MindsHub key: same value
 * `resolveAccountRoot` uses to pick a filesystem root, so the key follows the
 * account exactly the way its data does. `null` for the account that owns the
 * shared default root; a distinct scope for any other account switched into on
 * this machine, so it can never inherit a key that belongs to somebody else's
 * session.
 */
function mindsKeyScope(): string | null {
  const home = coworkHome();
  return resolveAccountRoot(home, readActiveAccount(home));
}

interface ResolvedMindsCredential {
  value: string | null;
  userSupplied: boolean;
  usable: boolean;
}

async function resolveMindsCredentialSelection(): Promise<ResolvedMindsCredential> {
  for (;;) {
    const scope = mindsKeyScope();
    const account = desktopIdentityFromToken(getAccessToken()).accountId;
    let supplied: string | null = null;
    try {
      supplied = await getMindsApiKey(scope);
    } catch (error) {
      // A failed keychain read still permits the current account's session credential.
      diagnostic("main.minds-credential", "WARNING", "minds_credential_could_not_read_the_stored_key", '[minds-credential] could not read the stored key', error);
    }
    // The keychain may have prompted or waited across an account switch.
    if (scope !== mindsKeyScope() || account !== desktopIdentityFromToken(getAccessToken()).accountId) continue;
    if (supplied) return { value: supplied, userSupplied: true, usable: true };
    break;
  }
  const accessToken = getAccessToken();
  return {
    value: accessToken,
    userSupplied: false,
    usable: Boolean(accessToken) && !isAccessTokenExpired(),
  };
}

/**
 * The credential the sidecar should present, or null when there is none.
 *
 * A key the user supplied by hand wins over the session credential: it is an
 * explicit choice, and someone who pasted their own key expects their turns to
 * run on it even while they are also signed in.
 */
export async function resolveMindsCredential(): Promise<string | null> {
  return (await resolveMindsCredentialSelection()).value;
}

/** Whether the selected credential is independent of the Keycloak session. */
export async function hasUserSuppliedMindsCredential(): Promise<boolean> {
  return (await resolveMindsCredentialSelection()).userSupplied;
}

// Every caller crosses the same sidecar endpoint. Serialize those PUTs so an
// older, slower request can never finish after a newer refresh/logout handoff
// and restore the credential the newer operation just replaced.
let _credentialPushTail: Promise<void> = Promise.resolve();
let pendingSignOuts = 0;
let _catalogInvalidationPending = false;
let inferenceIdentity: string | undefined;
let inferenceIdentityUnpublished = false;

/* While a changed identity is being retired and handed off, the old sidecar
   credential must not mint or register access for a newly started tab. */
export function factoryInferenceIdentityReady(): boolean {
  return !inferenceIdentityUnpublished;
}
let inferenceIdentityChanged: (() => Promise<void>) | undefined;

export function onInferenceIdentityChanged(listener: (() => Promise<void>) | undefined): void {
  inferenceIdentityChanged = listener;
}

function observeInferenceIdentity(value: string | null, identity: DesktopIdentity): Promise<void> | undefined {
  const savedKey = value?.startsWith('mdb_') ? createHash('sha256').update(value).digest('hex') : null;
  const current = JSON.stringify([identity.accountId, identity.activeOrganizationId, Boolean(value), savedKey]);
  const changed = inferenceIdentity !== undefined && inferenceIdentity !== current;
  inferenceIdentity = current;
  if (changed) inferenceIdentityUnpublished = true;
  return changed ? inferenceIdentityChanged?.() : undefined;
}

export interface MindsCredentialSyncOptions {
  /** Account/key/organization changes and sidecar starts, never token rotation. */
  invalidateCatalog?: boolean;
  /** Sign-out only: a live token the sidecar revokes its turn keys with; the one it holds may have expired. */
  revokeToken?: string | null;
}

function enqueueCredentialPush<T>(operation: () => Promise<T>): Promise<T> {
  const queued = _credentialPushTail.then(operation);
  _credentialPushTail = queued.then(() => undefined, () => undefined);
  return queued;
}

/**
 * Hand `value` to the sidecar. A null or empty value clears it there.
 *
 * Returns whether the push landed. Refresh waits for this answer before it can
 * report success and schedules a handoff-only retry on failure; boot and sign-in
 * use the same signal to avoid claiming the sidecar is configured prematurely.
 */
export function pushMindsCredential(value: string | null, options?: MindsCredentialSyncOptions): Promise<boolean> {
  return enqueueCredentialPush(() => pushMindsCredentialNow(value, options));
}

/**
 * Whether a sidecar exists to receive a hand-over right now.
 *
 * `pushMindsCredentialNow` returns the same `false` for "no sidecar yet" and
 * "the sidecar refused", which are different failures: only the second is worth
 * warning about or retrying on a timer. Boot refreshes tokens before it starts
 * a sidecar, and `setServerStartedHook` pushes as soon as one comes up.
 * A start in progress counts as no sidecar yet: until it proves this launch's
 * app secret and its listener check passes, whatever answers the port may not
 * be ours.
 */
export function isMindsCredentialSidecarReachable(): boolean {
  return isServerRunning();
}

async function pushMindsCredentialNow(
  value: string | null,
  { invalidateCatalog = false, revokeToken = null }: MindsCredentialSyncOptions = {},
): Promise<boolean> {
  // Keep a real change pending across a refused/offline handoff. The next
  // successful retry must notify, even when it arrives on a refresh tick.
  // This state is owned by the PUT queue, not by rotating JWT values.
  const identity = desktopIdentityFromToken(value ? getAccessToken() : null);
  const revocation = observeInferenceIdentity(value, identity);
  if (revocation) {
    await revocation;
    if (value && !sameDesktopIdentity(identity, desktopIdentityFromToken(getAccessToken()))) return false;
  }
  if (invalidateCatalog) _catalogInvalidationPending = true;
  if (!isServerRunning()) return false;
  const port = getServerPort();
  if (!port) return false;
  try {
    const organizationId = getRunningSidecarOrgId();
    if (value && !value.startsWith('mdb_') && !organizationId) {
      // The sidecar can't pin a key, so its turns bill whatever org Keycloak has active.
      diagnostic("main.minds-credential", "WARNING", "minds_credential_hand_over_without_organization", '[minds-credential] handing over a session token with no organization; billing is not pinned');
    }
    // authHeader(): a main-process fetch never passes through the renderer's
    // webRequest injection hook, so with COWORK_REQUIRE_AUTH=true a bare PUT
    // would 401 and the app would look unconfigured with no visible cause.
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/runtime-credential/minds`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...authHeader() },
      body: JSON.stringify({
        value: value ?? '',
        accountId: identity.accountId ?? undefined,
        activeOrganizationId: identity.activeOrganizationId ?? undefined,
        organization_id: organizationId ?? undefined,
        revoke_token: !value && revokeToken ? revokeToken : undefined,
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
    });
    if (!res.ok) {
      // Never log the value, only the outcome. A 404 is worth naming: the route
      // is registered unconditionally in the sidecar's router, so its absence
      // means this sidecar predates the build talking to it — which the app
      // otherwise surfaces to a signed-in user as a card telling them to go and
      // connect a provider. The next start after the sidecar updates re-pushes,
      // because `setServerStartedHook` in index.ts runs this on every start.
      if (res.status === 404) {
        diagnostic("main.minds-credential", "WARNING", "minds_credential_the_running_sidecar_has_no_hand_over_route_it_predates_this_build_retrying_after_it", '[minds-credential] the running sidecar has no hand-over route — it predates this build; retrying after it updates');
      } else {
        diagnostic("main.minds-credential", "WARNING", "minds_credential_hand_over_returned", { status: res.status });
      }
      return false;
    }
    inferenceIdentityUnpublished = false;
    // Routine refreshes still deliver credentials but must not wipe a loaded
    // catalogue. Publish actual changes only after acceptance, without secrets.
    if (_catalogInvalidationPending) {
      _catalogInvalidationPending = false;
      for (const window of BrowserWindow.getAllWindows()) {
        try {
          if (!window.isDestroyed()) window.webContents.send(IPC.MINDSHUB_CREDENTIAL_CHANGED);
        } catch {
          // A closing window must not turn handover into an auth failure.
        }
      }
    }
    return true;
  } catch (error) {
    diagnostic("main.minds-credential", "WARNING", "minds_credential_hand_over_failed", '[minds-credential] hand-over failed', error);
    return false;
  }
}

/**
 * Resolve the current credential and push it. The one call every trigger uses.
 *
 * Never rejects, and there is no try/catch here doing it: both halves already
 * swallow their own failures, so adding one would be a branch nothing can
 * reach. Awaited refresh and boot callers therefore receive a simple landed/not
 * landed result, and fire-and-forget lifecycle hooks cannot create an unhandled
 * rejection. `minds-credential.test.ts` pins the contract.
 */
export interface MindsCredentialSyncResult {
  landed: boolean;
  usable: boolean;
}

/** Resolve and synchronize once, retaining whether the selected value exists. */
export function syncMindsCredentialSelection(options?: MindsCredentialSyncOptions): Promise<MindsCredentialSyncResult> {
  // Resolve inside the queue. Otherwise an older sync stalled on an async
  // keychain read could enqueue its stale selection after a newer refresh.
  return enqueueCredentialPush(async () => {
    const credential = await resolveMindsCredentialSelection();
    return {
      landed: await pushMindsCredentialNow(credential.value, options),
      usable: credential.usable,
    };
  });
}

export async function syncMindsCredential(options?: MindsCredentialSyncOptions): Promise<boolean> {
  return (await syncMindsCredentialSelection(options)).landed;
}

/**
 * Synchronize the selected credential and report whether a usable value landed.
 * Unlike `syncMindsCredential`, clearing the sidecar successfully returns false:
 * a resumed turn cannot proceed merely because an empty hand-over succeeded.
 */
export async function syncUsableMindsCredential(options?: MindsCredentialSyncOptions): Promise<boolean> {
  const result = await syncMindsCredentialSelection(options);
  return result.usable && result.landed;
}

/**
 * Get the sidecar onto a credential the gateway will accept, at boot.
 *
 * Boot routing is held across this: `serverConfigured()` reads `config_ready`
 * the moment `bootServerSettled` resolves, and `resolveBootTarget` consults it
 * before it ever reaches `awaitBootReady()`, so a launch that releases the gate
 * first routes a signed-in user into onboarding while the push is in flight.
 *
 * `refresh` is injected rather than imported because it lives in minds-auth,
 * which imports this module — see the note at the top of the file.
 *
 * Two things it deliberately does NOT gate on. Not the refresh token: someone
 * running on a key they supplied by hand has one in the keychain and no
 * Keycloak session, and gating on the session leaves those installs
 * unconfigured after every restart. And not success: having nothing to hand
 * over is a real state, and pushing a blank there would only clear what the
 * sidecar already lacks.
 */
export async function establishMindsCredential(
  refresh: () => Promise<unknown>,
): Promise<boolean> {
  // The in-memory access token is process-lifetime only and a laptop may have
  // slept past its expiry, so refresh before handing anything over.
  if (getRefreshToken() && isAccessTokenExpired()) await refresh();
  return enqueueCredentialPush(async () => {
    const credential = await resolveMindsCredentialSelection();
    if (!credential.value) return false;
    return pushMindsCredentialNow(credential.value);
  });
}

/** Store a user-supplied MindsHub key and hand it to the sidecar immediately. */
export async function setUserSuppliedMindsKey(key: string): Promise<boolean> {
  if (pendingSignOuts) return false;
  const scope = mindsKeyScope();
  const identity = desktopIdentityFromToken(getAccessToken());
  const current = () => scope === mindsKeyScope() && sameDesktopIdentity(identity, desktopIdentityFromToken(getAccessToken()));
  return enqueueCredentialPush(async () => {
    if (pendingSignOuts || !current()) return false;
    await setMindsApiKey(scope, key);
    if (pendingSignOuts || !current()) return false;
    const landed = await pushMindsCredentialNow(key, { invalidateCatalog: true });
    if (landed) settleMindsResumeCredentialGate(true);
    return landed;
  });
}

/**
 * Forget a user-supplied key and fall back to the session credential.
 *
 * The push is not optional: without it the sidecar keeps running on the key the
 * user just removed until something else happens to push. So the delete cannot
 * be allowed to skip it — see `forgetMindsCredential` for why that is possible.
 */
export async function clearUserSuppliedMindsKey(): Promise<boolean> {
  const scope = mindsKeyScope();
  return enqueueCredentialPush(async () => {
    await forgetStoredKey(scope);
    const selection = await resolveMindsCredentialSelection();
    const landed = await pushMindsCredentialNow(selection.value, { invalidateCatalog: true });
    if (selection.usable && landed) settleMindsResumeCredentialGate(true);
    return landed;
  });
}

/**
 * Drop the stored key, reporting failure rather than raising it.
 *
 * `keychain-service` swallows every keytar error and falls through to its
 * encrypted file, but that file's WRITE is unguarded, so on a machine with no
 * OS secure store a delete can still throw. Both callers below have a second
 * step that matters more than this one, and neither may be skipped by it.
 */
async function forgetStoredKey(scope: string | null): Promise<void> {
  try {
    await deleteMindsApiKey(scope);
  } catch (error) {
    diagnostic("main.minds-credential", "WARNING", "minds_credential_could_not_delete_the_stored_key", '[minds-credential] could not delete the stored key', error);
  }
}

/**
 * Sign-out: forget every MindsHub credential this process can hand over.
 *
 * Both halves are load-bearing. Clearing the sidecar alone would leave the
 * keychain entry behind, and the next sidecar start would push it straight back
 * — a signed-out install quietly running on a credential again. Deleting the
 * keychain entry alone would leave the sidecar holding the value it already has
 * until something else pushed. So a failing delete must not skip the push, which
 * is what `forgetStoredKey` is for.
 */
export async function forgetMindsCredential(revokeToken: string | null = null): Promise<void> {
  const scope = mindsKeyScope();
  pendingSignOuts++;
  try {
    await enqueueCredentialPush(async () => {
      await forgetStoredKey(scope);
      await pushMindsCredentialNow(null, { invalidateCatalog: true, revokeToken });
    });
  } finally {
    pendingSignOuts--;
  }
}
