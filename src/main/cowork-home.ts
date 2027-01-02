import { diagnostic } from '../shared/diagnostics';
// Single source of truth for the global Cowork config home.
//
// History: the desktop app, cowork-server, and the agent used to scatter
// global config across `~/.anton` (the `.env` credentials + a state.json)
// AND `~/.cowork` (db, projects, files, …). Everything but the `.env` and
// state.json already lived under `~/.cowork`, so we consolidate the
// stragglers here and migrate them on first run. Per-project agent data
// stays workspace-relative (`<project>/.anton/…`) and is unrelated.

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { app } from 'electron';
import { updateEnvFile } from './dotenv-update';
import { accountDataHome, readActiveAccount, type ActiveAccount } from './account-data';
import { BUILD_KINDS, CHANNELS, normalizeBuildKind, type BuildKind } from './channels';
import { HOME_PASS_WAIT_LIMIT_MS, holdForHomePass } from './home-pass-gate';
import {
  ChangedWhileChecked,
  CheckIncomplete,
  OwnerUnread,
  PrivateFolderError,
  createPrivateAccountRoot,
  cutForeignHardLinksOnce,
  homePassIsDone,
  holdUiCache,
  recordRefusedHome,
  pinAccountRoots,
  pinPrivateDir,
  publishStagedFile,
  readOwnFile,
  readOwnTextFileSync,
  recordForeignEntries,
  refusalOfFileAt,
  refusalOfFolderTree,
  othersFuseStartRefusal,
  refusalOfHome,
  removeTreeOnParentMount,
  restrictHomeOutsideProfile,
  tightenHomeOnce,
  tightenLegacyHome,
  type OwnFileRead,
  type PlatformOption,
  type StartRefused,
  type TightenedLegacyHome,
} from './private-files';

/* The legacy `~/.anton`, which the migration imports from and the start gate guards. */
const legacyAntonHome = () => path.join(os.homedir(), '.anton');

export type { BuildKind };

// Build-kind isolation: dev/preview/stable builds each get their own config home
// (~/.cowork-<kind>) so switching builds never shares state — the desktop app
// writes everything (tokens, .env, state.json) under coworkHome() and hands the
// server the same path via COWORK_HOME. Critically this isolates the SQLite DB:
// an older build reopening a DB a newer build advanced fails on the unrecognized
// Alembic migration (ENG-324). Only prod uses ~/.cowork. The kind→home/API/branch
// mapping lives in channels.ts; this module only resolves WHICH kind we are.
//
// Build kind resolves (first match wins):
//   1. COWORK_BUILD_KIND env var (manual override)
//   2. Unpackaged Electron (npm run dev) → "dev"
//   3. build-config.json bundled in app resources (CI writes it pre-build)
//   4. Packaged, no override, no config → "prod" (a legacy release)
//
// Fail-closed: only a genuinely ABSENT signal degrades to prod; a present-but-
// broken config (unreadable / invalid JSON / no buildKind) or unrecognized kind
// THROWS — pointing a non-prod build at the prod home on a typo is the hazard.

let _buildKind: BuildKind | undefined;

// The build kind, resolved once and cached (it is fixed for the process, and
// coworkHome() is called on many hot paths).
export function buildKind(): BuildKind {
  if (_buildKind) return _buildKind;
  _buildKind = resolveBuildKind();
  return _buildKind;
}

function resolveBuildKind(): BuildKind {
  // A blank override (empty or whitespace-only — e.g. a CI templating slip
  // emitting `COWORK_BUILD_KIND=""`) is treated as ABSENT: it falls through to
  // config resolution rather than short-circuiting to prod. Only a non-blank
  // value is a real override, which normalizeBuildKind accepts or THROWS on.
  const envKind = process.env.COWORK_BUILD_KIND;
  if (envKind && envKind.trim() !== '') {
    return normalizeBuildKind(envKind, 'COWORK_BUILD_KIND');
  }
  // `app?.` (not `app.`): outside the Electron main process (tests, tooling)
  // `app` is undefined — treat as unpackaged/dev. In prod `app` is always set.
  if (!app?.isPackaged) return 'dev';
  // Absent config → prod (legacy release); present-but-broken or unrecognized
  // throws (readBuildConfigKind / normalizeBuildKind). See the module header.
  const configured = readBuildConfigKind();
  if (configured === undefined) return 'prod';
  return normalizeBuildKind(configured, 'build-config.json');
}

