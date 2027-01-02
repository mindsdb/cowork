import * as crypto from 'crypto';
import { diagnostic } from '../shared/diagnostics';
import { buildKind } from './cowork-home';
import { devRun } from './dev-run';
import { keychainServiceName } from './channels';
import { openPasswordStore } from './password-store';
import { getFallbackPassword, setFallbackPassword, setFallbackDeleted, deleteFallbackPassword, waitingAccounts, waitingChange } from './keychain-fallback';

// Namespace the keychain service per channel so build kinds on one machine don't
// share OAuth refresh tokens. prod keeps the historical 'cowork-oauth' (existing
// users' entries live there); non-prod kinds get 'cowork-oauth-<kind>', and a
// named dev run 'cowork-oauth-dev-<name>'.
const SERVICE_NAME = keychainServiceName('cowork-oauth', buildKind(), devRun());

function accountKey(engine: string, accountEmail: string): string {
  return `${engine}:${accountEmail}`;
}

// keytar needs a working OS secure-store backend - macOS Keychain, Windows
// Credential Manager, or on Linux a Secret Service provider (gnome-keyring,
// kwalletd) reachable over D-Bus. Any of these can be genuinely absent, most
// commonly on Linux (minimal window managers, headless boxes, containers),
// and keytar throws rather than returning null. These three helpers are the
// single seam every export below goes through, so falling back to an
// encrypted file here (see keychain-fallback.ts) covers refresh tokens and
// the ENG-1241 static credentials/generation marker alike.
//
// On Linux a password store that stays locked, as after a Cancel, still holds
// its older values, so a change it did not take waits in the file, wins on a
// read (settledValue), and goes into the store once a later run opens it.
type PasswordStore = Awaited<ReturnType<typeof openPasswordStore>>;

let settledStore: Promise<PasswordStore> | null = null;

/** The entries the store took a value for this run, so a copy left in a file
 *  that could not be rewritten is the older of the two. */
const storeIsNewer = new Set<string>();

function entry(service: string, account: string): string {
  return JSON.stringify([service, account]);
}

/** The change that waits in the file for the store, if the file holds one. */
function newerInFile(service: string, account: string): string | null | undefined {
  return storeIsNewer.has(entry(service, account)) ? undefined : waitingChange(service, account);
}

/** The open password store. On Linux it first takes the changes that wait for
 *  it, before any other call of the run reaches it. */
async function openStore(): Promise<PasswordStore> {
  if (process.platform !== 'linux') return openPasswordStore();
  settledStore ??= openPasswordStore().then(async (store) => {
    for (const service of [SERVICE_NAME, ACCESS_MODE_SERVICE]) {
      for (const account of waitingAccounts(service)) await settle(store, service, account);
    }
    return store;
  }).catch((err: unknown) => {
    settledStore = null;
    throw err;
  });
  return settledStore;
}

async function settle(store: PasswordStore, service: string, account: string): Promise<void> {
  const waiting = waitingChange(service, account);
  if (waiting === undefined) return;
  try {
    const stored = await store.getPassword(service, account);
    const value = settledValue(service, account, stored, waiting);
    if (value === null) await store.deletePassword(service, account);
    else if (value !== stored) await store.setPassword(service, account, value);
    storeIsNewer.add(entry(service, account));
    deleteFallbackPassword(service, account);
  } catch (err) {
    diagnostic("main.keychain-service", "WARNING", "keychain_service_waiting_change_failed_for", `[keychain-service] could not move the change that waits for ${service} into the password store:`, err);
  }
}

const STRICTEST_FIRST = ['none', 'read', 'write'];

/** What an entry reads as while a change waits in the file. The change is the
 *  newer of the two. Agent code can write the file, though, so a change there
 *  never raises an MCP connection's tool access over the store's, and never
 *  takes back the store's migration marker. A deleted mode starts at read.
 *  The list of pending sign-outs keeps both: a run that couldn't read the
 *  store's list wrote its own from empty. */
