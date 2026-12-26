# Desktop builds and releases

We ship macOS and Windows installers and an unsigned Linux `.deb` (amd64 and arm64) built on every staging and prod run and on a PR with the `build-linux-deb` label, with no apt repository or update feed.

> This section applies to the **packaged Electron app** (macOS `.pkg` / Windows `.exe`). Not relevant for local development or Docker deployments.

## Releasing

The single source of truth for the app version is [`package.json`](../package.json) (`"version"`).

1. Open a PR that bumps `"version"` in `package.json` (e.g. `2.0.5` → `2.0.6`).
2. Merge to `main`.
3. [`.github/workflows/prod-build-deploy.yml`](../.github/workflows/prod-build-deploy.yml) automatically creates the git tag and GitHub release, then cuts the installers from it in the same run via [`build-installers.yml`](../.github/workflows/build-installers.yml), which builds, signs, and uploads them to S3.

**Don't:**
- Create GitHub releases manually — the `v*` tag namespace is locked via a repo ruleset.
- Push `v*` tags directly — same protection applies.
- Edit `"version"` in `package.json` outside a dedicated bump PR — keep version bumps small and reviewable.

A PR that changes anything under [`.github/`](../.github/) needs an approval from `@mindsdb/infrastructure`. An organization ruleset requires it on `staging` and `main`.

For hotfixes or out-of-band releases, coordinate with `@mindsdb/infrastructure` to bypass the tag ruleset. The prod upload job still verifies `package.json` version matches the release tag.

## Building locally

```bash
# macOS — unsigned DMG (universal: x64 + arm64)
npm run dist:mac

# macOS — .app only, no DMG (faster, unsigned)
npm run pack

# Windows — NSIS installer (x64)
npm run dist:win
```

Prerequisites: Node.js 18+, npm. For signed builds: Apple Developer certificates (macOS) or EV code signing certificate (Windows).

### Building from local uncommitted source (via parent Makefile)

When working in the `minds-platform` superproject, use `make pack-local` instead of `npm run pack`. It installs `cowork-server` from the local `backend/core_api/` directory (no push required), builds to `/tmp` to avoid the iCloud re-tagging codesign failure, then copies the result to `frontend/release/mac-arm64/`.

```bash
# from the minds-platform root:
make pack-local
# launch the built app with local server (auto-update disabled):
COWORK_SERVER_DISABLE_AUTOUPDATE=1 open "frontend/release/mac-arm64/MindsHub Cowork.app"
```

> **iCloud builds** — If the repo lives under `~/Documents` (iCloud Drive), `npm run pack` fails with `resource fork, Finder information, or similar detritus not allowed` during codesign. Build to `/tmp` manually:
>
> ```bash
> PATH="/opt/homebrew/opt/node@20/bin:$PATH" \
>   npx electron-builder --mac --arm64 --config.directories.output=/tmp/minds-build
> cp -R /tmp/minds-build/mac-arm64 release/
> ```

## Code signing

<details>
<summary>macOS Code Signing + Notarization</summary>

### 1. Get certificates from Apple Developer portal

You need two certificates:

- **Developer ID Application** — signs the app binary
- **Developer ID Installer** — signs the DMG/pkg (optional but recommended)

```bash
security find-identity -v -p codesigning
# Should show: "Developer ID Application: Your Org (TEAMID)"
```

### 2. Set environment variables

```bash
# Option A: Apple ID + app-specific password
export APPLE_ID="your@email.com"
export APPLE_APP_SPECIFIC_PASSWORD="xxxx-xxxx-xxxx-xxxx"  # Generate at appleid.apple.com
export APPLE_TEAM_ID="YOUR_TEAM_ID"

# Option B: API key (recommended for CI)
export APPLE_API_KEY_ID="XXXXXXXXXX"
export APPLE_API_KEY_ISSUER="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
export APPLE_API_KEY="/path/to/AuthKey_XXXXXXXXXX.p8"
```