// Read `buildKind` from the bundled build-config.json. No file (ENOENT) →
// undefined (a legacy release; the caller maps it to prod); present but
// unreadable / invalid JSON / missing buildKind → THROW (a mispackaged build
// fails closed). Only distinguishes "no config" from "broken config"; recognized-
// kind validation is the caller's (normalizeBuildKind).
export function readBuildConfigKind(): string | undefined {
  const configPath = path.join(process.resourcesPath || '', 'build-config.json');
  let raw: string;
  try {
    raw = fs.readFileSync(configPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Error(
      `[cowork-home] build-config.json is present but unreadable ` +
        `(${(err as NodeJS.ErrnoException).code ?? 'unknown'}); refusing to fall back to prod.`,
      { cause: err },
    );
  }
  let config: { buildKind?: unknown } | null;
  try {
    config = JSON.parse(raw);
  } catch {
    throw new Error(
      '[cowork-home] build-config.json is present but not valid JSON; refusing to fall back to prod.',
    );
  }
  const kind = config?.buildKind;
  if (kind === undefined || kind === null || String(kind).trim() === '') {
    throw new Error(
      '[cowork-home] build-config.json is present but declares no buildKind; refusing to fall back to prod.',
    );
  }
  return String(kind);
}

/** Strict build-kind resolver for safety gates (e.g. OTA enablement). Unlike
 *  buildKind(), a missing / malformed / unrecognized packaged config resolves to
 *  `null` ("unknown") instead of prod, so a mispackaged build can never opt into
 *  production-only behavior. */
export function buildKindStrict(): BuildKind | null {
  const strict = (raw: string): BuildKind | null => {
    const kind = raw.trim().toLowerCase();
    return (BUILD_KINDS as readonly string[]).includes(kind) ? (kind as BuildKind) : null;
  };
  // Same blank-is-absent handling as resolveBuildKind: a whitespace-only override
  // falls through rather than being treated as an (unrecognized → null) value.
  const envKind = process.env.COWORK_BUILD_KIND;
  if (envKind && envKind.trim() !== '') return strict(envKind);
  if (!app?.isPackaged) return 'dev';
  // Reuse the one config reader so parsing can't drift between the two resolvers;
  // strict never throws or defaults to prod — broken (throws) or absent both → null.
  try {
    const configured = readBuildConfigKind();
    return configured === undefined ? null : strict(configured);
  } catch {
    return null;
  }
}

/* Local desktop QA needs the same isolation guarantees as packaged channels,
 * without writing into a developer's real ~/.cowork-dev. Keep this override
 * deliberately unavailable to packaged applications and require an absolute
 * path so a changed working directory can never redirect credentials/state. */
function developmentHomeOverride(): string | null {
  if (app?.isPackaged) return null;
  const override = process.env.COWORK_DEV_HOME?.trim();
  if (!override) return null;
  if (!path.isAbsolute(override)) {
    throw new Error('[cowork-home] COWORK_DEV_HOME must be an absolute path.');
  }
  return path.normalize(override);
}

export function coworkHome(): string {
  return developmentHomeOverride() ?? path.join(os.homedir(), CHANNELS[buildKind()].homeDirName);
}

/**
 * Every Cowork home on this computer that the boot pin covers.
 *
 * With the development override set, only that folder, so a dev or test run
 * never touches the real homes. Otherwise each channel's home that exists,
 * named from the channel table and never found by a glob, so a folder such as
 * `~/.cowork-poc-x` that merely looks like a home is left alone. A home the
 * pin refuses before any lookup of it (`refusalOfHome`), as one at or below
 * the top of another account's FUSE mount on Linux, is kept without the
 * lookup that tells whether it exists, which that account's daemon would
 * answer as it likes, or never: its pin then refuses it.
 */
function privateHomePaths({ platform = process.platform }: PlatformOption): string[] {
  const override = developmentHomeOverride();
  if (override) return [override];
  return BUILD_KINDS.map((kind) => path.join(os.homedir(), CHANNELS[kind].homeDirName)).filter((home) =>
    refusalOfHome(home, { platform }) !== null || fs.existsSync(home),
  );
}

/**
 * The start gate's refusal of Cowork's start, or null (`othersFuseStartRefusal`
 * in private-files.ts): on Linux, the top of a FUSE mount another account made
 * sits at, above or inside a Cowork home, one of its account roots or
 * organization roots, wherever a link at `accounts`, at `orgs` or at a root's
 * own name puts that root, or `~/.anton`, or the mount table can't be read.
 * It guards every channel's home by name, there or not, so it looks up none
 * to ask, or only the development override, as the boot pin does
 * (`privateHomePaths`), and `~/.anton`. Boot asks it before anything else
 * touches those folders (`passStartGate` in start-gate.ts). Off Linux, null.
 */
export function startGateRefusal(options: PlatformOption = {}): StartRefused | null {
  const override = developmentHomeOverride();
  const homes = override ? [override] : BUILD_KINDS.map((kind) => path.join(os.homedir(), CHANNELS[kind].homeDirName));
  return othersFuseStartRefusal({ homes, others: [legacyAntonHome()] }, options);
}

/**
 * Pin each Cowork home and each of its account roots to 0700, and return the
 * homes it pinned. Synchronous, and run at boot before any sidecar can start:
 * this pin is what keeps other accounts out. A failed home is refused and
 * the other homes still get their pass. The active account root is pinned
 * separately before boot consumers or the sidecar may use it.
 */
export function pinPrivateHomes(options: PlatformOption = {}): string[] {
  const pinned: string[] = [];
  let homes: string[];
  try {
    homes = privateHomePaths(options);
  } catch (err) {
    diagnostic("main.cowork-home", "WARNING", "cowork_home_could_not_list_the_homes_to_pin", '[cowork-home] could not list the homes to pin', err);
    return pinned;
  }
  for (const home of homes) {
    try {
      pinPrivateDir(home, options);
    } catch (err) {
      recordRefusedHome(home, err instanceof PrivateFolderError ? err : new PrivateFolderError('unlistable', home, { cause: err }));
      diagnostic("main.cowork-home", "WARNING", "cowork_home_could_not_pin_a_home_to_its_owner", '[cowork-home] could not pin a home to its owner', err);
      continue;
    }
    pinned.push(home);
    try {
      pinAccountRoots(home, options);
    } catch (err) {
      diagnostic("main.cowork-home", "WARNING", "cowork_home_could_not_list_private_account_roots", '[cowork-home] could not pin account roots', err);
    }
  }
  return pinned;
}

/**
 * Run the one-time pass that strips group and other bits from every entry of
 * each home `pinPrivateHomes` pinned, and finds each entry another account
 * owns there. One home at a time. Never rejects, so the boot step can start it
 * without awaiting it: a failure in one home is logged, the next home still
 * runs, and the pass runs again next launch. A home whose pass found entries
 * another account owns has them recorded (`recordForeignEntries`), so the
 * sidecar's start refuses the home, naming those entries, while its pins, and
 * so sign-in and settings writes, go on. The record keeps all the pass's
 * refusal says, the folder to make included (`OncePassResult`'s `missing`).
 */
export async function tightenPrivateHomes(homes: readonly string[], options: PlatformOption = {}): Promise<void> {
  for (const home of homes) {
    try {
      const result = await tightenHomeOnce(home, options);
      if (result.kind === 'tightened') {
        diagnostic("main.cowork-home", "INFO", "cowork_home_tightened_the_modes_in_a_home", '[cowork-home] tightened the modes in a home', { count: result.changed });
      }
      if (result.kind === 'refused') {
        const refusal = new PrivateFolderError(result.refusal, result.entry, result.missing === undefined ? { named: result.named } : { named: result.named, missing: result.missing });
        recordForeignEntries(home, refusal);
        diagnostic("main.cowork-home", "WARNING", "cowork_home_refused_a_home_its_pass_could_not_clear", '[cowork-home] refused a home whose one-time pass found entries another account owns', refusal);
      }
    } catch (err) {
      diagnostic("main.cowork-home", "WARNING", "cowork_home_could_not_tighten_the_modes_in_a_home", '[cowork-home] could not tighten the modes in a home', err);
    }
  }
}

/* The home this build's sidecar uses, among `homes`, or undefined. */
function currentHomeAmong(homes: readonly string[]): string | undefined {
  try {
    const current = coworkHome();
    return homes.find((home) => home === current);
  } catch {
    return undefined;
  }
}

/* How long boot waits for the owner-only list of the homes outside the profile.
 * A later boot only reads the list back, in a second or two. The first apply
 * rewrites every entry below a home, which can take minutes on a large one. */
const BOOT_WAIT_FOR_HOME_LISTS_MS = 10_000;

/* On Windows, the owner-only list for each home whose real path is outside the
 * profile, one home at a time, with how long they took. Never rejects. */
async function restrictHomesOutsideProfile(homes: readonly string[], options: PlatformOption & { profile?: string }): Promise<void> {
  const started = Date.now();
  for (const home of homes) {
    try {
      await restrictHomeOutsideProfile(home, options);
    } catch (err) {
      // Failures resolving the real path can precede the ACL check itself.
      if (!(err instanceof PrivateFolderError && err.refusal === 'another-owner-in-home') && !refusalOfHome(home, options)) {
        recordRefusedHome(home, err instanceof PrivateFolderError ? err : new PrivateFolderError('access-list', home, { cause: err }));
      }
      diagnostic("main.cowork-home", "WARNING", "cowork_home_could_not_restrict_a_home_outside_the_profile", '[cowork-home] could not restrict a home outside the profile to its owner', err);
    }
  }
  if ((options.platform ?? process.platform) === 'win32') {
    diagnostic("main.cowork-home", "INFO", "cowork_home_checked_the_access_lists_of_the_homes_outside_the_profile", '[cowork-home] checked the access lists of the homes outside the profile', { ms: Date.now() - started });
  }
}

/**
 * The boot step that makes every Cowork home private. It resolves once each
 * home and account root is pinned, and on Windows once a home whose real path
 * is outside the profile has the owner-only list, so the caller awaits it
 * before any sidecar can start. A timeout of the active Windows check
 * refuses boot. Other failures are recorded for the next pin.
 *
 * Boot waits for the active home, and at most `BOOT_WAIT_FOR_HOME_LISTS_MS`
 * for the remaining lists. That apply keeps running,
 * and so does the walk of the home that follows it (`walkHomeOnWindows` in
 * private-files.ts); an apply or a walk cut short runs again next launch.
 * Until the walk has checked the home, a file there is read only once its own
 * owner read accepts it (`readOwnFileSync`). Where Windows won't run the owner
 * read at all, as where AppLocker blocks PowerShell, such a home gets no list
 * and no walk, and is used as it is, after one warning
 * (`restrictHomeOutsideProfile`). On Windows the sidecar's start,
 * the install check and the OTA UI cache wait for those lists and walks, for
 * at most three minutes (`HOME_PASS_WAIT_LIMIT_MS` in home-pass-gate.ts),
 * since the walk refuses a home that holds what another account left there,
 * and removes the UI cache and, when another account could write it, the
 * home's `uv` an older build left open (`untilHomePassFinishes`); a later
 * launch, whose lists are already on, finds them done within the boot wait.
 * The current home's list and walk run first, and the start and the install
 * check then wait for its walk's verdict on `uv`, for at most three minutes
 * more (`toolEnvironmentRefusal` in private-files.ts).
 *
 * The one-time passes are slow, so they run after it resolves, one after
 * another: the pass of the home this build uses first, then each other home's
 * (`tightenPrivateHomes`), then the hard-link cut of the legacy folder
 * `migrateLegacyHome` tightened, if any. Neither rejects. On macOS and Linux,
 * on a launch whose current home holds no pass marker (`homePassIsDone`), the
 * sidecar's start, the install check and the OTA UI cache wait for that home's
 * pass (`untilHomePassFinishes`), which refuses the home when another account
 * left an entry there, and removes the OTA UI cache in the home, and the
 * home's `uv` when another account could write it, for at most three minutes;
 * the start then also waits for the verdict on that `uv`
 * (`toolEnvironmentRefusal` in private-files.ts). A later launch
 * holds nothing there. `profile` is an option only so tests can name one.
 */
export async function makeHomesPrivateAtBoot(
  legacyFolder: string | null,
  options: PlatformOption & { profile?: string } = {},
): Promise<void> {
  const homes = pinPrivateHomes(options);
  const current = currentHomeAmong(homes);
  const onWindows = (options.platform ?? process.platform) === 'win32';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      diagnostic("main.cowork-home", "WARNING", "cowork_home_still_checking_access_lists", '[cowork-home] still checking access lists outside the profile');
      resolve();
    }, BOOT_WAIT_FOR_HOME_LISTS_MS);
  });
  // A slow check of a different channel can continue in the background.
  // The active home must be checked before *any* credential or metadata IO.
  const active = current === undefined ? Promise.resolve() : restrictHomesOutsideProfile([current], options);
  const listed = active.then(() => {
    const rest = homes.filter((home) => home !== current);
    if (rest.length) return restrictHomesOutsideProfile(rest, options);
  });
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let timeout: Error | undefined;
  const activeWait = [active];
  if (onWindows && current !== undefined) {
    // Register before the sidecar wait's timer so the refusal takes effect
    // before any waiter can resume. Late completion cannot lift the refusal.
    activeWait.push(new Promise<void>((resolve) => {
      deadline = setTimeout(() => {
        timeout = new Error('Windows took more than three minutes to check access to your Cowork folder. Make sure the drive is available and restart Cowork.');
        recordRefusedHome(current, new PrivateFolderError('access-list', current, { cause: timeout }));
        resolve();
      }, HOME_PASS_WAIT_LIMIT_MS);
    }));
  }
  if (onWindows) holdForHomePass(listed);
  try {
    await Promise.race([listed, waited]);
    await Promise.race(activeWait);
    if (timeout) throw timeout;
  } finally {
    clearTimeout(timer);
    clearTimeout(deadline);
  }
  const firstLaunch = current !== undefined && !(await homePassIsDone(current, options));
  if (current !== undefined && firstLaunch) holdUiCache(current);
  const currentPass = current === undefined ? Promise.resolve() : tightenPrivateHomes([current], options);
  if (!onWindows && firstLaunch) holdForHomePass(currentPass);
  void currentPass
    .then(() => tightenPrivateHomes(homes.filter((home) => home !== current), options))
    .then(async () => {
      if (legacyFolder !== null) await cutForeignHardLinksOnce(legacyFolder, options);
    });
}

