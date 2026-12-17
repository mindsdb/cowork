/*
 * What the desktop hands each cowork-server it launches, and the names both
 * sides read it under. cowork-server's cowork/app_secret.py mirrors the stdin
 * flag, the protocol number, the proof header and the refusal prefix under the
 * same names, and the hand-off line's keys (app_secret, auth_token,
 * window_proof, minds_api_origin and stdin_held_open, which launchStdinLine writes) as its
 * LaunchHandoff model's fields. scripts/start-server.mjs mirrors them for the dev scripts, which
 * cannot import TypeScript. server-launch.test.ts pins every value and the
 * script's copy.
 *
 * It also holds the codes cowork-server prints when it will not open its
 * local data store (DATA_STORE_REFUSALS), and the variable that asks one start
 * to upgrade such a store (UPGRADE_UNSTAMPED_STORE_ENV).
 *
 * Desktop main makes the three values fresh for every launch and keeps them in
 * memory only. The server reads them from one stdin line and holds them only
 * in memory too: the bearer token never sits in the server's .env and never
 * enters any process environment, which cell code inherits.
 *
 * The launcher keeps stdin open after the line, for as long as it wants the
 * server to run, and says so with `stdin_held_open: true`. The server then
 * exits when the pipe closes, so it doesn't outlive a crashed app. A server
 * too old to know the key ignores it and runs as before.
 *
 * On macOS, private connector credentials also travel on the pipe. The Mac
 * launcher requires a compatible server whenever it sends them.
 *
 * It also holds the security settings desktop main sets in every launch
 * environment (serverSecuritySwitches), which scripts/start-server.mjs
 * mirrors the same way and server-launch.test.ts keeps equal.
 */

/* Set in the server's spawn environment, to String(HANDOFF_PROTOCOL), to say
   the hand-off line follows on stdin. */
export const STDIN_FLAG = 'COWORK_APP_SECRET_STDIN';

/* The hand-off's shape: STDIN_FLAG's value, and what /health reports as
   `app_secret_protocol` while the server holds such a hand-off. A server
   that reports anything else is too old for this desktop. */
export const HANDOFF_PROTOCOL = 2;

/* The header that tells the server a request came from Cowork's own window or
   from desktop main, and not from a frame, a page or a process on the machine. */
export const WINDOW_PROOF_HEADER = 'X-Cowork-Window-Proof';

/* Mirrored by cowork/factory/contract.py. Desktop main adds this alongside the
   window proof for a work item edit (a PATCH) or a new Library page (a POST)
   while the session owns the running Factory store. */
export const FACTORY_SIGNED_IN_HEADER = 'X-Cowork-Factory-Signed-In';

/* The prefix on the one line cowork-server prints when it refuses to start,
   for example over a launch hand-off that is missing, late or malformed.
   cowork-server's cowork/app_secret.py mirrors it as SERVER_REFUSAL_PREFIX. */
export const SERVER_REFUSAL_PREFIX = 'cowork-server: ';

/* Why cowork-server would not open its local data store. On such a start it
   prints one refusal line, `cowork-server: [<code>] <sentence>`, and exits.
   cowork-server mirrors each code under the same name. A refusal line with no
   bracketed code, or with a code this list lacks, is an ordinary refusal. */
export const DATA_STORE_REFUSALS = {
  /* The store has tables but no migration version, and its tables go past
     the first schema, so the server cannot tell which updates it needs. The
     server changed nothing and wrote no backup copy. */
  UNSTAMPED: 'data_store_unstamped',
  /* A newer version of the app wrote the store. */
  NEWER: 'data_store_newer',
  /* An update of the store's layout failed, and the server rolled it back. */
  MIGRATION_FAILED: 'data_store_migration_failed',
} as const;

export type DataStoreRefusal = (typeof DATA_STORE_REFUSALS)[keyof typeof DATA_STORE_REFUSALS];

/* Set to 'true' in the spawn environment of one start, this makes
   cowork-server upgrade a DATA_STORE_REFUSALS.UNSTAMPED store in place and
   not refuse it. cowork-server mirrors the name. Desktop main sets it for the
   one start a person asks for, and removes an inherited one from every other
   start (server-process.ts). */
export const UPGRADE_UNSTAMPED_STORE_ENV = 'COWORK_UPGRADE_UNSTAMPED_STORE';

const DATA_STORE_REFUSAL_CODES: ReadonlySet<string> = new Set(Object.values(DATA_STORE_REFUSALS));

function isDataStoreRefusal(code: string): code is DataStoreRefusal {
  return DATA_STORE_REFUSAL_CODES.has(code);
}

/**
 * The data-store code of a failed start, or null when the start failed on
 * something else. `startError` is the server's refusal line or any text that
 * holds it, such as main's start error or one attempt's output.
 *
 * It reads the last line that holds SERVER_REFUSAL_PREFIX, as main's
 * serverStartRefusal does, and takes the code only from the bracket right
 * after the line's first prefix. A code anywhere else in the line is part of
 * the sentence, and a bracketed code this build does not know is null.
 */
