# Environments and build channels

## Environments

MindsHub Cowork runs in several contexts. The React SPA is identical across all of them — only the shell and server lifecycle differ.

| Environment | Frontend | Backend | How to run |
|-------------|----------|---------|------------|
| **Local dev (Electron)** | Vite dev server on `:5173` | `uv run cowork-server` from sibling source dir | `npm run dev` |
| **Local dev (web)** | Vite dev server on `:5173` | `uv run cowork-server` from sibling source dir | `npm run dev:web` |
| **Packaged Electron** (macOS/Windows) | Bundled or OTA-cached React build | `cowork-server` binary via `uv tool install` from PyPI | Download from [downloads.mindshub.ai](https://downloads.mindshub.ai) |
| **Docker** (web deployment) | Static files served by uvicorn | `cowork-server` installed in `/opt/venv` | `docker build` + `docker run` |

---

### Docker builds with a supplied dependency lock

For an exact server environment, put a hashed `requirements.lock` and Git source
identities in [`server-lock/`](../server-lock/README.md), then run:

```bash
docker build --build-arg COWORK_SERVER_LOCK=true -t cowork:locked .
```

The contract selects both server and anton, replacing the ordinary version/ref
arguments. Registry packages install from exact hashed wheels before either app
is imported. The installer checks the complete environment, source commits,
dependency compatibility, and the PyJWT security floor. A missing artifact or a
mismatch fails the build; it does not select a newer package. Change the supplied
contract explicitly when updating dependencies.

Builds without `COWORK_SERVER_LOCK=true` select a server version or Git ref and
consume that release's dependency contract, as described in [Server release dependencies](#server-release-dependencies).
Git build backends, apt packages, and the frontend have separate build inputs.

## Build Channels

The *Environments* table above covers **how** you run the app. A build **channel** (or "kind") covers **which env it targets and where it stores its data**. Every launch resolves to one of four kinds. [`src/main/channels.ts`](../src/main/channels.ts) is the source of truth: its `CHANNELS` table maps each kind to a data home, API host, and default sidecar branch, and every other layer derives from it.

| Kind | User-facing name | Data home | API env | Source | Produced by |
|------|------------------|-----------|---------|--------|-------------|
| `dev` | MindsHub Cowork (Dev) | `~/.cowork-dev` | **staging** (`api.staging.mindshub.ai`) | your working tree | `npm run dev` — a runtime kind, never a shipped installer |
| `preview` | MindsHub Cowork (Preview) | `~/.cowork-preview` | **staging** | the PR branch | CI per-PR installer, for testers |
| `stable` | MindsHub Cowork (**Staging**) | `~/.cowork-stable` | **staging** | `staging` | CI rolling installer |
| `prod` | anton | `~/.cowork` | **prod** (`api.mindshub.ai`) | `main` | released installer from [downloads.mindshub.ai](https://downloads.mindshub.ai) |

**How the kind is decided** ([`resolveBuildKind`](../src/main/cowork-home.ts)): a `COWORK_BUILD_KIND` env var wins if set; otherwise any **unpackaged** run is `dev`; otherwise the kind comes from the bundled `build-config.json`, and an absent config falls back to `prod`. So `dev` only exists when you run from source — it is never packaged into a distributed installer. CI stamps `build-config.json` with `preview`, `stable`, or `prod` when it packages those.

> **Ordinary local `pack` / `dist` produce a prod package.** `npm run pack` and `npm run dist` bundle the checked-in `build-config.json` (`{"buildKind":"prod"}`) as-is — nothing stamps it — so the launched app resolves the `prod` kind and uses the `~/.cowork` home and the prod API. Setting `COWORK_BUILD_KIND` for the pack does **not** make a non-prod package: the env var is never written into the bundle, and `pack`'s plain `electron-builder --dir` also skips the per-kind bundle identity applied by `scripts/run-electron-builder.mjs`. So `COWORK_BUILD_KIND=stable npm run pack` yields a prod-identity bundle that still resolves `prod` at launch, while a staging `VITE_MINDS_API_URL` bakes the staging host into the renderer — a prod-home app talking to staging. A real non-prod **package** is a CI-only path (CI writes `build-config.json` with the target kind and runs the identity-aware packaging scripts). To exercise a non-prod kind locally without packaging, run from source (`npm run dev` = the `dev` kind), or launch the packaged binary with `COWORK_BUILD_KIND` set in its environment — that runtime env var *does* win in `resolveBuildKind`, overriding the prod bundle onto the non-prod home and keychain (pair it with a matching baked `VITE_MINDS_API_URL` so the API host agrees).

Things that trip people up:

- **"Staging" is the `stable` kind.** The internal name is `stable` and its home is `~/.cowork-stable`. Users see the label "Staging", and it targets the staging env. The name is historical.
- **Only `prod` talks to production.** The other three kinds target `api.staging.mindshub.ai`. Keycloak follows the API host (`api.X → auth.X`), so their auth resolves to `auth.staging.mindshub.ai`. A bare dev run must never authenticate against prod. No build targets a `dev` API env — that realm is effectively dead.
- **`prod` keeps the historical paths.** Its home is `~/.cowork` and its Electron userData name stays `anton`, never re-set. Every other kind uses `~/.cowork-<kind>` and its own userData name.

### Where each channel saves its data

A channel's state is not all under one folder. It spreads across several locations, each keyed on the build kind so channels never clobber each other. Non-prod kinds keep their state under (or near) `~/.cowork-<kind>`; prod keeps every historical global location, byte-for-byte unchanged. Paths below are for macOS.

| Location (non-prod / prod) | What lives there | How it's isolated |
|----------------------------|------------------|-------------------|
| **Data home** — `~/.cowork-<kind>` / `~/.cowork` | SQLite `cowork.db`, `.env`, `state.json`, `.master_key`, and the `projects/` `files/` `skills/` `data-vault/` trees ([full layout](https://github.com/mindsdb/cowork-server#data-layer)) | `COWORK_HOME` |
| **uv tool install** — `~/.cowork-<kind>/uv/` / `~/.local/{share/uv,bin}` | The `cowork-server` + `anton-agent` Python sidecar (binary + venv). Beside the `tools/` folder, never inside it: `.cowork-release-contracts/`, the release installer's rollback snapshots ([`install_release_server.py`](../scripts/install_release_server.py)). uv reads every folder in `tools/` as a tool, and `uv tool list` fails on one it can't name | `UV_TOOL_DIR` / `UV_TOOL_BIN_DIR` |
| **Server logs** — `~/.cowork-<kind>/logs/` / `~/Library/Logs/anton` | `cowork-server.log` | Non-prod redirects to the data home |
| **Electron userData** — `~/Library/Application Support/<app name>` (prod = `anton`) | Renderer `localStorage` (terms consent, UI prefs); the MindsHub refresh token (`mindshub-refresh.bin`, encrypted with safeStorage on every platform); on macOS the `keychain-unavailable` marker | `app.setName` per kind |
| **MindsHub refresh token** — userData `mindshub-refresh.bin`; fallback `~/.cowork-<kind>/refresh-token.dat` / `~/.cowork/refresh-token.dat` only while safeStorage is unavailable | The Keycloak refresh token. On macOS a refused Keychain prompt writes userData `keychain-unavailable` and keeps that install on the fallback file without asking again; delete the marker to use the Keychain again | userData (secure file) / `COWORK_HOME` (fallback) — see [`token-store.ts`](../src/main/token-store.ts) |
| **OTA UI cache** — non-prod: `~/.cowork-<kind>/ui-cache` / prod: userData `ui-cache/` | Hot-swapped renderer bundle | `COWORK_HOME` (non-prod) / userData (prod) — see [`ui-updater.ts`](../src/main/ui-updater.ts) |
| **Shell-update downloads** — `~/Library/Caches/anton-updater-{prod,stable}` | electron-updater's pending shell installer (**prod + stable only**; other kinds have no shell auto-update) | Per-channel cache dir name, in the OS cache root — not userData |
| **OS keychain** — service `cowork-oauth-<kind>` / `cowork-oauth` | Connector OAuth refresh tokens | Per-kind service name |
| **Legacy `~/.anton`** | Pre-channel global config (`.env`, `state.json`); still read as a fallback and migrated into the prod home once | prod only |

The packaged bundle identity (`appId`, `productName`, icon, Linux package name) is also set per kind at build time (`scripts/channel-identity.mjs`), so non-prod builds install as distinct apps beside prod.

Everything under the `~/.cowork-<kind>` home — the data home, uv install, and non-prod server logs — is identical on every OS; only `~` resolves differently. The three OS-managed locations follow each platform's convention:

| Location | macOS | Windows | Linux |
|----------|-------|---------|-------|
| Electron userData | `~/Library/Application Support/<app name>` | `%APPDATA%\<app name>` | `~/.config/<app name>` |
| prod server log (`getPath('logs')`) | `~/Library/Logs/anton` | `%APPDATA%\anton\logs` | `~/.config/anton/logs` |
| Shell-update cache (`anton-updater-<channel>`) | `~/Library/Caches` | `%LOCALAPPDATA%` | `~/.cache` |
| Keychain / secret store | Keychain | Credential Manager (DPAPI) | Secret Service (libsecret) |

The [fresh-install reset function](development.md#fresh-install-reset-macos) wipes all of these locations; use it as a checklist of everywhere state hides.

> **Caveat — standalone `cowork-server` defaults to prod.** The Electron shell enforces the home split by injecting `COWORK_HOME`. A `cowork-server` launched outside the desktop app — a bare `uv run cowork-server`, or an Alembic command — inherits no `COWORK_HOME` and silently targets the **prod** home `~/.cowork`. Set the target explicitly before any standalone DB or migration work: `COWORK_HOME=~/.cowork-dev` (or `DATABASE_URI=sqlite:///$HOME/.cowork-dev/cowork.db`). Back up the target `.db` first.

## Server release dependencies

Fresh installs, updates, repairs and rollback use `scripts/install_release_server.py`. It reads the exact dependency contract embedded in the selected server wheel, or from the same resolved Git commit. It verifies the server wheel against PyPI's SHA-256, checks that the complete dependency set resolves without additions, then verifies the installed versions and source identity. An unavailable pin or missing contract fails the operation.

On Windows the app also hands the consumer the public root certificates bundled with Electron's Node (`tls.rootCertificates`), and the consumer trusts them beside the Windows certificate stores. Python on Windows sees only the roots Windows has already downloaded, and Windows downloads a missing root only when a program verifies through Windows, so a fresh machine couldn't verify PyPI or GitHub. Certificate checks stay on, and roots an organization installs in the Windows store keep working. macOS and Linux keep their platform roots alone. The `release-server-install` Windows jobs remove the same `ON_DEMAND_ROOTS` from the runner and make real downloads with and without the bundle. A download that verifies without the bundle fails the job and names the root that verified it, which then joins `ON_DEMAND_ROOTS`.

Anton and registry dependencies move through a reviewed server release. A standalone Anton PyPI upload no longer changes an installed server. Normal application updates still select the build's stable or prerelease stream; selecting a release also selects its reviewed dependency set.

Before replacing a healthy older installation that has no contract, the consumer retains its actual versions, official Git identities and server wheel for repair or rollback. This local snapshot is never used to invent a fresh installation. A healthy custom source that cannot be preserved stops migration before replacement. A broken installation keeps its last saved snapshot. Registry wheels and Git source still depend on uv's local cache for fully offline restoration.

Desktop `uv tool install` enforces exact versions and checks the resulting inventory; it does not provide dependency-hash enforcement. Docker's native installer additionally uses `--require-hashes --no-deps --only-binary :all:` for registry packages. An explicit `ANTON_REF` selects code at one Git commit while retaining the server's registry versions. Preflight checks that source against the server's original Anton version requirement and the reviewed registry dependencies before replacing the environment. The supplied `server-lock/` Docker option continues to enforce its complete independent requirements and source contract.

For a dependency update, review and publish the upstream server lock and its generated export, then select that server release. For a complete supplied Docker lock, regenerate and review it before rebuilding. Source-only releases never refresh either selection. Python, build backends, npm's existing lockfile and operating-system packages have their own update policies.

`COWORK_SERVER_PACKAGE` and its optional `ANTON_PACKAGE` remain explicit development overrides. They bypass the release consumer and resolve the developer's custom source. A packaged build deletes both from its environment at start, so they work only in an unpackaged run. The deprecated `scripts/install-anton.sh` refuses installation; use Anton's release installer or this application's server installer.
