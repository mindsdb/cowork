# Minds integration and credentials

## Minds Integration

The GUI provides a visual `/connect` flow:

1. If LLM provider is Minds (from onboarding), credentials are pre-filled
2. Lists available minds via `GET /api/v1/minds/`
3. Handles datasource selection (auto-selects if only one)
4. Fetches engine type via `GET /api/v1/datasources`
5. Writes to `~/.cowork/.env`:
   - `ANTON_MINDS_URL`
   - `ANTON_MINDS_MIND_NAME`
   - `ANTON_MINDS_DATASOURCE`
   - `ANTON_MINDS_DATASOURCE_ENGINE`
   - `ANTON_MINDS_SSL_VERIFY`
6. Writes mind's system prompt to project cortex
7. Auto-restarts the server to pick up new config

`ANTON_MINDS_API_KEY` is deliberately absent from that list — see below.

## MindsHub credentials

**The app writes no MindsHub credential to disk.** Signing in gets you a Keycloak session (Authorization Code + PKCE, refresh token in OS secure storage, access token in memory), and that access token is what the sidecar presents to the gateway. MindsHub's `/v1/authenticate/` accepts a JWT and an `mdb_` key alike, picking the branch from the token's shape.

The sidecar is a separate process, so the value has to cross that boundary. It
crosses over loopback rather than through a file: main holds it and PUTs it to
`/api/v1/runtime-credential/minds`, which the sidecar keeps in memory and
overlays onto its settings. `src/main/minds-credential.ts` owns that hand-over.

Four consequences worth knowing:

- **Every sidecar start needs a fresh hand-over.** Nothing persists the value, so
  a sidecar that has just come up holds nothing and `/health` answers
  `config_ready: false` until main pushes again. The renderer paints that answer
  as "Connect a provider to start chatting", so a signed-in user reads a wiring
  gap as a billing prompt. The sidecar goes down far more often than a launch: an
  over-the-air update and its rollback, the sidebar's stop/start, and the
  installer's first start on a fresh machine. Wiring the push into each of those
  is how one gets missed, so it hangs off the single function they all call.
  `src/main/app.ts` registers `handOffMindsCredentialToStartedSidecar` with
  `setServerStartedHook`, and `startServer` awaits it after every successful
  start (`src/main/server-process.ts`). That hook also releases the wake barrier
  below, because a sidecar restarting mid-hand-over is exactly when a turn is
  parked waiting for one. It is awaited rather than fired off,
  because callers read `/health` as soon as `startServer` resolves. Sign-in and
  the token-refresh tick push on top of that, since both produce a new credential
  without restarting anything.
- **A wake can hold your next message for up to 12 seconds.** Sleeping past the
  access token's ten-minute life leaves the sidecar holding a JWT the gateway
  will reject, so a resume near expiry arms a barrier over `POST
  /api/v1/responses` and `/responses/answer` until the refreshed value has been
  accepted. `src/main/minds-resume-gate.ts` owns it. Three things bound the
  damage. It waits at most `MINDS_RESUME_READY_TIMEOUT_MS` (12s) and then
  cancels the request, which stays under the renderer's ~13s stranded-reservation
  reap so a held turn fails visibly instead of vanishing with its thinking
  placeholder still on screen. It only arms when the sidecar's `/health` says a
  resolved required planning or coding role actually uses the runtime MindsHub
  credential, so direct OpenAI and Anthropic turns are never held. And `Stop`
  is deliberately outside it. An unknown or unreachable health answer is
  treated as "needs it", because an older sidecar cannot prove otherwise.

- **A key you supply yourself goes to the OS keychain**, not to `.env` and not to
  the sidecar's settings table. It wins over the session credential while it is
  set. `mindshub:set-user-key` is the IPC channel that carries it.
- **Signing out takes the credential away**, and an install upgrading from a
  build that minted a per-device key is signed out once so that key can be
  revoked while the session still names the organization it belongs to.
- **Sign-out answers as soon as the credentials are gone.** It also restarts the
  sidecar, to flush provider objects that might still hold the previous user's
  credential in memory, and that restart runs in the background rather than
  holding the reply: the stop and start together are capped near 190 seconds,
  and longer behind a start already in flight, which is far past what anyone
  waits in front of a confirm dialog. `src/main/sign-out-restart.ts` owns it and
  is single-flight. Signing the next user in waits for it, so their credential
  is not handed to a sidecar the restart is about to take down, and boot routing
  answers "not configured" until it settles.

A sidecar you start by hand, outside the app, therefore has no MindsHub
credential. Set `ANTON_MINDS_API_KEY` yourself with a key minted in the console
if you need one for that.

### The MindsHub hub routes

**Nothing under `/api/v1/hub/*` calls MindsHub directly.** The renderer calls its own sidecar, which forwards on the caller's behalf. `/api/v1/hub/usage/` carries the free allowance, the balance, the period's credit spend and auto top up state, and backs Settings → Usage and the stopped-task cards. `/api/v1/hub/workspaces/` answers the MindsHub workspace listing and backs the workspace selector described in the next section.

MindsHub's ingress allows the console origins and no Cowork host, and a per-PR Cowork host cannot be added to a static allow-list. A direct call would therefore work in the packaged app (a `file://` page's requests skip CORS there) and fail in the web SPA. Going through the sidecar is what lets both hosts read the same thing, which is why Settings → Usage is offered on the hosted build and not filtered off it.

**The credential goes in `X-MindsHub-Authorization`, not `Authorization`.** The
main process overwrites `Authorization` on every loopback request with the
sidecar's own token, so the Keycloak JWT cannot arrive under that name. The
exceptions are requests from the document preview frame, from frames inside
it, and requests with no frame: the main process adds no token to those
(`src/main/document-preview-guard.ts`).

Only `/api/v1/hub/usage/` and the `/api/v1/hub/workspaces/` routes send `X-MindsHub-Authorization`. The sharing reads, `/api/v1/hub/teams/` and `/api/v1/hub/people/`, send none, because cowork-server answers them from the `Authorization` the gateway validated (`cowork.principal.caller_bearer`).