/**
 * The Electron data folder for an unpackaged run with its own Cowork home
 * (COWORK_DEV_HOME): `<home>/electron`, so the single-instance lock, which
 * Electron keys on that folder, is that home's alone and a second checkout
 * with its own home runs beside the first. Null otherwise, and when the
 * command line already names a folder (--user-data-dir).
 */
export function devUserDataDir(hasUserDataSwitch: boolean): string | null {
  if (app?.isPackaged || hasUserDataSwitch) return null;
  if (!process.env.COWORK_DEV_HOME?.trim()) return null;
  return path.join(coworkHome(), 'electron');
}

/**
 * The data root for the account currently signed in: `coworkHome()` itself for
 * the account that owns it, a subtree otherwise.
 *
 * `coworkHome()` stays the SHARED root and keeps everything that answers "who is
 * signed in" — the refresh token, the account record, the ownership claim, the
 * server process record — because those cannot be per-account without a bootstrap
 * cycle. Everything an account OWNS hangs off this instead.
 */
export function accountDataRoot(active?: ActiveAccount): string {
  const shared = coworkHome();
  return accountDataHome(shared, active ?? readActiveAccount(shared));
}

/**
 * The account's data root, created if it is not there yet.
 *
 * Every writer of `coworkEnvPath()` or `coworkStatePath()` must go through this
 * rather than creating `coworkHome()`: a second account's root does not exist
 * until something makes it, and an atomic write puts its temp file in the target
 * directory, so writing first would fail with ENOENT and lose the value.
 */
