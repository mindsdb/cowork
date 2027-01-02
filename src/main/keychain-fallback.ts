import { diagnostic } from '../shared/diagnostics';
// Fallback store for keychain-service.ts, used only when keytar itself
// throws - most commonly on Linux desktops/distros that don't ship or
// auto-start a Secret Service provider (gnome-keyring, kwalletd) reachable
// over D-Bus: minimal window managers, headless boxes, containers. macOS
// Keychain and Windows Credential Manager are always present, so this path
// is not expected to matter there.
//
// Same risk profile already accepted for the MindsHub login token in
// token-store.ts (ENG-761): the derived key is NOT real cryptographic
// protection - the file's 0600 permission bit is. Silent by design, same as
// that precedent (a console.warn, not a user-facing notice); a follow-up
// tracks surfacing degraded-mode status in the UI.
//
// Single JSON file rather than one file per entry: keychain-service.ts's
// callers already treat their keys as one small, related set (per-connector
// refresh tokens, plus the 15 static ENG-1241 credentials + a generation
// marker), so one file avoids directory/many-file edge cases for a store
// this small.
//
// An entry of null is a delete the password store did not take: on Linux the
// store still holds the value, so the delete waits here with the writes
// (waitingChange).
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { app } from 'electron';
import { coworkHome } from './cowork-home';
import { OwnerUnread, PrivateFolderError, readOwnTextFileSync, throwIfHomeRefused, writePrivateFileSync } from './private-files';

const FALLBACK_FILE = path.join(coworkHome(), 'keychain-fallback.json');

// JSON-encode the pair rather than joining on a separator, so no choice of
// separator character has to be proven absent from every service/account
// value that will ever exist.
function entryKey(service: string, account: string): string {
  return JSON.stringify([service, account]);
}

function deriveKey(): Buffer {
  const seed = `mindshub-cowork-keychain-fallback:${app.getPath('userData')}`;
  return crypto.createHash('sha256').update(seed).digest();
}

function encrypt(plaintext: string): string {
  const key = deriveKey();
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, encrypted]).toString('base64');
}

function decrypt(value: string): string {
  const data = Buffer.from(value, 'base64');
  const key = deriveKey();
  const iv = data.subarray(0, 16);
  const encrypted = data.subarray(16);
  const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}

type Store = Record<string, string | null>;

/* A store another account wrote while an older build left the home open, or a
 * link to one, reads as empty (`readOwnTextFileSync`), and the next write
 * replaces it with a file of the user's own (`writePrivateFileSync`), so no
 * secret ever lands in a file another account made or holds a second name to.
 * One whose owner Cowork could not check may be the user's own, so this
 * throws `OwnerUnread` for it: a read finds no entry there, and no write
 * replaces the entries it holds. That is one whose owner Windows could not
 * report, and, on Linux, one in a home whose check, or whose reader's check,
 * could not read the mount table (`mount-table-unread`), since a write a
 * moment later may read it again and pass. In a home that is refused, as one
 * that is another account's FUSE mount, whose daemon serves whatever file it
 * likes and gets whatever is written there (`throwIfHomeRefused`), the store
 * reads as empty and every write throws. */
function readStore(): Store {
  let raw: string | null;
  try {
    throwIfHomeRefused(path.dirname(FALLBACK_FILE));
    raw = readOwnTextFileSync(FALLBACK_FILE);
  } catch (err) {
    if (err instanceof PrivateFolderError && err.refusal === 'mount-table-unread') throw new OwnerUnread(FALLBACK_FILE, { cause: err });
    throw err;
  }
  if (raw === null) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (err) {
    diagnostic("main.keychain-fallback", "WARNING", "keychain_fallback_fallback_store_is_not_valid_json_treating_as_empty", '[keychain-fallback] fallback store is not valid JSON, treating as empty:', err);
    return {};
  }
}

function writeStore(store: Store): void {
  throwIfHomeRefused(path.dirname(FALLBACK_FILE));
  fs.mkdirSync(path.dirname(FALLBACK_FILE), { recursive: true, mode: 0o700 });
  writePrivateFileSync(FALLBACK_FILE, JSON.stringify(store));
}

/** The write or delete the password store did not take: its value, null for a
 *  delete, or undefined when none waits or it can't be read. */
export function waitingChange(service: string, account: string): string | null | undefined {
  let store: Store;
  try {
    store = readStore();
  } catch {
    return undefined;
  }
  const value = store[entryKey(service, account)];
  if (value === undefined || value === null) return value;
  try {
    return decrypt(value);
  } catch (err) {
    diagnostic("main.keychain-fallback", "WARNING", "keychain_fallback_could_not_decrypt_entry_for", `[keychain-fallback] could not decrypt entry for ${service}:${account}:`, err);
    return undefined;
  }
}

export function getFallbackPassword(service: string, account: string): string | null {
  return waitingChange(service, account) ?? null;
}

/** The accounts of a service that have a change waiting; none in a store that
 *  can't be read, so such a store never keeps the password store shut. */
export function waitingAccounts(service: string): string[] {
  const prefix = JSON.stringify([service]).slice(0, -1) + ',';
  let store: Store;
  try {
    store = readStore();
  } catch {
    return [];
  }
  return Object.keys(store).filter((key) => key.startsWith(prefix)).flatMap((key) => {
    try {
      const account: unknown = JSON.parse(key)[1];
      return typeof account === 'string' ? [account] : [];
    } catch {
      return []; // not a key this file wrote
    }
  });
}

/** Records a delete the password store did not take. A home that takes no
 *  write keeps no record, and the caller's delete still goes on: false. */
export function setFallbackDeleted(service: string, account: string): boolean {
  try {
    const store = readStore();
    store[entryKey(service, account)] = null;
    writeStore(store);
    return true;
  } catch (err) {
    diagnostic("main.keychain-fallback", "WARNING", "keychain_fallback_could_not_record_a_delete", '[keychain-fallback] could not record a delete the password store did not take:', err);
    return false;
  }
}

export function setFallbackPassword(service: string, account: string, value: string): void {
  const store = readStore();
  store[entryKey(service, account)] = encrypt(value);
  writeStore(store);
}

/* A store whose owner Cowork could not check (`readStore`) is left as it is,
 * as one that holds no such entry is. */
export function deleteFallbackPassword(service: string, account: string): void {
  let store: Store;
  try {
    store = readStore();
  } catch (err) {
    diagnostic("main.keychain-fallback", "WARNING", "keychain_fallback_left_a_store_whose_owner_it_could_not_check", '[keychain-fallback] left the fallback store as it is because Cowork could not read it', err);
    return;
  }
  const key = entryKey(service, account);
  if (!(key in store)) return;
  delete store[key];
  writeStore(store);
}