export function dataStoreRefusalOf(startError: string | null | undefined): DataStoreRefusal | null {
  if (!startError) return null;
  const refusal = startError.split(/\r?\n/).filter((line) => line.includes(SERVER_REFUSAL_PREFIX)).at(-1);
  if (refusal === undefined) return null;
  const afterPrefix = refusal.slice(refusal.indexOf(SERVER_REFUSAL_PREFIX) + SERVER_REFUSAL_PREFIX.length);
  const close = afterPrefix.indexOf(']');
  if (!afterPrefix.startsWith('[') || close === -1) return null;
  const code = afterPrefix.slice(1, close);
  return isDataStoreRefusal(code) ? code : null;
}

/* The origin and three fresh secrets that desktop main hands its server. */
export interface LaunchHandoff {
  /* Proves desktop main's own requests on the routes that hold MCP access tokens. */
  readonly appSecret: string;
  /* The bearer token every request to the server carries. */
  readonly authToken: string;
  /* Sent in WINDOW_PROOF_HEADER by the main window's own fetches and by desktop main. */
  readonly windowProof: string;
  /* The HTTP(S) origin desktop main selected for this build. */
  readonly mindsApiOrigin: string;
  readonly connectorSecrets?: Readonly<Record<string, string>>;
}

/* Protocol 2 servers ignore fields introduced after their release. */
export function launchStdinLine(handoff: LaunchHandoff): string {
  return `${JSON.stringify({
    app_secret: handoff.appSecret,
    auth_token: handoff.authToken,
    window_proof: handoff.windowProof,
    minds_api_origin: handoff.mindsApiOrigin,
    stdin_held_open: true,
    ...(handoff.connectorSecrets && { connector_secrets: handoff.connectorSecrets }),
  })}\n`;
}

/* The renderer port cowork-server falls back to when its environment sets
   neither COWORK_RENDERER_PORT nor VITE_RENDERER_PORT. */
const DEFAULT_RENDERER_PORT = 5173;

/* cowork-server reads these four settings from its process environment first
   and from .env files second, and code the agent runs as the user can write
   those .env files. Set in the launch environment, they decide the server's
   security, and no .env line can change them. Each value is what cowork-server
   uses by default for a local launch. */
export interface ServerSecuritySwitches {
  /* Every request except /health must carry the bearer token. */
  readonly COWORK_REQUIRE_AUTH: 'true';
  /* One user on one machine, never the multi-tenant cloud mode. */
  readonly COWORK_TENANCY_MODE: 'local';
  /* Never take a user or organization from X-User-Id and X-Organization-Id. */
  readonly COWORK_TRUST_IDENTITY_HEADERS: 'false';
  /* A JSON array of origins, which the server parses as list[str]. */
  readonly COWORK_ALLOWED_ORIGINS: string;
}

export interface ServerSecuritySwitchesInput {
  /* The port the server listens on (COWORK_LISTEN_PORT). */
  readonly serverPort: number;
  /* The environment the server inherits, read for the renderer port. */
  readonly env: Readonly<Record<string, string | undefined>>;
}

/* The renderer port from `env`, under the names cowork-server reads, in its
   order: COWORK_RENDERER_PORT, then VITE_RENDERER_PORT, then
   DEFAULT_RENDERER_PORT. A .env value is not read, so it cannot add an origin. */
function rendererPort(env: Readonly<Record<string, string | undefined>>): string {
  return env.COWORK_RENDERER_PORT ?? env.VITE_RENDERER_PORT ?? String(DEFAULT_RENDERER_PORT);
}

/* The origins a launched server accepts browser requests from: localhost and
   127.0.0.1 on the server's port, then on the renderer's port, in the order
   cowork-server's own default builds them (_default_allowed_origins). The one
   place desktop main lists them; scripts/start-server.mjs keeps a copy. */
function serverAllowedOrigins(serverPort: number, renderer: string): string[] {
  return [
    `http://localhost:${serverPort}`,
    `http://127.0.0.1:${serverPort}`,
    `http://localhost:${renderer}`,
    `http://127.0.0.1:${renderer}`,
  ];
}

/* The four settings to set in a launch environment after every inherited and
   account-derived variable, so that no .env line decides them. The inherited
   environment is trusted, as it already is for PYTHONPATH. cowork-server
   names the same four in SECURITY_SWITCHES (cowork/launch_switches.py), which
   reports a .env line these override; change both sides together. */
export function serverSecuritySwitches({ serverPort, env }: ServerSecuritySwitchesInput): ServerSecuritySwitches {
  return {
    COWORK_REQUIRE_AUTH: 'true',
    COWORK_TENANCY_MODE: 'local',
    COWORK_TRUST_IDENTITY_HEADERS: 'false',
    COWORK_ALLOWED_ORIGINS: JSON.stringify(serverAllowedOrigins(serverPort, rendererPort(env))),
  };
}