export function ensureAccountDataRoot(): string {
  const home = coworkHome();
  pinPrivateDir(home);
  const root = accountDataRoot();
  if (root !== home) createPrivateAccountRoot(home, path.basename(root));
  return root;
}

/**
 * The account's own dotenv, and below it its provider state.
 *
 * Per-account rather than shared, because these are written by whichever
 * account is signed in: a second account entering its own provider key would
 * otherwise write it into the owning account's file, and the owner would import
 * it on their next sign-in. It also puts the dotenv where the sidecar reads it,
 * since cowork-server derives its chain from COWORK_HOME.
 *
 * Accepted cost: terms consent, DEV_MODE and the keychain preference travel
 * with the account, so a second account on one machine accepts terms again.
 */
export function coworkEnvPath(): string {
  return coworkEnvPathIn(accountDataRoot());
}

export function coworkStatePath(): string {
  return coworkStatePathIn(accountDataRoot());
}

/** The account's dotenv under a given account root, for a caller that captured
 *  the root before the account record could change (sign-out). */
export function coworkEnvPathIn(accountRoot: string): string {
  return path.join(accountRoot, '.env');
}

/** The account's provider state under a given account root, for the same
 *  reason as `coworkEnvPathIn`. */
export function coworkStatePathIn(accountRoot: string): string {
  return path.join(accountRoot, 'state.json');
}

