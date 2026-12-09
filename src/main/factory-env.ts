/*
 * The variables a dev run of the factory may set for desktop main, kept away
 * from the processes that run an agent's or a repository's commands.
 *
 * - COWORK_DEV_HOME, COWORK_SERVER_DIR and MINDS_API_HOST are desktop main's
 *   alone: coworkHome() in cowork-home.ts reads the first to open the
 *   factory's home, getDevServerDir() in server-process.ts reads the second to
 *   run the cowork-server checkout, and minds-urls.ts reads the third to pick the
 *   MindsHub API the app signs in to. scripts/factory-dev.sh sets all three.
 *   Neither the server nor anything it starts, Anton included, reads them, so
 *   the server's spawn environment drops them too.
 * - COWORK_FACTORY_OWNER_USER_ID is set by desktop main from the signed-in
 *   account at sidecar launch. Never forward an inherited value to the server
 *   or an agent.
 * - UV_NO_SYNC keeps `uv run cowork-server` from syncing over an editable
 *   install of a sibling Anton checkout. scripts/factory-dev.sh doesn't set
 *   it; a dev run may set it once it serves such an install. The server's
 *   spawn keeps it, and drop_factory_launch_variables() in cowork-server's
 *   cowork/factory/environment.py drops it from the server's own environment
 *   at launch. The Claude Code terminal and a task's git calls drop it.
 *
 * An agent that inherited these would act on the factory's own setup: running
 * `npm run dev` in its own Cowork clone would open the factory's home, replace
 * the factory's server and sign in to the factory's MindsHub. On Windows,
 * variable names are case-insensitive, so the names match there whatever the
 * case, as in agent-env.ts.
 */

// Mirrored in the sidecar's cowork/factory/environment.py.
export const FACTORY_OWNER_USER_ID_VAR = 'COWORK_FACTORY_OWNER_USER_ID';

export const SIDECAR_DROPPED_FACTORY_ENV_NAMES: ReadonlySet<string> = new Set([
  'COWORK_DEV_HOME', 'COWORK_SERVER_DIR', 'MINDS_API_HOST', FACTORY_OWNER_USER_ID_VAR,
]);

export const AGENT_DROPPED_FACTORY_ENV_NAMES: ReadonlySet<string> = new Set([...SIDECAR_DROPPED_FACTORY_ENV_NAMES, 'UV_NO_SYNC']);

export function withoutEnvNames(env: NodeJS.ProcessEnv, names: ReadonlySet<string>): NodeJS.ProcessEnv {
  const caseInsensitive = process.platform === 'win32';
  const clean: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (names.has(caseInsensitive ? key.toUpperCase() : key)) continue;
    clean[key] = value;
  }
  return clean;
}
