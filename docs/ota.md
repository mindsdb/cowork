# Over-the-Air Updates

MindsHub Cowork updates three independently-versioned pieces, each through its own mechanism, so most updates land without the user reinstalling anything:

- **UI** (React renderer) and **Server** (Python `cowork-server` sidecar) update fully over-the-air — no new `.dmg`/`.exe` needed. These two are **coupled** and auto-apply together at boot (server first, then UI).
- **Shell** (the Electron app binary — everything in `src/main/` and the preload) can't hot-update itself, but on stable/prod it no longer requires a hand reinstall: an `electron-updater` background download installs the new build on the next relaunch (ENG-850). A manually-downloaded installer remains the fallback (ENG-849). The shell is **independent** of the UI/server pair and always needs a restart to take effect.

That coupling split is why the user never sees a single combined "3 updates" prompt — the seamless UI/server pair and the restart-required shell are different surfaces. For *when* updates apply (boot vs. periodic checks, the server-down recovery exception, the `UI_UPDATE_MODE` escape hatch) and **what the user sees for each combination of pending updates**, see [docs/update-behavior.md](update-behavior.md).

UI OTA is gated by build kind (ENG-670): enabled in **`prod` builds only** — `stable`, `preview`, and `dev` builds always run their bundled renderer so testers see the branch under test.

## Server updates (source-aware)

