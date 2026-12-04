// Per-install owner secret, the file half. Persisted under ~/.cowork
// (per-OS-user by filesystem perms), and the root of the owner token the
// server is stamped with and echoes back at /health, so the app can tell its
// own server from a foreign one (server-process.ts).
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { OwnerUnread, readOwnTextFileSync, throwIfFileRefused, writePrivateFileSync } from './private-files';

/**
 * The owner secret `home` holds, or a new one, which is then persisted there.
 *
 * Owner-only perms (0700 dir / 0600 file): the secret decides which servers
 * count as ours. macOS home dirs are commonly traversable, so a readable
 * secret would let another OS user pass their server off as ours, or have ours
 * routed around as foreign. A secret another account wrote while an older
 * build left the home open would do the same, so one that is not the user's,
 * or a link to one, reads as none (`readOwnTextFileSync`) and is replaced. The
 * new secret goes to a new 0600 file renamed over the name
 * (`writePrivateFileSync`), so it never lands in a file another account made
 * there or holds a second name to. A secret whose owner Cowork could not
 * check (`OwnerUnread`), as where Windows could not report it or the Linux
 * mount table could not be read, may be the user's own, so it stays as it
 * is, and the new secret is this process's alone. Persistence is best-effort: the caller keeps the
 * secret for the process either way.
 */
export function readOrCreateServerOwnerSecret(home: string): string {
  const secretPath = path.join(home, '.server_owner');
  let persist = true;
  try {
    const existing = readOwnTextFileSync(secretPath)?.trim();
    if (existing) return existing;
  } catch (err) {
    // Anything but OwnerUnread falls through to (re)create it.
    if (err instanceof OwnerUnread) persist = false;
  }
  const secret = crypto.randomBytes(16).toString('hex');
  if (!persist) return secret;
  try {
    // Before the home is made, which would look it up in a refused one, as another account's FUSE mount.
    throwIfFileRefused(secretPath);
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    writePrivateFileSync(secretPath, secret + '\n');
  } catch {
    // best-effort persistence; the secret stays stable for this process at least
  }
  return secret;
}