export function readEnvFile(): Record<string, string> {
  return readEnvFileAt(coworkEnvPath());
}

/* A dotenv another account wrote into a home an older build left open reads
 * as none (`readOwnTextFileSync`), and so does one whose owner Cowork could
 * not check (`OwnerUnread`), as where Windows could not report it or the Linux
 * mount table could not be read: this only reads, and `updateEnvFile` writes
 * nothing over such a file. */
export function readEnvFileAt(envPath: string): Record<string, string> {
  let text: string | null;
  try {
    text = readOwnTextFileSync(envPath);
  } catch (err) {
    if (!(err instanceof OwnerUnread)) throw err;
    text = null;
  }
  return parseEnv(text ?? '');
}

function parseEnv(content: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx > 0) vars[trimmed.slice(0, eqIdx)] = trimmed.slice(eqIdx + 1);
  }
  return vars;
}

/**
 * What a root the SAME account is starting fresh on inherits from the root it
 * just disclaimed.
 *
 * Only the terms answer, and only when the destination has none. Everything
 * else about a fresh root should be fresh — that is what the person asked for —
 * but consent is about the human, not the storage location, and this is the one
 * account that gave it, minutes earlier, in this session. Re-asking here is
 * indistinguishable from having been signed out, which is not what the dialog
 * offered.
 *
 * Deliberately NOT the general rule for a new account root: a SECOND account is
 * a second person and accepts terms itself. See `coworkEnvPath`.
 */
