// The sidecar's loopback port when nothing picks another ("ANTON" on a T9
// keypad). A development build, `npm run dev` and a plain `make dev`, uses it
// unless COWORK_SERVER_PORT names another; a named `make dev RUN=<name>` run
// always names its own. A packaged build hashes its own port from this one
// (preferredServerPort in src/main/server-process.ts).
export const DEFAULT_SERVER_PORT = 26866;

/** The port a development build's sidecar listens on, and Vite's /api proxy
 *  forwards to: COWORK_SERVER_PORT when the environment sets it, else the
 *  default port. */
export function devServerPort(env: Record<string, string | undefined>): number {
  return Number(env.COWORK_SERVER_PORT || DEFAULT_SERVER_PORT);
}
