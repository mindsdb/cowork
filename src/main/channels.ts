// Canonical build-channel model: the single source of truth mapping each build
// "kind" (dev / preview / stable / prod) to its data home, MindsHub API host, env
// slug (stamped on cowork-server as ENV), and default server/anton branch. Both
// runtime and CI derive from — and validate against — this table.
//
// It exists because those axes used to drift: nothing tied `buildKind` to the
// baked API host, so a build could ship `preview` while pointed at PROD.
// Pure (no electron/fs/env) so it's testable and cycle-free; which kind is THIS
// process is resolved in cowork-home.ts.

import { DEFAULT_SERVER_PORT } from '../shared/server-port';

export const BUILD_KINDS = ['dev', 'preview', 'stable', 'prod'] as const;
export type BuildKind = (typeof BUILD_KINDS)[number];

export interface ChannelSpec {
  readonly kind: BuildKind;
  /** Directory name under $HOME for this channel's isolated data home. prod
   *  keeps the historical `~/.cowork`; every other kind is `~/.cowork-<kind>`. */
  readonly homeDirName: string;
  /** Canonical MindsHub API origin this channel is meant to target. */
  readonly apiHost: string;
  /** Env slug embedded in the API host ('staging' | 'dev'); '' for prod. Kept
   *  in lockstep with `apiHost` — see envSlugForApiHost. */
  readonly envSlug: string;
  /** Default cowork-server / anton git branch this channel builds from. */
  readonly serverRef: string;
  /** Electron app name → the userData dir, set via app.setName so build kinds get
   *  separate localStorage / consent / token-store state and install as distinct
   *  apps. prod is FROZEN to 'anton' (applied by NOT calling setName — see
   *  app-identity.ts). Build-time identity lives in scripts/channel-identity.mjs. */
  readonly appName: string;
  /** Basename (under assets/) of the RUNTIME window/dock icon. Non-prod kinds ship
   *  a badged icon-<kind>.png; prod/dev use the base icon.png. Set at runtime
   *  because the window/dock icon is chosen in code (the packaged bundle icon
   *  alone doesn't govern it); channels.test.ts drift-guards it against the
   *  build-time icon in channel-identity.mjs. */
  readonly iconName: string;
}

const API_PROD = 'https://api.mindshub.ai';
const API_STAGING = 'https://api.staging.mindshub.ai';

// The one table. Change an environment mapping HERE and every layer follows.
export const CHANNELS: Record<BuildKind, ChannelSpec> = {
  // Local `npm run dev` only (never built by CI). STAGING, so a bare dev run
  // never authenticates against prod.
  dev: { kind: 'dev', homeDirName: '.cowork-dev', apiHost: API_STAGING, envSlug: 'staging', serverRef: 'main', appName: 'MindsHub Cowork (Dev)', iconName: 'icon.png' },
  // Ephemeral per-PR installers. Isolated home + STAGING (not prod — the old bug).
  preview: { kind: 'preview', homeDirName: '.cowork-preview', apiHost: API_STAGING, envSlug: 'staging', serverRef: 'staging', appName: 'MindsHub Cowork (Preview)', iconName: 'icon-preview.png' },
  // Rolling builds off `staging`. Keeps the historical kind name "stable"
  // (home ~/.cowork-stable) but targets the staging env; user-facing label "Staging".
  stable: { kind: 'stable', homeDirName: '.cowork-stable', apiHost: API_STAGING, envSlug: 'staging', serverRef: 'staging', appName: 'MindsHub Cowork (Staging)', iconName: 'icon-staging.png' },
  // Released builds off `main` — the only kind on the historical ~/.cowork and the
  // historical 'anton' userData name (never re-set — see app-identity.ts).
  prod: { kind: 'prod', homeDirName: '.cowork', apiHost: API_PROD, envSlug: '', serverRef: 'main', appName: 'anton', iconName: 'icon.png' },
};

/** A named development run: `make dev RUN=<name>` (scripts/factory-dev.sh). It
 *  shares nothing with a plain dev run or with another named run: its app name
 *  (so its userData folder, single-instance lock and safeStorage item), its
 *  Keychain services, its sidecar port and its Cowork home are its own. */
export interface DevRun {
  readonly name: string;
  readonly serverPort: number;
  readonly home: string;
}

/** A run name: 1 to 20 lowercase letters, digits and inner hyphens. The script
 *  refuses any other name before the build, with the same pattern. */
export const DEV_RUN_NAME = /^[a-z0-9](?:[a-z0-9-]{0,18}[a-z0-9])?$/;

/** The named run an environment asks for, or null for a plain run. Only a dev
 *  build takes a run name. A name that isn't a slug, or a named run without its
 *  own sidecar port and Cowork home, THROWS: started anyway, it would share the
 *  default port or ~/.cowork-dev with the plain dev run. */