export function termsConsentToCarry(
  disclaimed: Record<string, string>,
  destination: Record<string, string>,
): Record<string, string> {
  if (destination.ANTON_TERMS_CONSENT) return {};
  return disclaimed.ANTON_TERMS_CONSENT === 'true' ? { ANTON_TERMS_CONSENT: 'true' } : {};
}

/**
 * Carry that answer onto the account's own root. Best-effort: a consent that
 * cannot be copied costs one extra screen, where failing the decision would
 * cost the person the answer they just gave.
 */
export async function carryTermsConsentToFreshRoot(disclaimedHome: string): Promise<void> {
  try {
    const envPath = path.join(ensureAccountDataRoot(), '.env');
    const source = readEnvFileAt(path.join(disclaimedHome, '.env'));
    await updateEnvFile(envPath, (content) => {
      const existing = content ?? '';
      const entries = Object.entries(termsConsentToCarry(source, parseEnv(existing)));
      if (!entries.length) return null;
      const prefix = existing && !existing.endsWith('\n') ? '\n' : '';
      return existing + prefix + entries.map(([key, value]) => `${key}=${value}`).join('\n') + '\n';
    });
  } catch (err) {
    diagnostic("main.cowork-home", "WARNING", "cowork_home_could_not_carry_the_terms_answer_onto_the_fresh_root", '[cowork-home] could not carry the terms answer onto the fresh root', err);
  }
}

/* Copy the legacy `~/.anton/.env` and `~/.anton/cowork/state.json` to the
 * current config home when they don't exist there yet, so existing installs
 * keep their credentials + provider state. Idempotent and best-effort: never
 * block startup on it, and never rejects. Resolves to the legacy folder it
 * tightened, for `makeHomesPrivateAtBoot`'s hard-link cut, or null. */
export async function migrateLegacyHome(): Promise<string | null> {
  try {
    const home = coworkHome();
    if (developmentHomeOverride() !== null) {
      pinPrivateDir(home);
      return null;
    }
    return await migrateLegacyHomeInto(buildKind(), home, legacyAntonHome(), { packaged: app?.isPackaged });
  } catch (err) {
    // Best-effort migration: a failure here must not stop the app.
    diagnostic("main.cowork-home", "WARNING", "cowork_home_could_not_migrate_the_legacy_home", '[cowork-home] could not migrate the legacy home', err);
    return null;
  }
}

const LEGACY_COPY_PREFIX = '.legacy-copy-';

/* A crash between a copy and its cleanup leaves a `.legacy-copy-*` folder that
 * holds the plaintext `.env`. One older than a few minutes is removed; a
 * younger one may be a copy another launch is making right now. */
const STALE_LEGACY_COPY_MS = 5 * 60 * 1000;