### 3. Build signed + notarized

```bash
npm run dist:mac
# electron-builder will: sign -> notarize -> staple -> create DMG
```

The `electron-builder.yml` config and `scripts/notarize.js` hook are already included in this repo. The hardened-runtime entitlements (`build/entitlements.mac.plist`) are required because Electron uses JIT and dynamic linking. They grant neither `allow-dyld-environment-variables` nor `disable-library-validation`, so the app and its helpers load only libraries signed by the same team (see [Release hardening](#release-hardening)).

### Troubleshooting

```bash
codesign -dv --verbose=4 "release/mac-universal/MindsHub Cowork.app"
xcrun stapler validate "release/MindsHub Cowork-0.1.0-universal.dmg"
```

</details>

<details>
<summary>Windows Code Signing</summary>

### Option A: EV Certificate (USB token)

```bash
export CSC_LINK="/path/to/certificate.pfx"
export CSC_KEY_PASSWORD="your-password"
npm run dist:win
```

### Option B: Azure Trusted Signing (cloud-based, recommended for CI)

See `scripts/azure-sign.js` for the signing hook configuration.

### Option C: Self-signed (dev/testing only)

```powershell
$cert = New-SelfSignedCertificate -Subject "CN=Cowork Dev" -Type CodeSigningCert -CertStoreLocation Cert:\CurrentUser\My
Export-PfxCertificate -Cert $cert -FilePath cowork-dev.pfx -Password (ConvertTo-SecureString -String "password" -Force -AsPlainText)
```

> Self-signed apps trigger SmartScreen warnings. Only EV certs or Azure Trusted Signing build SmartScreen reputation.

</details>

## Release hardening

A packaged build closes the ways a program running as the user could start the app's own binary and load code of its own into it.

- **Electron fuses.** `electronFuses` in `electron-builder.yml` writes five fuses into every packaged build before signing, on both slices of the universal macOS app. `runAsNode`, `enableNodeOptionsEnvironmentVariable` and `enableNodeCliInspectArguments` are off. `enableEmbeddedAsarIntegrityValidation` and `onlyLoadAppFromAsar` are on. `grantFileProtocolExtraPrivileges` stays at Electron's default (on): with it off, Electron no longer serves `app.asar` over `file://`, and the main window loads its renderer that way, so it can go off only once the renderer loads through a custom scheme. `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS` and `--inspect` have no effect. On macOS and Windows, Electron checks the archive header against the packaged hash when it opens `app.asar` and verifies file contents as it reads them. Linux builds use `onlyLoadAppFromAsar`; Electron provides embedded archive integrity checks on macOS and Windows only. `resetAdHocDarwinSignature` re-signs an unsigned local build ad hoc, so it still launches on Apple Silicon. `scripts/release-fuses.mjs` holds the expected values, and `src/main/release-hardening.invariant.test.ts` pins the config to them. To read a build's fuses, use `npx @electron/fuses read --app <path>`. On a universal app, that reads only the first slice, and `checkFuses` in `scripts/release-fuses.mjs` reads every slice.
- **Entitlements.** The app and its helpers are signed without `allow-dyld-environment-variables` and `disable-library-validation`.
- **Launch switches.** A packaged build exits at start, before any window exists, when its command line carries a switch that hands it or its traffic to whoever started it. The list is `DENIED_LAUNCH_SWITCHES` in `src/main/launch-guard.ts`. It holds `--remote-debugging-port` and `--remote-debugging-pipe`, the switches that start a caller-chosen program in place of a child process, and the switches that expose the app's HTTPS traffic. It also holds `--host-rules` and `--host-resolver-rules`, which redirect the app's requests, `--disable-web-security`, which turns off the same-origin policy, and `--js-flags`, which passes the caller's flags to V8. The tracing switches `--trace-startup`, `--trace-config-file`, `--trace-perfetto-config`, `--trace-perfetto-config-file`, `--enable-tracing`, `--trace-to-console` and `--enable-background-tracing` are on the list too: with the `netlog` category, a trace writes the app's request headers, tokens included, to a file or the console the caller names. For the same reason, the build refuses an `--enable-features` value that names `EnablePerfettoSystemTracing` (`DENIED_LAUNCH_FEATURES`), which hands a trace to a system tracing service; other features stay allowed. The build also refuses a `--proxy-bypass-list` that removes Chromium's loopback exemption (`<-loopback>`): the local server speaks plain HTTP on loopback, so a proxy would read its traffic. Other proxy switches and bypass lists stay allowed. It also refuses `NODE_USE_ENV_PROXY=1`: Node reads it before the main script runs, and with `HTTP_PROXY` it would send main's own requests to the local server through that proxy. A refused launch writes its reason line and a diagnostic line to stderr, appends the diagnostic to `launch-guard.log` in Electron's logs folder (`app.getPath('logs')`, read before the app sets its name: `~/Library/Logs/<package name>` on macOS), and exits with status 1. For a prod build, that is the folder Help → "Reveal Logs in Finder" opens ("Show Logs in Explorer" on Windows, "Show Logs in File Manager" on Linux). A staging or preview build's Help item opens the `logs` folder under its own Cowork home instead, so look for `launch-guard.log` in Electron's logs folder. The same `<-loopback>` rule can also arrive through an operating system proxy setting or a proxy environment variable, and either can change while the app runs. So the main window's token listener asks the session how it routes each request to the local server, as its last check before it adds the bearer token and the window proof, after any wait for a server start (`src/main/loopback-proxy.ts`). When the route is anything but `DIRECT`, the listener cancels the request and logs the `ERROR` diagnostic `launch_guard_refused_loopback_proxied`, once per session. An ordinary manual or PAC proxy keeps loopback `DIRECT`, and the window's own `file://` load never waits on a proxy lookup. At start, the build also deletes `SSLKEYLOGFILE` and `NODE_TLS_REJECT_UNAUTHORIZED` from its environment. It removes `PYTHONPATH`, `PYTHONHOME`, and `PYTHONPLATLIBDIR` before Python can use them to locate modules. It deletes the development overrides that choose the local server, what gets installed and where tokens go as well (`UV_TOOL_DIR`, `UV_TOOL_BIN_DIR`, `COWORK_SERVER_DIR`, `COWORK_SERVER_PACKAGE`, `ANTON_PACKAGE`, `COWORK_SERVER_REF`, `ANTON_REF`, `COWORK_SERVER_CHANNEL`, `COWORK_SERVER_MIN_VERSION`, `MINDS_API_HOST`, `AUTH_SERVICE_BASE_URL`, `COWORK_TURN_AUTH_INTERNAL_BASE_URL`, `ENV`, `POD_NAMESPACE`, `NAMESPACE` and `ANTON_DEVTOOLS`), so it uses the values baked in at build time or the local server's own defaults. `AUTH_SERVICE_BASE_URL`, `COWORK_TURN_AUTH_INTERNAL_BASE_URL`, `ENV`, `POD_NAMESPACE` and `NAMESPACE` choose the host that receives the user's MindsHub credential from the local server. The local server's settings read the two auth-base names in any letter case, because they fold names with Python's `str.lower()`. On Windows Python's `os.environ` also upper-cases every name it stores, so there `ENV`, the namespace names and every other listed name match any spelling that upper-cases to them, such as one with a dotless i, a long s, `ß` or a ligature. So the build deletes every spelling whose upper-cased, then lower-cased form is a listed name, such as `auth_service_base_url` or `AUTH_SERVıCE_BASE_URL`. Without an inherited `ENV`, the server gets the `ENV` of the build's own channel. The processes the server starts, the agent's commands included, inherit its environment, so they never get an inherited value of these names, only the ones the build sets, such as its channel's `ENV`. The build deletes them from the app's own environment, so every process the app starts goes without them too: Code mode terminals, git and the other tools the app runs never see an `ENV` or a namespace the app inherited. The build also deletes the names that decide what the local server's TLS trusts and checks: the CA names (`SSL_CERT_FILE`, `SSL_CERT_DIR`, `REQUESTS_CA_BUNDLE` and `CURL_CA_BUNDLE`), `ANTON_MINDS_SSL_VERIFY`, which turns off the check on the server's calls to the MindsHub publisher, and `OPENSSL_CONF` and `OPENSSL_MODULES`, which make the server's OpenSSL load a config and modules of the caller's choosing. It deletes `ANTON_PUBLISH_URL` too, which picks the host that receives the saved MindsHub key when the server publishes without the app's sign-in. Agent code runs as the person and can set the environment the app's next launch inherits, with `launchctl setenv` on macOS or `setx` on Windows, so with a root of its own and a proxy it would read every call that carries the user's credential. The local server trusts the operating system's root store instead, and the build tells uv to use that store too: on a network that inspects TLS, the network's root goes in the system store, where IT usually installs it. The proxy names (`HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` and `NO_PROXY`) stay, because a network can need a proxy to reach MindsHub at all, and without a root of the caller's a proxy carries only encrypted traffic. Code mode terminals and the agent's commands go without an inherited CA name too: pip, uv and the Node programs the server starts trust the system store, and a tool that trusts only its own bundle, such as Python's `requests`, no longer gets one from the app. A developer sets these overrides only for `npm run dev`, which keeps them. `SCRUBBED_LAUNCH_ENV` in `src/main/launch-guard.ts` holds the list. The only exception to the refusals and to the route check is a run whose Node inspector is active, which only a copy with the inspector fuse turned back on can reach. To debug, use `npm run dev` or `npm run dev:debug`.
- **HTML lint mode.** anton checks generated pages by running this binary with `ANTON_HTML_LINT_TARGET`. The app runs its own lint runner (`src/main/html-lint-runner.ts`) and ignores `ANTON_HTML_LINT_RUNNER`. The lint window serves a file target from its own folder through a lint-only scheme, so module scripts and `fetch` of sibling files work as they do in the app's viewer. The folder sits under `cowork-lint://artifact/page/`, not at the origin root, so a root-absolute reference such as `/app.js` fails the lint as it fails in the viewer. An unpackaged run is a bare Electron, so the app names its own entry point to the server in `ANTON_HTML_LINT_APP`. A packaged build sets that name empty, so an inherited value never reaches the signed binary's command line.
- **Certificates.** With the `nodeOptions` fuse off, Electron removes `NODE_EXTRA_CA_CERTS` from the environment. Desktop main's own Node HTTPS clients trust the operating system's root store, and the Node programs the server starts get `NODE_USE_SYSTEM_CA=1`, so a corporate root installed in the system store keeps working for them. The Python server trusts the system store too (`truststore`, at `cowork-server`'s start), and a packaged build sets `UV_TLS_CA_STORE=system` for uv. It also sets `UV_SYSTEM_CERTS=1` and `UV_NATIVE_TLS=1` for older uv installations. This allows uv to verify server and package downloads using the organization's roots. The separate Python installer downloads release metadata and wheels before the server starts. On packaged macOS builds, the app supplies that installer with the system roots and the public roots bundled with Electron. A packaged build deletes `SSL_CERT_FILE`, `SSL_CERT_DIR`, `REQUESTS_CA_BUNDLE` and `CURL_CA_BUNDLE` at start (see Launch switches), so a root reaches it only through the system store. An unpackaged run keeps them, and the server honors them as well as the store; on Linux, `SSL_CERT_FILE` and `SSL_CERT_DIR` also replace the paths Node reads the system store from there. The server sends its HTTPS through an `HTTPS_PROXY` the app inherits, in either kind of run.
- **CI.** The macOS and Windows builds run `scripts/release-app-check.mjs` on the app before upload: the fuses, and on macOS the entitlements. The macOS and Windows setup smokes run the same checks on the installed app. They then launch the installed app with a throwaway profile: it exits 1 on `--host-rules`, ignores `ELECTRON_RUN_AS_NODE`, and keeps running after a plain launch. Only then do they turn the inspector fuse back on in a copy of the app, which they re-sign ad hoc on macOS, and drive that copy with Playwright. The nightly pack smoke checks the fuses of an unsigned `--dir` build.

Known limits:

- The Windows installer installs per user by default, so a program running as the user can rewrite the installed `.exe`, fuses included. On macOS, the `.pkg` postinstall hands the whole app bundle to the console user when that user is an admin (`chown -R "$user:staff"` in `build/pkg-scripts/postinstall`), so the app can update without a password prompt. For an admin, the app, its `Info.plist` and `app.asar.unpacked` are then user-owned, and macOS App Management is the only barrier to a program that changes them. A standard user's install stays root-owned.
- `app.asar.unpacked` falls outside asar integrity. It holds only native files: the `.node` modules, node-pty's `spawn-helper` and the other files the app runs by path. The modules' JavaScript sits inside `app.asar`. On macOS, library validation checks only the Mach-O files the app loads, so it covers the `.node` modules and nothing else in that folder.
- An older bundle MindsDB signed can be put back in the UI cache, as long as it is newer than the bundled renderer.

### Driving a packaged build with Playwright

Test automation can't drive an installed build. The launch guard refuses `--remote-debugging-port`, and the inspector fuse keeps Node's inspector off, which Playwright's `_electron.launch` waits for. Automation drives a copy instead, which `npm run inspectable-copy` makes from the installed app:

```bash
npm run inspectable-copy -- "/Applications/MindsHub Cowork (Staging).app" ~/cowork-qa
```

On Windows, pass the installed `.exe`, for example `"$env:LOCALAPPDATA\Programs\anton\MindsHub Cowork (Staging).exe"`.

The script (`scripts/inspectable-copy.mjs`, the same code the setup smokes run) checks that the installed app carries the release fuses. It copies the app into `<folder>/app` and turns the inspector fuse back on in the copy alone, and on macOS it signs the copy again ad hoc. It checks that the copy differs from the release in that one fuse, and it leaves the installed app as shipped. It also sets up a test profile in `<folder>/profile`, kept across runs. In the `.env` of every account the profile holds, it turns off shell auto-update and pins the UI version, so the build under test stays the same during a run. The app reads `.env` from the signed-in account's own folder, so run the script again after a new test account first signs in. It prints the copy's executable, its build kind, and the environment and arguments that run it in that profile:

```js
const { executable, env, args } = JSON.parse(printed);
const app = await _electron.launch({ executablePath: executable, env: { ...process.env, ...env }, args });
```

Pass `env` as printed. It points the copy's home and temp folders into the profile and fixes the copy's build kind, so a `COWORK_BUILD_KIND` in your shell can't move it to another data home. Without it, the copy runs in your real profile and asks for the installed app's Keychain items, so deny those prompts. To refresh the copy after an update, delete `<folder>/app` and run the script again. A harness that starts the copy itself and attaches with `connectOverCDP` adds `--inspect=0` beside `--remote-debugging-port`. Without it, the copy refuses the switch as the installed app does. DevTools listens on `127.0.0.1` only.

The copy can't stand in for everything. On macOS it no longer carries MindsDB's Developer ID signature, so Keychain access, privacy permissions and auto-update don't behave as they do in the installed app. A test profile also has no connector OAuth client credentials, because the `.pkg` stages them under the user's real home. Test those on the installed app by hand. The script makes no copy on Linux.

## Updating the Icon

```bash
node scripts/generate-icon.js
```

Source SVG is in `assets/icon.svg`. The script renders to PNG then creates `.icns` (macOS) via `sips` + `iconutil`. Windows `.ico` is auto-generated by electron-builder.
