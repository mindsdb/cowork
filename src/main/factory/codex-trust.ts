/*
 * Whether a Codex go opens the trust step first (codexTrustArgs() in
 * codex-args.ts). Codex keeps a hook's trust in the user's config.toml per
 * event and position, so a definition from another Cowork home, or a Cowork
 * build that changed the definitions, replaces the one the user trusted.
 *
 * Cowork never reads Codex's trust state. It keeps its own marker in the
 * Cowork home its accounts share, `<cowork home>/factory/codex-hook-trust.json`:
 * for each Codex home, by its resolved path, the fingerprint of the
 * definitions the user last trusted (codexHookFingerprint()). A go whose
 * fingerprint differs opens the trust step. Start again after that step
 * records the new one (relaunchAgent() in launcher.ts), so a trust step the
 * user closed without it opens again at the next go, and account A, then B,
 * then A opens it again for A.
 *
 * Each build kind has its own Cowork home, so each keeps its own marker,
 * while all of them share the user's one config.toml. A dev build, then a
 * stable build, then the dev build again skips the trust step on that third
 * go although config.toml now holds the stable build's definitions; Codex's
 * own "Hooks need review" prompt shows there instead.
 *
 * A marker that is missing, unreadable or not this shape counts as empty.
 */

import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { codexLocations } from './permission-reading';

const MARKER_FILE = 'codex-hook-trust.json';
const MARKER_MAX_ENTRIES = 32;

export interface CodexTrustMarker {
  /* Whether the Codex home of `env` last trusted `fingerprint`. */
  trusted(env: Readonly<Record<string, string>>, fingerprint: string): Promise<boolean>;
  /* Records `fingerprint` for the Codex home of `env`. */
  remember(env: Readonly<Record<string, string>>, fingerprint: string): Promise<void>;
}

async function codexHome(env: Readonly<Record<string, string>>, homeDir: string): Promise<string> {
  const home = dirname(codexLocations(env, homeDir).configFile);
  return realpath(home).catch(() => home);
}

async function readMarker(path: string): Promise<Record<string, string>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  } catch {
    return {};
  }
}

export function codexTrustMarker(coworkHome: string, homeDir: string): CodexTrustMarker {
  const path = join(coworkHome, 'factory', MARKER_FILE);
  return {
    async trusted(env, fingerprint) {
      const marker = await readMarker(path);
      return marker[await codexHome(env, homeDir)] === fingerprint;
    },
    async remember(env, fingerprint) {
      const key = await codexHome(env, homeDir);
      const marker = await readMarker(path);
      delete marker[key];
      /* The newest entry goes last; the oldest go once there are too many. */
      const entries = [...Object.entries(marker), [key, fingerprint]].slice(-MARKER_MAX_ENTRIES);
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      const temp = `${path}.${randomUUID()}.tmp`;
      try {
        await writeFile(temp, JSON.stringify(Object.fromEntries(entries)), { flag: 'wx', mode: 0o600 });
        await rename(temp, path);
      } finally {
        await rm(temp, { force: true });
      }
    },
  };
}