async function sweepStaleLegacyCopies(home: string, { platform = process.platform }: PlatformOption): Promise<void> {
  let names: string[];
  try {
    names = fs.readdirSync(home);
  } catch (err) {
    diagnostic("main.cowork-home", "WARNING", "cowork_home_could_not_list_stale_legacy_copies", '[cowork-home] could not list stale legacy copies', err);
    return;
  }
  const now = Date.now();
  for (const name of names) {
    if (!name.startsWith(LEGACY_COPY_PREFIX)) continue;
    const entry = path.join(home, name);
    try {
      /* None at, above or below the top of a FUSE mount another account
       * made, as in a folder of that name it made while an older build let
       * it write the home: its daemon would answer the lstat below and each
       * look of the removal, which goes into every folder there, as it
       * likes, or never, which would hang boot (`refusalOfFolderTree`). */
      const refused = refusalOfFolderTree(entry, { platform });
      if (refused !== null) throw refused;
      const seen = fs.lstatSync(entry);
      if (seen.isDirectory() && now - seen.mtimeMs > STALE_LEGACY_COPY_MS) {
        if (platform !== 'win32') {
          await removeTreeOnParentMount(entry);
        } else if (seen.dev === fs.statSync(home).dev &&
                   !path.win32.relative(fs.realpathSync.native(entry), path.join(fs.realpathSync.native(home), name))) {
          // The previous format used 'copy'. Never descend into another volume or a junction.
          for (const file of ['copy', '.env', 'state.json']) {
            const staged = path.join(entry, file);
            if (fs.lstatSync(staged, { throwIfNoEntry: false })?.isFile()) fs.unlinkSync(staged);
          }
          fs.rmdirSync(entry);
        }
      }
    } catch (err) {
      diagnostic("main.cowork-home", "WARNING", "cowork_home_could_not_remove_a_stale_legacy_copy", '[cowork-home] could not remove a stale legacy copy', err);
    }
  }
}

/* Whether the file the legacy import would write at `target` is there, or
 * counts as there with no look at it. First, any entry at the name counts by
 * its own lstat, which follows no link there, so a link another account
 * planted there while an older build let it write the home leads nowhere:
 * that account owns the folder such a link leads to, and could mount its own
 * filesystem there at any moment, as right after a read of the mount table,
 * so even the table check below would reach that account's daemon through
 * the link. A link there, one that leads nowhere included, would make the
 * import's link fail with EEXIST anyway. The caller has pinned the home
 * first, so this lstat looks only in the home. With nothing at the name, on
 * Linux, a target at or below the top of a FUSE mount another account made
 * (`refusalOfFileAt`), as in a home below one, counts as there too, since
 * that daemon would answer the import's writes. Nothing is imported over
 * either. */
function legacyTargetIsThere(target: string, options: PlatformOption): boolean {
  return fs.lstatSync(target, { throwIfNoEntry: false }) !== undefined || refusalOfFileAt(target, options) !== null;
}

/* The errors a filesystem without hard links gives: exFAT on macOS (ENOTSUP),
 * vfat on Linux (EPERM), and a staging folder on another device (EXDEV). */
const HARD_LINK_UNSUPPORTED = new Set(['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EXDEV']);

/* A legacy file the production home imports once, and the event that names it
 * when it is not imported. `inAntonHome`: the file sits directly in the
 * legacy `~/.anton`, where a file root made counts as the user's
 * (`readOwnFile`). */
interface LegacyImport {
  source: string;
  target: string;
  notImportedEvent: string;
  inAntonHome: boolean;
}

/** Publish a private, complete copy only if the destination is still absent.
 *  Another account could write the legacy folder under an older build, so the
 *  source is read only when it is a regular file the user owns
 *  (`readOwnFile`), or, for the legacy `.env`, one root made in the user's
 *  `~/.anton` that the user can read and that neither its group nor others
 *  can write, as running anton with sudo leaves it, the user's own link to
 *  the user's own file, or root's or an administrator's link that its
 *  resolution keeps. A link it refuses, or a file another
 *  account owns, is left out, with a warning, and the launch goes on. So is a
 *  `.env` of root's it passes over, with a warning that gives the command that
 *  makes it the user's. The copy is written in a
 *  staging folder and linked into place, so the destination never holds half
 *  a file. On a filesystem without hard links, a no-clobber move publishes
 *  the same completed file without exposing a partial write. */
