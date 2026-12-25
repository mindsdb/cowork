# CLAUDE.md
# MindsHub Cowork — build & dev notes

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Stack

Electron 45 + Vite + React 19 + Tailwind desktop app with a FastAPI Python sidecar (`cowork-server`) managed via `uv`.

## Commands

### Build & run

```sh
# Full Electron build → release/mac-arm64/MindsHub Cowork.app
PATH="/opt/homebrew/opt/node@20/bin:$PATH" npm run pack
```

- Output: `release/mac-arm64/MindsHub Cowork.app`
- Confirm with: `stat -f "%Sm" -t "%H:%M:%S" "release/mac-arm64/MindsHub Cowork.app"`
- Code-sign warnings ("0 valid identities found") are expected in dev — ignore.
- The pack bundles the renderer but not cowork-server, which the app installs separately with `uv tool install`; test server changes in the cowork-server repo.

> **iCloud builds** — If the repo lives under `~/Documents` (iCloud Drive), codesign will fail with
> `resource fork, Finder information, or similar detritus not allowed` on the GPU Helper binary.
> The `scripts/strip-xattrs.js` `afterPack` hook clears `com.apple.provenance` and
> `com.apple.FinderInfo`, but iCloud re-tags binaries in the race window before signing.
> Build to `/tmp` instead and copy back:
>
> ```sh
> PATH="/opt/homebrew/opt/node@20/bin:$PATH" \
>   npx electron-builder --mac --arm64 --config.directories.output=/tmp/minds-build
> cp -R /tmp/minds-build/mac-arm64 release/
> ```

### Dev mode (renderer only, faster iteration)

```sh
PATH="/opt/homebrew/opt/node@20/bin:$PATH" npm run dev

# Web SPA (no Electron) — spins up cowork-server + Vite on http://localhost:5173/
npm run dev:web
npm run build:web   # → dist/renderer-web/
```

`dev:web` hands the server its launch values the way desktop main does (`scripts/start-server.mjs`, which only `scripts/dev-web.mjs` uses), and Vite's `/api` proxy adds the bearer token and the window proof to requests from Vite's own pages (`src/renderer/dev-api-proxy.ts`). The sibling cowork-server checkout must report `app_secret_protocol: 2` at `/api/v1/health/` and prove it holds the launch's app secret. Otherwise `dev:web` stops with an error that says something else holds the port, or that the checkout predates the launch hand-off.

`dev:web` gives up the window proof's protection. Vite's proxy trusts a request's `Origin`, `Host` and `Referer` headers, and only a browser sets those honestly. Any local process, including an agent's, can send `Origin: http://localhost:5173` and get both values added. Test that an agent can't answer for the person in `npm run dev` or a packaged build.

### Type checking

```sh
npm run typecheck   # main (tsconfig.main.json) + renderer (tsconfig.json) + tests (tsconfig.test.json)
```

### Testing

Vitest runs two projects — `main`
(node env, `src/main` + `src/shared`) and `renderer` (happy-dom env,
`src/renderer`). Tests are **colocated** (`foo.test.ts` beside `foo.ts`);
shared setup lives in `tests/` (autouse env scrub, `TZ=UTC`, network deny —
`fetch` throws unless a test installs its own mock).

```sh
npm test                     # unit + component (fast, no Electron/network)
npm run test:watch           # local TDD loop
npm run test:coverage        # + enforces coverage floors (vitest.config.ts)
npm run test:e2e             # Playwright Electron boot smoke (needs npm run build)
npx playwright test --config playwright.document-preview.config.ts  # document preview suite (web harness + Electron; electron project needs npm run build)
npm run test:fixtures        # every browser fixture suite (playwright.<name>.config.ts pointing at e2e/) in Chromium
npm run check:cowork-purity  # no direct window.antontron outside platform/host.ts
npm run lint                 # lint:src + lint:tooling + lint:a11y + check:shared-parts, below
npm run lint:src             # ESLint on src/: React hooks + React Compiler rules, typescript-eslint
npm run lint:tooling         # ESLint on scripts/, e2e/, tests/, and release-smoke/
npm run lint:a11y            # Oxlint's JSX accessibility rules on src/renderer
npm run check:shared-parts   # no second pill, chip, badge, tag, button, text link or composer frame in the renderer CSS; lint:src holds the same for tabs, menus and terminals
npm run lint:prune           # after fixing suppressed violations, drop them from the baselines
```