The server updater detects how `cowork-server` was installed (from the tool venv's `direct_url.json`) and updates accordingly:

- **git install** — re-pulls the configured branch/tag HEAD for `cowork-server` **and** `anton` (trigger: changed remote commit SHA via `git ls-remote`)
- **PyPI install** — version comparison against [PyPI](https://pypi.org/project/cowork-server/), then `uv tool install --upgrade`

After an upgrade the server is restarted and probed via `/health` and an authenticated route; on failure the previous version is reinstalled automatically, and the rollback itself is health-verified (a still-broken rollback raises a critical notification rather than being reported as recovered). A new build that fails after migrating its database does not strand the previous one: cowork-server copies the database to `cowork.db.pre-migration` before a pending migration, and the app puts that copy back before the previous version starts (`src/main/migration-backup.ts`; see [docs/update-behavior.md](update-behavior.md#the-pre-migration-database-backup) for when it restores and deletes the copy). If the server is **down**, an available server update is applied immediately regardless of update mode — recovery, not routine maintenance. Set `COWORK_SERVER_DISABLE_AUTOUPDATE=1` to opt out.

See `src/main/server-updater.ts` for the implementation.

## UI updates (GitHub Releases)

The React UI updates via a separate public repo: [`mindsdb/antontron-releases`](https://github.com/mindsdb/antontron-releases). This avoids baking GitHub tokens into the app.

```
┌─────────────────────────────────────┐        ┌──────────────────────────────────┐
│  mindsdb/cowork (PRIVATE)           │        │  mindsdb/antontron-releases      │
│                                     │        │  (PUBLIC)                        │
│  source code lives here             │        │                                  │
│                                     │  push  │  GitHub Releases:                │
│  .github/workflows/publish-ui.yml ──┼───────▶│    ui-v2.26.7.16.1/…tar.gz      │
│                                     │        │                                  │
│                                     │        │  GitHub Pages (gh-pages branch): │
│                                     │        │    latest.json                   │
└─────────────────────────────────────┘        └──────────────────────────────────┘
                                                              ▲
                                                              │ HTTPS (no auth)
                                                              │
                                                 ┌────────────┴─────────────┐
                                                 │   MindsHub Cowork app       │
                                                 │   (every user's machine) │
                                                 └──────────────────────────┘
```

How it works:

1. Code is merged to `main` — **every** push to `main` runs the prod pipeline (`prod-build-deploy.yml`), whose `auto-release` job computes a CalVer version (e.g. `2.26.7.16.1`) via the shared `calver-release.yml` reusable in [mindsdb/github-actions](https://github.com/mindsdb/github-actions), tags it, builds the prod installer, and calls `publish-ui` with that exact version, so the UI bundle and the prod app installer always publish the **same** version
2. The `publish-ui` workflow builds the renderer (with the version baked into `__APP_VERSION__`) in one job. A second job, which holds only the signing key and installs nothing, signs it with `scripts/sign-ui-bundle.mjs`. It writes the signed file list (`ota-manifest.json` and `ota-manifest.sig`) into the bundle, packs the `.tar.gz`, and signs the tarball's SHA-256, the version and the server floor for `latest.json`
3. A third job uses the `RELEASES_TOKEN` to push the bundle as a GitHub Release and update `latest.json` on GitHub Pages, both on the public `antontron-releases` repo
4. The app checks `latest.json` at launch and every 4 hours (static file, no auth, no API rate limits)
5. An update is taken only if it passes the safety gates: `latest.json` carries a valid Ed25519 signature, the tarball matches the signed SHA-256, the extracted folder matches its signed file list, the signed version is strictly newer than the installed UI (no downgrades), the server-first coupling held (a failed server update defers the UI), and any declared `min_server_version` floor satisfied
6. **The update is applied automatically at boot** — the UI reloads silently, no user choice involved. There is no manual/auto setting in Settings anymore (ENG-858); `UI_UPDATE_MODE` in `~/.anton/.env` remains as an env-only support/QA escape hatch, not a user-facing preference. A mid-session periodic check (every 4h) still only surfaces a banner and never auto-applies, so a long-running session can always see and apply an update without an unplanned reload. A freshly-swapped bundle must finish loading within 15s or it is rolled back and quarantined. See [docs/update-behavior.md](update-behavior.md) for the full timing rules.

## Shell updates (auto-update / installer)

The Electron **shell** (`src/main/`, preload, native deps) can't hot-swap itself while running, so it updates one of two ways:

- **Automatic (ENG-850)** — packaged `stable` and `prod` builds carry a channel-specific [`electron-updater`](https://www.electron.build/auto-update) feed under `downloads.mindshub.ai/mindshub-cowork/updates/`. It checks at boot and every 4h — and every 30 minutes once a build is downloaded and waiting for a restart, so the pending installer can't go stale while the feed moves on — downloads the new build in the background, and installs it on the next relaunch (auto mode installs on a normal quit; the quit path first drains any in-flight UI/server apply so the two can't overlap). Enabled by default on both **stable** and **prod** (stable led the rollout ring); `SHELL_AUTO_UPDATE_ENABLED=false` is the emergency kill switch for either ring. `preview`/`dev` fail closed. A downloaded target is persisted so the next launch can detect and report a shell update that didn't actually apply. Signature/checksum failures are terminal for auto-update and fall back to the manual path.
- **Manual notice (ENG-849)** — a `prod`-only fallback (also shown when auto-update is disabled or has failed): the poll compares the installed shell CalVer against `shellVersion` in `latest.json` and, if newer, shows a dismissible "New version available — Download" banner (per-version dismissal) linking to the installer on `downloads.mindshub.ai`. **Detection only** — it never downloads or installs.

Both surface in the sidebar and in Settings → Updates, through the one update coordinator (`src/shared/update-coordinator.ts`) that also folds in the UI/server OTA state, so the two surfaces show the same banner and the same single Restart. See `src/main/shell-auto-update-runtime.ts` (auto-update state machine), `checkForShellUpdate()` in `src/main/updater.ts` (manual notice), and "The update coordinator" in `docs/update-behavior.md`.

### Publishing

| Trigger | When | Version |
| --- | --- | --- |
| **Push to `main`** (normal path) | Every merge — the release train's auto-release calls `publish-ui` | Canonical CalVer, identical to the prod installer (e.g. `2.26.7.16.1`) |
| **Manual dispatch** | [Actions UI](https://github.com/mindsdb/cowork/actions/workflows/publish-ui.yml) → Run workflow — re-publish/backfill | Entered version, or derived from `git describe` if empty |

The signing job runs in the `ui-signing` GitHub environment, which admits only `main`, so a dispatch from any other branch stops before it signs. The workflow checks for duplicate versions and skips if already published. Because the client refuses downgrades, un-shipping a bad bundle means publishing a **newer** fixed version, not re-pointing `latest.json` at an older one.

### Verifying a deploy

- **Manifest**: https://mindsdb.github.io/antontron-releases/latest.json
- **Release**: https://github.com/mindsdb/antontron-releases/releases
- **In the app**: Settings → Updates shows App, UI, and Server versions

## Security

- Every UI bundle is signed with **Ed25519** at release. The signing job holds `UI_SIGNING_KEY` and runs nothing but `scripts/sign-ui-bundle.mjs`. The app trusts only the public key in `src/main/ui-release-public-key.ts`, and the signer refuses a key whose public half differs from it. An unpackaged run (`npm run dev`, the e2e suites) also trusts `COWORK_OTA_TEST_PUBLIC_KEY`; a packaged build never reads it.
- At download, the app checks the signature on `latest.json`, then the tarball against the signed SHA-256 before extraction, then the extracted folder against its signed file list. A missing, changed or extra file, or a symlink, discards the update, and the app keeps the UI it has.
- Right before **every load** of the main window from the cache, the app checks the folder against its signed file list again and hashes every file. Every load means the first load, sign-out, a sign-in that changes the data root, View → Reload and Force Reload, and the page reloading itself. A slot that fails is deleted and the bundled renderer loads, so the next check downloads a clean bundle. The version and the server floor come from the signed manifest. The UI version the app reports is the version of the slot the window loaded, and only while the app can still read files from that slot. So it reports no UI version while the bundled renderer runs, after the app refuses the slot, and between an activation and the reload that follows it.
- While the window runs, a `file://` handler serves every file of the loaded update through `readServedUiFile` in `src/main/ui-updater.ts`. It returns a file only when its SHA-256 matches the manifest verified at that load. A changed file gets a 404, and the app refuses the slot, so the next load serves the bundled renderer. Files outside the UI cache pass through the handler unchanged. Chromium does not load a dedicated worker's script through that handler, so only the folder check before the load covers one. The renderer starts no worker today.
- Previous UI version kept on disk for automatic **rollback**; a bundle that fails its post-swap load check is rolled back and **quarantined** (never re-applied)
- A cache slot is served only when its signed version is strictly **newer than the bundled renderer**, so a stale or legacy cache can never downgrade the UI. A slot an older shell wrote from an unsigned bundle has no signed manifest, so it is deleted at the first launch. A slot an older shell took from a signed bundle also holds that shell's `.ota-meta.json`; the app removes that file once the signature checks out, and then checks the slot's files as usual.
- OTA runs only in `prod` builds; the gate fails safe to OFF if the packaged build kind is missing or unrecognized
- All downloads over HTTPS
- `RELEASES_TOKEN` only has write access to the public releases repo, and it can't publish a bundle the app accepts, because it never meets the signing key

## Boot sequence

```
App starts
  ├─ If DEV_MODE=full → load the bundled renderer, skip OTA
  │   (DEV_MODE=live loads the Vite dev server in an unpackaged run only)
  ├─ Load cached UI (instant, no network needed)
  │   └─ Served only if: OTA enabled (prod build) + signed manifest valid
  │      + signed version strictly newer than bundled + server-compat floor
  │      verified + every file matches the signed list (hashed now);
  │      otherwise the bundled renderer loads, and a slot that failed is deleted
  ├─ Start cowork-server (spawn process, poll /health while the child lives)
  └─ After renderer loads: boot update check (UI manifest + server, in parallel)
      ├─ apply now (server first, then UI, health-checked reload) — unless the
      │   UI_UPDATE_MODE=manual escape hatch is set (support/QA only), then banner only
      └─ then re-check every 4h (banner only, never auto-applies)
```

The app **never blocks on a network request** — it always loads immediately from cache or bundled files.

## File layout (on disk)

```
{userData}/ui-cache/            # prod; other build kinds use <cowork home>/ui-cache/
  current/              # Active renderer bundle, with ota-manifest.json and ota-manifest.sig
  staging/              # A download, checked before it replaces current/
  previous/             # Rollback copy
  rejected.json         # A version that failed its post-swap load check
```

On GitHub (`mindsdb/antontron-releases`):

```
gh-pages branch:
  latest.json           # { "version", "url", "sha256", "signed", "signature", ... }
                        # signed: base64 of {kind, schema, version, sha256, minServerVersion}
                        # signature: base64 Ed25519 signature over those bytes

GitHub Releases:
  ui-v1.2.0/
    ui-bundle.tar.gz    # The renderer build output, with its signed file list
```