async function copyLegacyFile({ source, target, notImportedEvent, inAntonHome }: LegacyImport, options: PlatformOption & { profile?: string }): Promise<void> {
  let read: OwnFileRead;
  try {
    read = await readOwnFile(source, { ...options, inAntonHome });
  } catch (err) {
    /* Windows could not say who owns the file, as where AppLocker blocks
     * PowerShell, or the file changed while its owner was read. It is left
     * out, and the next launch tries again. */
    if (!(err instanceof CheckIncomplete || err instanceof ChangedWhileChecked)) throw err;
    diagnostic("main.cowork-home", "WARNING", "cowork_home_did_not_import_a_legacy_file_whose_owner_it_could_not_check", '[cowork-home] did not import a legacy file whose owner it could not check; the next launch tries again', err);
    return;
  }
  if (read.kind === 'absent') return;
  if (read.kind === 'roots-unreadable') {
    diagnostic("main.cowork-home", "WARNING", "cowork_home_did_not_import_a_legacy_file_root_owns_that_you_cannot_read", '[cowork-home] did not import a legacy file in ~/.anton that root or an administrator owns, as running anton with sudo can leave one, since you can’t read it or what it leads to, its group or others can write it, or it leads to no file; sudo chown -R "$USER" ~/.anton/ makes it yours', { entry: path.basename(source) });
    return;
  }
  if (read.kind === 'refused') {
    diagnostic("main.cowork-home", "WARNING", notImportedEvent, '[cowork-home] did not import a legacy file that is a link or another account’s');
    return;
  }
  const contents = read.data;
  const staging = fs.mkdtempSync(path.join(path.dirname(target), LEGACY_COPY_PREFIX));
  const file = path.join(staging, path.basename(target));
  try {
    fs.writeFileSync(file, contents, { mode: 0o600, flag: 'wx', flush: true });
    try {
      fs.linkSync(file, target);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (code === 'EEXIST') return;
      if (!HARD_LINK_UNSUPPORTED.has(code)) throw err;
      await publishStagedFile(file, options);
    }
  } finally {
    fs.rmSync(file, { force: true });
    fs.rmdirSync(staging);
  }
}

/** Packaged channels repair the legacy permissions. Only production imports
 * the old credentials and provider state into its private destination, and
 * never a `.env` `tightenLegacyHome` found another account owns. The pin
 * refuses a home another account owns on POSIX. On Windows the boot step
 * walks a home outside the profile after this runs. The import first verifies
 * its owner-only access list before writing either copy. A legacy
 * file whose owner Windows can't report is left out with a warning, and the
 * next file is still imported (`copyLegacyFile`). Resolves to the legacy
 * folder it tightened, or null. `profile` is an option only so tests can name
 * one. */
export async function migrateLegacyHomeInto(
  kind: BuildKind,
  home: string,
  legacyHome: string,
  options: PlatformOption & { packaged?: boolean; profile?: string } = {},
): Promise<string | null> {
  let tightened: TightenedLegacyHome = { folder: null, envOwnedByAnotherAccount: false };
  if (options.packaged || kind === 'prod') {
    try {
      tightened = tightenLegacyHome(legacyHome, options);
    } catch (err) {
      diagnostic("main.cowork-home", "WARNING", "cowork_home_could_not_tighten_the_legacy_home", '[cowork-home] could not tighten the legacy home', err);
    }
  }
  pinPrivateDir(home, options);
  if (kind !== 'prod') return tightened.folder;
  await restrictHomeOutsideProfile(home, { ...options, beforeImport: true });
  await sweepStaleLegacyCopies(home, options);
  const imports: LegacyImport[] = [
    // tightenLegacyHome has already said it leaves a .env another account owns.
    ...(tightened.envOwnedByAnotherAccount
      ? []
      : [{ source: path.join(legacyHome, '.env'), target: path.join(home, '.env'), notImportedEvent: 'cowork_home_did_not_import_the_legacy_env_which_is_a_link_or_another_accounts', inAntonHome: true }]),
    { source: path.join(legacyHome, 'cowork', 'state.json'), target: path.join(home, 'state.json'), notImportedEvent: 'cowork_home_did_not_import_the_legacy_state_json_which_is_a_link_or_another_accounts', inAntonHome: false },
  ].filter(({ target }) => !legacyTargetIsThere(target, options));
  if (imports.length === 0) return tightened.folder;
  for (const legacy of imports) await copyLegacyFile(legacy, options);
  return tightened.folder;
}