export function devRunFrom(kind: BuildKind, env: Record<string, string | undefined>): DevRun | null {
  const name = env.COWORK_DEV_RUN ?? '';
  if (kind !== 'dev' || name === '') return null;
  if (!DEV_RUN_NAME.test(name)) {
    throw new Error(`[channels] COWORK_DEV_RUN "${name}" is not a run name: use 1 to 20 lowercase letters, digits and inner hyphens.`);
  }
  const serverPort = Number(env.COWORK_SERVER_PORT);
  if (!Number.isInteger(serverPort) || serverPort <= 0 || serverPort > 65535 || serverPort === DEFAULT_SERVER_PORT) {
    throw new Error(`[channels] the dev run "${name}" needs its own COWORK_SERVER_PORT, not "${env.COWORK_SERVER_PORT ?? ''}"; the default port ${DEFAULT_SERVER_PORT} belongs to the plain dev run.`);
  }
  const home = env.COWORK_DEV_HOME?.trim() ?? '';
  if (home === '') {
    throw new Error(`[channels] the dev run "${name}" needs its own COWORK_DEV_HOME; without one it would share ~/${CHANNELS.dev.homeDirName} with the plain dev run.`);
  }
  return { name, serverPort, home };
}

/** The Electron app name, which picks the userData folder. A named dev run adds
 *  its name: "MindsHub Cowork (Dev devruns)". */
export function channelAppName(kind: BuildKind, run: DevRun | null): string {
  const appName = CHANNELS[kind].appName;
  return run ? appName.replace(/\)$/, ` ${run.name})`) : appName;
}

/** A Keychain service name for this build. prod keeps the historical bare
 *  name, where existing users' entries live; every other kind adds -<kind>, and
 *  a named dev run then adds -<name>: cowork-oauth-dev-devruns. */
export function keychainServiceName(base: string, kind: BuildKind, run: DevRun | null): string {
  if (kind === 'prod') return base;
  return run ? `${base}-${kind}-${run.name}` : `${base}-${kind}`;
}

/** Coerce a raw string (env / build-config.json / CI input) to a BuildKind.
 *  Fail-closed: an empty value → "prod" (legacy releases carry no signal); a
 *  present but unrecognized value THROWS rather than defaulting to prod, so a
 *  typo can't silently point non-prod code at the production home and API. */
export function normalizeBuildKind(raw: string, source: string): BuildKind {
  const kind = raw.trim().toLowerCase();
  if (kind === '') return 'prod';
  if ((BUILD_KINDS as readonly string[]).includes(kind)) return kind as BuildKind;
  throw new Error(
    `[channels] invalid build kind "${raw}" from ${source}. Expected one of: ` +
      `${BUILD_KINDS.join(', ')}. Refusing to fall back to prod so a typo can't ` +
      `point a non-prod build at the production data home.`,
  );
}

/** The env slug ('staging' | 'dev' | '') encoded in a MindsHub API host; mirrors
 *  minds-urls.ts's MINDS_ENV_SLUG so the two never disagree. Returns '' for BOTH
 *  the prod host and any non-MindsHub host, so it must NOT decide consistency (an
 *  unknown host would look like prod) — checkChannelConsistency compares origins. */
export function envSlugForApiHost(apiHost: string): string {
  const m = apiHost.match(/^https?:\/\/api(?:-[a-z0-9-]+)?\.([a-z0-9-]+)\.mindshub\.ai(?:[/:?#]|$)/i);
  return m ? m[1] : '';
}

/** Normalize an API host to a bare, lowercased origin for exact comparison. An
 *  empty/blank input normalizes to '' (an unset CI minds_api_url = the
 *  intentional prod default). A value carrying a path or trailing slash is
 *  reduced to its origin so it compares equal to the canonical host. */
export function normalizeApiOrigin(apiHost: string): string {
  const s = (apiHost || '').trim();
  if (s === '') return '';
  try {
    return new URL(s).origin.toLowerCase();
  } catch {
    return s.replace(/\/+$/, '').toLowerCase();
  }
}

export interface ChannelConsistency {
  readonly ok: boolean;
  readonly kind: BuildKind;
  readonly expectedSlug: string;
  readonly actualSlug: string;
  readonly expectedApiHost: string;
  readonly actualApiHost: string;
}

/** Cross-check that the API host a build actually points at matches the env its
 *  build kind is supposed to target. Guards the defect class where the two axes
 *  disagree — a `preview` build aimed at the prod API, or a `prod` build aimed
 *  at staging. Pure: the caller supplies the resolved host (from minds-urls),
 *  so this stays testable and import-cycle-free. */
export function checkChannelConsistency(kind: BuildKind, actualApiHost: string, bakedPreviewOrigin = ''): ChannelConsistency {
  const spec = CHANNELS[kind];
  const actualOrigin = normalizeApiOrigin(actualApiHost);
  const expectedOrigin = kind === 'preview' && bakedPreviewOrigin ? bakedPreviewOrigin : spec.apiHost;
  // An empty host = no API explicitly configured (unset CI minds_api_url), the
  // intentional prod default — consistent ONLY for prod. Otherwise require an
  // EXACT origin match: the old slug-only check called any unrecognized host
  // "ok" (its slug was '' == prod's), making a typo indistinguishable from prod.
  const ok = actualOrigin === '' ? kind === 'prod' : actualOrigin === expectedOrigin;
  return {
    ok,
    kind,
    expectedSlug: envSlugForApiHost(expectedOrigin),
    actualSlug: envSlugForApiHost(actualApiHost),
    expectedApiHost: expectedOrigin,
    actualApiHost,
  };
}