**Norms:**

- **A PR that fixes a bug adds a regression test for it. A PR that adds logic
  adds tests for that logic.** Decision logic goes in pure functions
  (`src/main/update-logic.ts` pattern) tested directly; orchestration gets at
  most 1–2 integration-style tests with mocks.
- Coverage floors in [vitest.config.ts](vitest.config.ts) are **ratcheted from
  measured values — raise them when coverage grows, never lower them to make a
  failing PR pass**. `update-logic.ts` and `server-source.ts` are locked at
  100%.
- **Lint violations that predate a rule are recorded in a baseline, and new
  ones fail CI.** `eslint-suppressions.json` holds `src/`,
  `eslint-tooling-suppressions.json` holds the tooling folders, and
  `oxlint-suppressions.json` holds the renderer's accessibility rules. Fix the
  code rather than adding to a baseline or writing a disable comment. When a
  change fixes suppressed violations, run `npm run lint:prune` (CI fails until
  the baselines match). Never run `--suppress-all` to make a PR pass. The React
  Compiler skips any component that breaks a `react-hooks/*` rule, so fixing
  those is a speedup, not just cleanup.
- Never touch `window.antontron` inside `src/renderer/cowork/` — go through
  [src/renderer/platform/host.ts](src/renderer/platform/host.ts). CI enforces
  this.
- Test files never ship: production tsconfigs exclude `**/*.test.*`; keep it
  that way.
- CI: `tests-unit.yml` gates PRs (lint + typecheck + purity + coverage +
  renderer build + the browser fixture suites); `document-preview.yml` runs the document preview Playwright suite
  (web harness in Chromium, Electron under xvfb) and the real-runtime cases
  (the Electron quit-signal case on Linux; the native filesystem, preview
  sandbox, and OTA cases in the `macos-native` job) on every PR and on pushes to
  `main` and `staging`; `pack-smoke.yml` and `tests-e2e.yml` run nightly,
  non-blocking.
- The IPC channel map is snapshot-locked
  (`src/shared/__snapshots__/`) — renaming a channel is a **breaking protocol
  change** (an OTA renderer is routinely newer than the shell it runs on —
  main never serves a UI older than its own), not a refactor.

### Python server

The backend is `cowork-server`, a separate package installed via `uv tool install`. It is **not** vendored in this repo.

```sh
# Dev: run from the sibling cowork-server/ source directory
uv run cowork-server

# Packaged: binary lives in ~/.local/bin/cowork-server (macOS/Linux)
# or %LOCALAPPDATA%/bin/cowork-server.exe (Windows)
```

FastAPI runs loopback-only at `127.0.0.1:26866`. Desktop main and `scripts/start-server.mjs` set `COWORK_REQUIRE_AUTH=true`, `COWORK_TENANCY_MODE=local`, `COWORK_TRUST_IDENTITY_HEADERS=false` and `COWORK_ALLOWED_ORIGINS` in the server's launch environment (`serverSecuritySwitches` in `src/shared/server-launch.ts`). The server reads its environment before any `.env` file, so a line in `.env` can't change these four for a server the app starts. The origins are localhost and `127.0.0.1` on the server's port and on the renderer port (`COWORK_RENDERER_PORT`, then `VITE_RENDERER_PORT`, then 5173). A server started any other way reads the four as before, from its environment and then `.env`, and its CORS defaults to the same localhost origins. For cloud/VPC deployments or an ingress-controlled environment, override the origins on such a server with `COWORK_ALLOWED_ORIGINS='["*"]'`.