function settledValue(service: string, account: string, stored: string | null, waiting: string | null): string | null {
  if (stored === null) return waiting;
  if (service === SERVICE_NAME && account === PENDING_LOGOUT_INDEX) {
    return JSON.stringify([...new Set([...pendingLogoutIds(stored), ...pendingLogoutIds(waiting)])]);
  }
  if (service !== ACCESS_MODE_SERVICE) return waiting;
  if (account.startsWith(MIGRATION_ACCOUNT)) return stored;
  return STRICTEST_FIRST.find((mode) => mode === stored || mode === (waiting ?? 'read')) ?? stored;
}

async function getPassword(service: string, account: string): Promise<string | null> {
  let value: string | null;
  try {
    const keytar = await openStore();
    value = await keytar.getPassword(service, account);
  } catch (err) {
    diagnostic("main.keychain-service", "WARNING", "keychain_service_keytar_getpassword_failed_for_using_file_fallback", `[keychain-service] keytar.getPassword failed for ${service}, using file fallback:`, err);
    return storeIsNewer.has(entry(service, account)) ? null : getFallbackPassword(service, account);
  }
  if (process.platform === 'linux') {
    const waiting = newerInFile(service, account);
    return waiting === undefined ? value : settledValue(service, account, value, waiting);
  }
  // Not found in the real keychain - check the fallback in case this entry
  // was written there during a prior outage (keytar throwing at write time)
  // and the real keychain never received it.
  return value !== null ? value : getFallbackPassword(service, account);
}

async function setPassword(service: string, account: string, value: string): Promise<void> {
  try {
    const keytar = await openStore();
    await keytar.setPassword(service, account, value);
  } catch (err) {
    diagnostic("main.keychain-service", "WARNING", "keychain_service_keytar_setpassword_failed_for_using_file_fallback", `[keychain-service] keytar.setPassword failed for ${service}, using file fallback:`, err);
    setFallbackPassword(service, account, value);
    storeIsNewer.delete(entry(service, account));
    return;
  }
  // Real write succeeded - clear any stale fallback copy so a later
  // real-keychain deletion can never be shadowed by an old fallback value.
  storeIsNewer.add(entry(service, account));
  deleteFallbackPassword(service, account);
}

async function deletePassword(service: string, account: string): Promise<void> {
  try {
    const keytar = await openStore();
    await keytar.deletePassword(service, account);
    storeIsNewer.add(entry(service, account));
  } catch (err) {
    diagnostic("main.keychain-service", "WARNING", "keychain_service_keytar_deletepassword_failed_for", `[keychain-service] keytar.deletePassword failed for ${service}:`, err);
    if (process.platform === 'linux') {
      if (setFallbackDeleted(service, account)) storeIsNewer.delete(entry(service, account));
      return;
    }
  }
  // Always clear the fallback entry too - a prior setPassword may have
  // written there regardless of how this delete's own keytar call went.
  deleteFallbackPassword(service, account);
}

export async function getRefreshToken(engine: string, accountEmail: string): Promise<string | null> {
  return getPassword(SERVICE_NAME, accountKey(engine, accountEmail));
}

export async function setRefreshToken(engine: string, accountEmail: string, token: string): Promise<void> {
  await setPassword(SERVICE_NAME, accountKey(engine, accountEmail), token);
}

export async function deleteRefreshToken(engine: string, accountEmail: string): Promise<void> {
  await deletePassword(SERVICE_NAME, accountKey(engine, accountEmail));
}

// An MCP connection's read/write/none tool access, held here so cell code
// cannot raise it by editing the vault file. A service of its own, keyed by the
// store root the server runs on (each Cowork account and organization has its
// own vault, and may name a connection the same) and the connection name.
const ACCESS_MODE_SERVICE = keychainServiceName('cowork-mcp-access-mode', buildKind(), devRun());

// A hash, so the account name is short and holds no path characters.
export function storeScope(storeRoot: string): string {
  return crypto.createHash('sha256').update(storeRoot).digest('hex').slice(0, 32);
}

function accessModeAccount(storeRoot: string, engine: string, name: string): string {
  return `${storeScope(storeRoot)}|${engine}:${name}`;
}

export async function getMcpAccessMode(storeRoot: string, engine: string, name: string): Promise<string | null> {
  return getPassword(ACCESS_MODE_SERVICE, accessModeAccount(storeRoot, engine, name));
}

