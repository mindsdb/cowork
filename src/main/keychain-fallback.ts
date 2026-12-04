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
function readStore(): Record<string, string> {
  let raw: string | null;
  try {
    throwIfHomeRefused(path.dirname(FALLBACK_FILE));
    raw = readOwnTextFileSync(FALLBACK_FILE);
  } catch (err) {
    if (err instanceof OwnerUnread) throw err;
    if (err instanceof PrivateFolderError && err.refusal === 'mount-table-unread') throw new OwnerUnread(FALLBACK_FILE, { cause: err });
    diagnostic("main.keychain-fallback", "WARNING", "keychain_fallback_could_not_read_fallback_store_treating_as_empty", '[keychain-fallback] could not read fallback store, treating as empty:', err);
    return {};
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

function writeStore(store: Record<string, string>): void {
  throwIfHomeRefused(path.dirname(FALLBACK_FILE));
  fs.mkdirSync(path.dirname(FALLBACK_FILE), { recursive: true });
  writePrivateFileSync(FALLBACK_FILE, JSON.stringify(store));
}

export function getFallbackPassword(service: string, account: string): string | null {
  let store: Record<string, string>;
  try {
    store = readStore();
  } catch (err) {
    if (!(err instanceof OwnerUnread)) throw err;
    return null;
  }
  const value = store[entryKey(service, account)];
  if (value === undefined) return null;
  try {
    return decrypt(value);
  } catch (err) {
    diagnostic("main.keychain-fallback", "WARNING", "keychain_fallback_could_not_decrypt_entry_for", `[keychain-fallback] could not decrypt entry for ${service}:${account}:`, err);
    return null;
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
  let store: Record<string, string>;
  try {
    store = readStore();
  } catch (err) {
    if (!(err instanceof OwnerUnread)) throw err;
    diagnostic("main.keychain-fallback", "WARNING", "keychain_fallback_left_a_store_whose_owner_it_could_not_check", '[keychain-fallback] left the fallback store as it is: Cowork could not check who owns it', err);
    return;
  }
  const key = entryKey(service, account);
  if (!(key in store)) return;
  delete store[key];
  writeStore(store);
}