**Bearer-token authentication** is always on for a server the desktop app launches, which holds the launch hand-off below. For a server started any other way, `COWORK_REQUIRE_AUTH` decides: on by default in local tenancy, and not supported at all in org mode, where org's own ingress is the auth boundary.

**The launch hand-off.** Desktop main makes three values fresh for every server launch: the app secret (`src/main/app-secret.ts`), the bearer token and the window proof (`src/main/server-auth.ts`). It sets `COWORK_APP_SECRET_STDIN=2` in the server's spawn environment and writes the three values as one JSON line to the server's stdin (`launchStdinLine` in `src/shared/server-launch.ts`, which holds the flag, the protocol number and the header name that cowork-server's `cowork/app_secret.py` mirrors). The line carries `stdin_held_open: true`, and main keeps stdin open until it stops the server, which exits when the pipe closes. Main never adopts a running server: it records the one it spawns (`src/main/server-record.ts`), stops only that one at the next launch, never stops a process by the port it holds, and trusts a start only when `/health` proves the app secret and the spawned server is the only process listening on its port: the pid the server binds into the proof, or the spawned process tree for an older server (`src/main/server-os.ts`). Main keeps the three values in memory only: nothing writes them to disk or into any process environment, and cowork-server takes its token from the hand-off alone and removes any `COWORK_AUTH_TOKEN` line from `~/.cowork/.env`, so a token set there has no effect. A restart makes fresh values. The app treats a server whose `/api/v1/health/` lacks `app_secret_protocol: 2` as incompatible, as it treats one without the `coding` capability.

The session's one `onBeforeSendHeaders` listener (`src/main/server-token-listener.ts`, registered in `app.ts`) adds `Authorization: Bearer <token>` to the renderer's loopback requests. It leaves the token off requests from the document preview frame, from frames inside it, and requests with no frame (`src/main/document-preview-guard.ts`). It adds `X-Cowork-Window-Proof` only to a fetch or XMLHttpRequest (Electron's `xhr` resource type) from the main window's own top-level frame, and removes that header from every other request to the local server. Desktop main's own requests spread `authHeader()`, which carries both headers. The listener and `authHeader()` get both values only once the server has proved over `/health` that it holds the app secret, and lose them when it stops or exits on its own. While a start is pending, the listener holds every renderer request to `127.0.0.1:<port>` until the start publishes both values or ends without them (`untilServerStartSettles` in `src/main/server-process.ts`), so none reaches whatever holds the port during a start. Desktop main's own requests are not held. The `/api/v1/health/` endpoint is always exempt. `settings:read` never returns a `COWORK_AUTH_TOKEN` line.

The embedded Claude Code terminal runs with this app's environment minus `COWORK_*` and `MINDSHUB_*`. It also drops what a parent Claude Code session sets on the processes it starts, so a dev who runs this app from inside one doesn't make the terminal a child session: `CLAUDECODE`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_CHILD_SESSION`, `CLAUDE_CODE_SESSION_ATTENDED`, `CLAUDE_PID`, `CLAUDE_EFFORT`, `AI_AGENT` and `TRACEPARENT`, which it sets on its tools and hooks, and `CLAUDE_CODE_CHROME_MCP_ORG_DENIED`, which it sets on its MCP servers. It drops `CLAUDE_CODE_ENTRYPOINT`, which an IDE extension, the desktop app or the Agent SDK sets on the `claude` it starts, and `CLAUDE_CODE_SSE_PORT`, which an IDE's terminal sets. It drops every `*_FILE_DESCRIPTOR` name, such as `CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR`, since the relaunched `claude` inherits no such descriptor. It drops `CLAUDE_CODE_SANDBOXED`, `CLAUDE_CODE_SESSION_KIND` and `CLAUDE_BG_WORKSPACE_TRUSTED`, which skip the trust prompt. Every other `CLAUDE_CODE_*` name is the user's own setting and reaches the terminal, such as `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS` or `CLAUDE_CODE_MAX_OUTPUT_TOKENS`. A user's own `CLAUDE_CODE_SKIP_PROMPT_HISTORY` reaches it too, so transcript saving stays off for that user, and each relaunch then starts a new conversation. The git calls in a task's repository run with this app's environment minus `COWORK_*` and `MINDSHUB_*` only. Desktop main sets no `OPENAI_*` or `ANTHROPIC_*` variable, so the user's own values, such as a provider key or a gateway URL, reach both. On Windows, where variable names ignore case, these names match in any case (`src/main/agent-env.ts`).

#### Install source & channel

Where cowork-server **and** its `anton-agent` dependency are installed from is centralized in [src/main/server-source.ts](src/main/server-source.ts) — shared by the installer and the auto-updater so they can't disagree (a PyPI updater must never clobber a git install, and vice-versa).

Default: **git, branch `main`** for both — except **prod-kind builds, which default to `pypi`** (code fallback in `getChannel()`; `prod-build-deploy.yml` passes `build_kind: prod` to `build-installers.yml`): they install the published wheel floored at the latest release version resolved at build time, never invoke git, and therefore skip the Xcode CLT step on macOS. The auto-updater still moves pypi installs to newer releases as they publish (the floor pins the install, not the ceiling). Note: local `npm run pack` builds are prod-kind (`build-config.json`), so they also default to pypi — export `COWORK_SERVER_CHANNEL=git` to exercise the git-channel installer from a local pack.

**Stable (staging-ring) builds also use pypi**, following the **rc pre-release stream**: cowork-server's `publish-staging.yml` publishes a PEP 440 pre-release (`0.YY.M.DD.SEQrcN`) on every staging push, pinning `anton-agent==<latest anton staging rc>` into the wheel for exact pairing, and `staging-build-deploy.yml` passes `server_channel: pypi`. Installer and updater both resolve an exact target version (stream-aware: prod = latest stable via `info.version`, staging = latest incl. rc) and install `cowork-server==<target>`, restating the wheel's anton pin as a direct `--with anton-agent==<rc>` requirement — uv honors pre-release markers only in DIRECT requirements, so a transitive rc pin alone cannot resolve. No resolution-wide prerelease flag is ever set, so transitive deps can never drift onto alphas/betas. PyPI's `info.version` excludes pre-releases and prod never names an rc in a specifier, so **prod builds can never be offered an rc**; the updater scans pre-releases only for preview/stable build kinds. That is a guarantee about *offers*, not about what a machine can *hold*: a prod install can still carry an rc (e.g. a uv tool dir once shared with a staging build), and since an rc sorts above the stable it precedes, the plain newer-version check would report it up to date forever. The updater treats prod-holding-a-pre-release as off-stream and repairs it at boot — reinstall the latest stable, health-check, roll back to the rc if it cannot boot (say, against a database the rc migrated ahead), retry next launch (`decideStreamRepair` in `update-logic.ts`). Dev/preview builds stay on the git channel. Override via env (the parent `minds` repo sets these while developing):

| Env var | Default | Effect |
|---|---|---|
| `COWORK_SERVER_CHANNEL` | `git` (prod builds bake `pypi`) | `git` = install from repo; `pypi` = published wheel |
| `COWORK_SERVER_MIN_VERSION` | `0.1.10` static floor | pypi channel: minimum version for install/verify; release builds bake the latest published version |
| `COWORK_SERVER_REF` | `main` | cowork-server branch / tag / commit (git channel) |
| `ANTON_REF` | `main` | anton branch / tag / commit — applied via `uv ... --with`, overriding cowork-server's `tool.uv.sources` pin |
| `COWORK_SERVER_PACKAGE` | — | escape hatch: a literal `uv` spec (local path, custom URL); wins over all. Like every var in this table, it works in unpackaged runs only: a packaged build deletes it at start and uses the baked value |
| `ANTON_PACKAGE` | — | escape hatch for anton; only honoured when `COWORK_SERVER_PACKAGE` is also set. Must be an absolute path or valid `uv` spec. **Requires** `backend/core_api/pyproject.toml` `[tool.uv.sources]` to be updated to `{ path = "../../core_agent" }` first — uv rejects conflicting URL sources for the same package. |

```sh
# develop against a feature branch of anton + cowork-server:
export COWORK_SERVER_REF=feat/x ANTON_REF=feat/y
# cut a release build (published wheel + PyPI auto-update):
export COWORK_SERVER_CHANNEL=pypi
```

`anton` itself is also a uv git source inside cowork-server's `pyproject.toml` (`[tool.uv.sources] anton-agent = { git = …, branch = "main" }`), which governs `uv sync` / `make dev`. The `ANTON_REF` env override only affects the `uv tool install` (desktop) path.

## Architecture

### Process model

```
Electron main (Node/TS)
  ├── spawns cowork-server subprocess (src/main/server-process.ts)
  ├── manages OAuth PKCE loopback (src/main/oauth-service.ts)
  ├── handles IPC from renderer (src/main/app.ts)
  └── exposes bridge via contextBridge (src/main/preload.ts → window.antontron)

Electron renderer (React/TS, sandboxed)
  ├── platform abstraction: src/renderer/platform/host.ts  ← all bridge access here
  ├── app routing/lifecycle: src/renderer/App.tsx
  └── chat SPA: src/renderer/cowork/  ← HTTP only, never IPC directly
```

All IPC channel names are defined as constants in [src/shared/ipc-channels.ts](src/shared/ipc-channels.ts). Add new channels there first.

### Dual-mode: Electron vs. Web

The app ships as both an Electron desktop app and a headless web SPA (served by cowork-server). The abstraction lives entirely in [src/renderer/platform/host.ts](src/renderer/platform/host.ts):

- `isElectron` / `isWeb` — runtime flags
- `getApiOrigin()` — `http://127.0.0.1:26866` (Electron) or `window.location.origin` (web)
- `serverInfo/Start/Stop()` — IPC in Electron, no-ops/stubs in web
- `oauthConnect()` — full PKCE flow in Electron, error stub in web

**Never import `window.antontron` directly inside `src/renderer/cowork/`** — every bridge call must go through `host.ts`. Electron-only affordances (server control pill, OAuth IPC, OS shell buttons) are gated behind `host.isWeb`.

### App startup flow

`App.tsx` drives the screen sequence:

1. Loading → check install (`antonInstalled` + `serverDepsReady`)
2. Terms consent → Setup wizard (installer) → Onboarding (provider selection)
3. IntroSequence → CoworkApp (main chat UI)

The installer ([src/main/installer.ts](src/main/installer.ts)) handles first-run: Xcode CLT (git channel on macOS only), git (hard requirement on the git channel; warning-only on pypi), uv, cowork-server, verify, start. Step planning lives in `installerStepPlan` ([src/main/update-logic.ts](src/main/update-logic.ts)). Minimum server version: resolved by `getMinServerVersion()` (env > build-baked floor > `0.1.10` static fallback).

Note: the server updater is source-aware and never converts an existing git install to pypi (or vice versa) — a machine that installed from git keeps updating from git even under a pypi-channel build (`getInstallSpec` returns a git spec whenever the updater passes explicit refs). One exception, by design: a git install whose version has fallen below the release floor fails `checkCoworkServerInstalled` and gets re-installed from PyPI through the setup flow — a one-time migration for badly stale installs. Bulk migration of healthy git installs is a deliberate, separate step.

### OTA updates

Three independently-versioned pieces update through three mechanisms, orchestrated by [src/main/updater.ts](src/main/updater.ts). **UI + server are coupled** and auto-apply together at boot (server first, then UI, then window reload); the **shell is independent** and always needs a relaunch. See [docs/update-behavior.md](docs/update-behavior.md) for *when* each applies and *what the user sees* per scenario.

- **UI** (hot-swap, `prod` builds only): CI publishes `dist/renderer/` as `ui-bundle.tar.gz` to `mindsdb/antontron-releases`, signed with Ed25519 in a job of its own ([scripts/sign-ui-bundle.mjs](scripts/sign-ui-bundle.mjs)). Main process fetches + caches in `~/Library/Application Support/anton/ui-cache/` (see [src/main/ui-updater.ts](src/main/ui-updater.ts)), and checks the signature at download and every cached file against the signed list before each load ([src/main/ui-signature.ts](src/main/ui-signature.ts)). Nothing may write into a cache slot: an extra file fails the check.
- **Server** (sidecar reinstall + restart, all packaged builds): source-aware (see [src/main/server-updater.ts](src/main/server-updater.ts)). A **git** install updates by re-pulling the configured branch/tag HEAD (trigger = changed remote commit SHA via `git ls-remote`) for cowork-server **and** anton; a **PyPI** install updates by version comparison + `uv tool install --upgrade`. It detects which from the tool venv's `direct_url.json`.
- **Shell** (the Electron app binary — can't hot-update): an `electron-updater` background download installs the new build on relaunch (see [src/main/shell-auto-update-runtime.ts](src/main/shell-auto-update-runtime.ts)) — **on by default for `stable` and `prod`**, fail-closed for other kinds. A `prod`-only manual "download the installer" notice (`checkForShellUpdate` in updater.ts) is the fallback when auto-update is disabled or fails.
- **One state over all three**: main holds a pure coordinator ([src/shared/update-coordinator.ts](src/shared/update-coordinator.ts)) fed by the three status channels and pushes its state on `UPDATE_STATE`; the boot overlay, sidebar banner and Settings → Updates all render from it, and one `UPDATE_APPLY` picks reload or relaunch. The legacy channels keep emitting for older renderers, and `host.ts` composes the same state on older shells.
- All three have rollback/health checks on failure. A server rollback also puts back the store's database from the pre-migration backup the failed start took ([src/main/migration-backup.ts](src/main/migration-backup.ts)), and a failed start outside the updater does the same. Disable server auto-update with `COWORK_SERVER_DISABLE_AUTOUPDATE=1`. Bypass UI updates with `DEV_MODE=full` in the Cowork home's `.env` (`coworkEnvPath()`; `~/.cowork/.env` on prod). `SHELL_AUTO_UPDATE_ENABLED=false` is the shell-update kill switch (stable + prod).

### User config

Settings live in `~/.cowork/.env` (provider API keys, consent flags, provider choice); `~/.anton/.env` is the legacy home, still read as a fallback and migrated once into `~/.cowork`. Server state: `~/.cowork/state.json`.

**The MindsHub credential is not among them.** The app writes none to disk: the sidecar is handed the user's access token (or a key they supplied, which lives in the OS keychain) over loopback at runtime, and re-handed it on every sidecar start. See [MindsHub credentials](README.md#mindshub-credentials) and `src/main/minds-credential.ts`.

### Theming

Dark/light via `body[data-theme="dark"]` selector. Colors defined as CSS variables (`--bg`, `--surface`, `--ink`, `--accent`, …) and aliased in [tailwind.config.js](tailwind.config.js). Tailwind's preflight is disabled to preserve existing inline styles.

### i18n (English, Spanish, Brazilian Portuguese, German, French, Italian, Japanese, Korean, Simplified Chinese)

**Every user-visible string goes through `t()`, and every PR that adds or changes English text updates every other locale (`es`, `pt-BR`, `de`, `fr`, `it`, `ja`, `ko`, `zh-CN`: `SUPPORTED_LOCALES` in `src/shared/i18n/locales.ts`) in the same PR.** Don't wait to be asked; don't leave it for a follow-up.

- Catalogs: `src/shared/i18n/locales/<locale>/<namespace>.json`, ICU MessageFormat. In components: `const { t } = useTranslation('<namespace>')` from `src/renderer/lib/i18n.ts`. Plurals and variables go in the message (`{count, plural, one {…} other {…}}`), never in code.
- After changing any catalog, run the `/i18n-sync` skill (or translate by hand using `docs/i18n/glossary.md`), then `npm run check:i18n -- --write-lock`. `npm run check:i18n` must pass: it fails on missing, extra, mismatched, unlocked or **stale** translations (English edited without updating the others), and on new hard-coded English in `src/renderer`.
- When you move hard-coded strings into catalogs, lower the ratchet: `npm run check:i18n -- --update-baseline`.
- Tests run in English. Full guide: [docs/i18n/README.md](docs/i18n/README.md).

### Renderer component layering

- **`components/ui/`** — pure primitives (buttons, inputs, cards, menu/modal primitives, pills, spinners). No product-specific logic.
- **`components/`** — reusable app-level compositions (`OverflowMenu`, `ConfirmModal`, `TaskMenu`) that combine primitives with Cowork icons/labels/patterns.
- **Feature folders** (`rail/`, `task/`, `project/`, etc.) — domain-specific components. Prefer shared `Menu` or `OverflowMenu` over hand-rolling portals/outside-click/keyboard handling.

## Misc

- DevTools: `ANTON_DEVTOOLS=1` (unpackaged runs; a packaged build deletes it at start) or Cmd+Option+I (auto-open removed).
- Debug Electron with DevTools open from start: `npm run dev:debug`.
- Renderer build-time globals: `__APP_VERSION__`, `__GIT_HASH__`, `__BUILD_TIME__` (baked by Vite).
- Build target toggle: `BUILD_TARGET=web vite build src/renderer` for web SPA.
- The sidebar's workspace selector sits at the bottom, with the account row, and draws
  nothing until the organization has two workspaces: one workspace means nowhere to move
  to, so a first-time reader is not asked what a workspace is. It is gated server-side on
  top of that, not by a build flag: auth's `authorization_ui` Statsig gate, read by
  cowork-server and passed to the renderer in `/api/v1/hub/workspaces/`. To develop against
  it, set `COWORK_HUB_WORKSPACES_FORCE_ON=true` on the sidecar (ON only; it cannot switch the
  surface off), and use an org with two workspaces. Details in the README under "The MindsHub
  workspace selector".
- Code mode is on unless `COWORK_CODE_MODE_AVAILABLE=false` (`main/preload.ts` reads it into `codeModeAvailable` on the bridge; `platform/host.ts` mirrors it and is false on web).
- Step-by-step voice mode is off unless `COWORK_VOICE_STEP_MODE=1` (`main/preload.ts` reads it into `voiceStepMode`; `platform/host.ts` mirrors it, false on web and older shells). On, a computer request in a call goes to the server's `/voice/step` picker and runs through `lib/voice/stepTurn.js`; a multi-step pick goes the usual way.
- The voice step loop is off unless `COWORK_VOICE_LOOP=1` (`main/preload.ts` reads it into `voiceLoop`; `platform/host.ts` mirrors it). On, every computer request in a call is a goal run one step at a time by `lib/voice/stepLoop.js`: the server's `/voice/next` gets the goal, the screen and the steps so far, and answers one next step, which runs through main's `run_actions` and is checked against the next read. It takes the place of step mode.
- With the loop on, `COWORK_VOICE_COMPUTER_API=1` (`voiceComputerApi` on the bridge and in `platform/host.ts`) runs it over the world map instead: each turn sends `map` (computer-map.1, main's `map` op) to `/voice/next` and runs the answer, one computer-api.1 tool call, through main's `api_call` op, checked by the map read after it.