export async function setMcpAccessMode(storeRoot: string, engine: string, name: string, mode: string): Promise<void> {
  await setPassword(ACCESS_MODE_SERVICE, accessModeAccount(storeRoot, engine, name), mode);
}

export async function deleteMcpAccessMode(storeRoot: string, engine: string, name: string): Promise<void> {
  await deletePassword(ACCESS_MODE_SERVICE, accessModeAccount(storeRoot, engine, name));
}

/** Whether the store may hold a mode this run can't read: on Linux, a store
 *  that gives no answer, with no change for this connection in the file. */
export async function isMcpAccessModeUnread(storeRoot: string, engine: string, name: string): Promise<boolean> {
  const account = accessModeAccount(storeRoot, engine, name);
  if (process.platform !== 'linux' || newerInFile(ACCESS_MODE_SERVICE, account) !== undefined) return false;
  try {
    await (await openStore()).getPassword(ACCESS_MODE_SERVICE, account);
    return false;
  } catch {
    return true;
  }
}

/** Takes back a mode set while the store's own could not be read. It waits in
 *  the file, so the store's stays as it was. One the store took is deleted. */
export async function undoMcpAccessMode(storeRoot: string, engine: string, name: string): Promise<void> {
  const account = accessModeAccount(storeRoot, engine, name);
  if (newerInFile(ACCESS_MODE_SERVICE, account) === undefined) await deletePassword(ACCESS_MODE_SERVICE, account);
  else deleteFallbackPassword(ACCESS_MODE_SERVICE, account);
}

// Set once every MCP connection of a store has its mode in the keychain. From
// then on that store's vault-file mode is never read: cell code can write it.
const MIGRATION_ACCOUNT = '__migration_done__|';

function migrationAccount(storeRoot: string): string {
  return `${MIGRATION_ACCOUNT}${storeScope(storeRoot)}`;
}

export async function isMcpAccessModeMigrated(storeRoot: string): Promise<boolean> {
  return (await getPassword(ACCESS_MODE_SERVICE, migrationAccount(storeRoot))) !== null;
}

export async function markMcpAccessModeMigrated(storeRoot: string): Promise<void> {
  await setPassword(ACCESS_MODE_SERVICE, migrationAccount(storeRoot), '1');
}

// ENG-1241: the 15 static OAuth client id/secret values that used to ship in
// a world-readable server-credentials.json inside the app bundle now live
// here too, alongside per-connector refresh tokens — same service, disjoint
// account-key shape (the credential's own name, e.g. GITHUB_CLIENT_SECRET,
// vs. the `engine:accountEmail` shape above), so the two can never collide.
// See credential-provisioning.ts for the provisioning/rotation logic that
// calls these.
// deepcode ignore HardcodedNonCryptoSecret: '__generation__' is a public keychain account-key identifier (the keytar entry's *name*), not a secret value — the actual secrets live in the OS secure store, never in source. See credential-provisioning.ts.
const GENERATION_ACCOUNT_KEY = '__generation__'; // reserved — never a valid
// credential name (those are always uppercase env-var-style), so this can
// never collide with a real entry.

export async function getStaticCredential(name: string): Promise<string | null> {
  return getPassword(SERVICE_NAME, name);
}

export async function setStaticCredential(name: string, value: string): Promise<void> {
  await setPassword(SERVICE_NAME, name, value);
}

export async function getGenerationMarker(): Promise<string | null> {
  return getPassword(SERVICE_NAME, GENERATION_ACCOUNT_KEY);
}

export async function setGenerationMarker(generation: string): Promise<void> {
  await setPassword(SERVICE_NAME, GENERATION_ACCOUNT_KEY, generation);
}

// A MindsHub API key the user supplied by hand, instead of running on their
// session credential. It lives here rather than in `.env` or the sidecar's
// settings table so that choosing BYOK does not put a long-lived bearer back on
// disk — main reads it from here and pushes it to the sidecar at runtime, the
// same hand-over the session credential uses (see minds-credential.ts).
//
// Reserved account-key shape, following GENERATION_ACCOUNT_KEY above: a static
// credential's name is always uppercase env-var-style and a connector entry
// always carries an `engine:accountEmail` colon, so this collides with neither.
//
// Named for what it is — the keytar *account* under this service — rather than
// for what it stores. An earlier spelling put `API_KEY` in the identifier and
// `api_key` in the literal, which read as a hardcoded credential to both a
// scanner and a person, and it was inaccurate besides: no key is in this file.
const MINDS_ACCOUNT = '__minds__';

// A DIFFERENT account switched into on the same machine, once `resolveAccountRoot`
// (account-data.ts) has moved it onto its own data root. Distinct prefix, so it
// can never collide with `MINDS_ACCOUNT`, `GENERATION_ACCOUNT_KEY`, or a
// connector's `engine:accountEmail` shape (no connector engine is named `minds`).
function mindsScopedAccountKey(rootScope: string): string {
  return `minds-account:${rootScope}`;
}

/**
 * `rootScope` is `resolveAccountRoot`'s result: `null` for the account that
 * owns the shared default root (the recorded incumbent, or whoever claimed it
 * first), which keeps reading/writing `MINDS_ACCOUNT` exactly as before this
 * key existed on more than one account. Any other, non-null scope is a
 * genuinely different account partitioned onto its own root, and gets its own
 * entry — so it can never read a key that belongs to somebody else's session.
 */
export async function getMindsApiKey(rootScope: string | null): Promise<string | null> {
  return getPassword(SERVICE_NAME, rootScope ? mindsScopedAccountKey(rootScope) : MINDS_ACCOUNT);
}

export async function setMindsApiKey(rootScope: string | null, value: string): Promise<void> {
  await setPassword(SERVICE_NAME, rootScope ? mindsScopedAccountKey(rootScope) : MINDS_ACCOUNT, value);
}

export async function deleteMindsApiKey(rootScope: string | null): Promise<void> {
  await deletePassword(SERVICE_NAME, rootScope ? mindsScopedAccountKey(rootScope) : MINDS_ACCOUNT);
}

// Refresh tokens of signed-out sessions that Keycloak has not yet confirmed
// ended (see pending-logout.ts). Each token sits under its own account, named
// by a hash of the token so a single entry stays under the Windows size limit;
// a small index entry lists them. The `pending-logout:` prefix collides with
// no other account shape in this service.
const PENDING_LOGOUT_INDEX = 'pending-logout:index';

function pendingLogoutId(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex').slice(0, 16);
}

function pendingLogoutIds(index: string | null): string[] {
  try {
    const ids = JSON.parse(index ?? '[]');
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

async function readPendingLogoutIndex(): Promise<string[]> {
  return pendingLogoutIds(await getPassword(SERVICE_NAME, PENDING_LOGOUT_INDEX));
}

export async function listPendingLogouts(): Promise<string[]> {
  const tokens: string[] = [];
  for (const id of await readPendingLogoutIndex()) {
    const token = await getPassword(SERVICE_NAME, `pending-logout:${id}`);
    if (token) tokens.push(token);
  }
  return tokens;
}

// Add and remove both rewrite the index, so they run one at a time.
let pendingLogoutTail: Promise<void> = Promise.resolve();

function enqueuePendingLogout(step: () => Promise<void>): Promise<void> {
  const queued = pendingLogoutTail.then(step);
  pendingLogoutTail = queued.then(() => undefined, () => undefined);
  return queued;
}

export function addPendingLogout(token: string): Promise<void> {
  return enqueuePendingLogout(async () => {
    const id = pendingLogoutId(token);
    // Token first, index last: a crash in between leaves an orphan entry, never
    // an index entry with nothing behind it.
    await setPassword(SERVICE_NAME, `pending-logout:${id}`, token);
    const ids = await readPendingLogoutIndex();
    if (!ids.includes(id)) await setPassword(SERVICE_NAME, PENDING_LOGOUT_INDEX, JSON.stringify([...ids, id]));
  });
}

export function removePendingLogout(token: string): Promise<void> {
  return enqueuePendingLogout(async () => {
    const id = pendingLogoutId(token);
    const ids = await readPendingLogoutIndex();
    await setPassword(SERVICE_NAME, PENDING_LOGOUT_INDEX, JSON.stringify(ids.filter((other) => other !== id)));
    await deletePassword(SERVICE_NAME, `pending-logout:${id}`);
  });
}
