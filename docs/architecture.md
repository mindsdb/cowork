# Architecture

```
src/
  main/                  # Electron main process (Node.js)
    index.ts             # Window creation, IPC handlers, menu
    installer.ts         # First-run installer for cowork-server (uv; plus git + Xcode CLT on git-channel builds only)
    server-process.ts    # FastAPI sidecar lifecycle (start/stop/health)
    server-updater.ts    # OTA server update (PyPI check, upgrade, rollback)
    migration-backup.ts  # Puts a store's pre-migration database backup back after a failed start or rollback
    ui-updater.ts        # OTA UI update system (fetch, verify, cache, rollback)
    updater.ts           # Update orchestrator (couples server + UI, shell notice)
    shell-auto-update-runtime.ts # Shell (Electron app) auto-update via electron-updater
    preload.ts           # contextBridge — exposes antontron API to renderer
  renderer/              # React UI (bundled by Vite)
    App.tsx              # App flow: loading -> setup -> onboarding -> cowork
    CoworkApp.tsx        # Main chat-based cowork shell
    pages/
      Setup.tsx          # Install wizard with step progress
      Onboarding.tsx     # LLM provider selection (Anthropic / Minds)
    cowork/              # Shared SPA — never imports window.antontron
    platform/host.ts     # Shell abstraction (the only sanctioned bridge surface)
    styles.css           # Full dark theme
    global.d.ts          # TypeScript types for window.antontron API
  shared/
    ipc-channels.ts      # All IPC channel constants
assets/
  icon.png / icon.icns   # App icon (gradient cyan-to-purple "A")
```

## Key Design Decisions

- **FastAPI sidecar**: The Electron main process manages the [`cowork-server`](https://github.com/mindsdb/cowork-server) Python FastAPI backend on `127.0.0.1:26866`, installed from [PyPI](https://pypi.org/project/cowork-server/) via `uv tool install`. The renderer communicates exclusively through this HTTP API — there is no PTY or terminal emulator.

- **Minds integration**: The GUI replicates the `/connect` flow — lists minds via REST API, handles datasource selection (normalizes string/object refs), and writes non-credential config to `~/.cowork/.env`. The MindsHub credential itself is never written there; see [MindsHub credentials](mindshub.md#mindshub-credentials).

- **OTA updates**: The React UI and the Python backend update over-the-air (coupled, auto-applied at boot) without a new installer; the Electron shell auto-updates on stable/prod via `electron-updater`, installing on relaunch. See [Over-the-Air Updates](ota.md#over-the-air-updates).

- **Upload and request errors**: Cowork shows the server’s explanation when it supplies one. If a proxy returns HTTP 413 without an explanation, Cowork gives guidance in the current UI language. File uploads suggest picking a smaller file or sending fewer files together. Other requests, including text-only chats, suggest sending less content. Other statuses keep the caller’s fallback, such as “Upload failed (502)”. Creating a project still succeeds if its files are refused. cowork-server answers with a 4xx before it writes any file, so only a 4xx makes the toast say the files didn’t upload. After a 5xx, a dropped connection or an unreadable answer, the toast asks the user to check the project’s files before retrying. When an upload succeeds but the server reports a file it didn’t save, such as a dotfile, the new-project toast and the project files rail name that file.

## Loopback authentication

Desktop main passes the selected MindsHub API origin in the sidecar launch. Packaged builds use their baked API host or channel default. For an unpackaged development run, set `MINDS_API_HOST` in the launching shell to select a private gateway. A sidecar that supports this field uses it for account-authenticated inference and derives the publishing destination from it. Older sidecars need an update to enforce the selection.

The standard preview installer uses staging. To package the current Cowork PR against its own deployed MindsHub API, a `pull_request` workflow can call [build-installers.yml](../.github/workflows/build-installers.yml) with `build_kind: preview` and `minds_api_url: https://api-pr-cowork-${{ github.event.pull_request.number }}.dev.mindshub.ai`. The build verifies that exact origin against the PR ref before baking it into main and the renderer.

Desktop main makes three values fresh for every launch of the sidecar, each 32 random bytes in hex: the bearer token, the window proof and the app secret. It sets `COWORK_APP_SECRET_STDIN=2` in the sidecar's environment and writes the three as one JSON line to its stdin, `{"app_secret": …, "auth_token": …, "window_proof": …, "stdin_held_open": true, "minds_api_origin": …}`, and keeps stdin open until it stops the sidecar. A sidecar that reads `stdin_held_open` moves the pipe off its stdin before it starts any process and exits when the pipe closes, so it outlives a crashed or force-quit app by seconds at most. Such a sidecar lists `stdin-watch` in its `/health` capabilities. An older sidecar ignores the key and keeps the pipe on its stdin, so main closes the pipe once it answers, and its children never inherit a stdin that does not end. The values live only in desktop main's memory (`src/main/server-auth.ts`, `src/main/app-secret.ts`) and in the sidecar's: nothing writes them to disk or into a process environment, which the agent's code would inherit. cowork-server takes its bearer token from this line alone and removes any `COWORK_AUTH_TOKEN` line from `~/.cowork/.env`. A sidecar whose `/api/v1/health/` does not report `app_secret_protocol: 2` is incompatible, and the start fails, with no legacy fallback. A sidecar that refuses the hand-off exits with one line, `cowork-server: <problem>`, which the start error in the backend help panel repeats. Desktop main never adopts a running sidecar, since only one it spawned in this launch holds this launch's values:

- **Its own sidecar only.** Main records each sidecar it spawns, its process id, command and start time, in `.server_process.<key>.json` in the Cowork home, keyed on the app's userData folder (`src/main/server-record.ts`). At the next launch it stops that process and its children (its process group on macOS and Linux, its process tree on Windows), then spawns a fresh one. It stops it only while the record names this build's server command and the process is still the one it spawned: the pid and its recorded start time name one process, also after a version manager's shim `exec`s into the real program, and a record without a start time needs the process to still run the recorded command. A process whose start time or command line can't be read is left running, and its record is kept beside the new one, so the next launch checks it again. The sidecar gets SIGTERM first, and the pipe closes with it, so it drains for 1 s and ends its own children and tasks; what is left of its group goes after it. Main never stops a process it did not start: when anything else holds the sidecar's port at any address, another account's sidecar or a `cowork-server` started from a terminal included, a packaged build leaves it running and starts its own on a free port. A development build fails the start and names the holder instead, since Vite's proxy targets a fixed port. Later starts in the same app process keep the window's port and fail, naming the holder, while another process holds it.
- **Before either secret goes out**, the start checks that the `/health` answer proves this launch's app secret over a fresh challenge, and that the sidecar it spawned is the only process listening on the port (`src/main/server-os.ts`). A sidecar that binds its process id into the proof (`server_pid` and `app_secret_pid_proof`) must be the only listener; an older sidecar's listeners must belong to the process tree main spawned. A lookup that can't answer gets two retries, and the start error names the tool. On macOS, `lsof` run as this user lists no other user's socket, so the start also opens a fresh connection for every request to the port and drops every pooled one before the credentials go out. A start whose spawned process exits fails, whatever still answers the port. The sidecar's `/health` names no owner: the app stamps none, and the empty `OWNER` in the spawn environment outranks an `OWNER` line in a `.env` file.
- **One Cowork per build kind.** A second launch focuses the first window and exits (`app.requestSingleInstanceLock()` in `app.ts`), so it never starts a second sidecar or stops the first one's. A launch while the first one quits relaunches the app once the quit ends. A lock refused because the userData folder isn't writable shows an error naming the folder instead of exiting as if Cowork were open. The lock follows the userData folder, which each build kind has its own of, so a release build and a development build run side by side. Two development checkouts share the userData folder, the Cowork home (`~/.cowork-dev`) and port 26866, so a second one needs its own `COWORK_DEV_HOME`, `COWORK_SERVER_PORT` and `VITE_RENDERER_PORT`. An unpackaged run with `COWORK_DEV_HOME` keeps its userData folder, and so its lock, in `<COWORK_DEV_HOME>/electron` unless `--user-data-dir` names another (`devUserDataDir` in `src/main/cowork-home.ts`).

`src/shared/server-launch.ts` holds the flag, the protocol number and the header name, which cowork-server's `cowork/app_secret.py` mirrors.

- **Bearer token**: the session's one `onBeforeSendHeaders` listener (`src/main/server-token-listener.ts`) adds it to every renderer request to the sidecar, except from the document preview frame, a frame inside it, or a request with no frame.
- **Window proof** (`X-Cowork-Window-Proof`): the same listener adds it only to a fetch or XMLHttpRequest from the main window's own top-level frame, and removes it from every other request to the sidecar. A frame inside the window, an image, a navigation, a download, another window and a request with no frame go without it. Desktop main's own requests carry both values through `authHeader()`.
- **App secret** (`X-Cowork-App-Secret`): only desktop main's requests on the routes that hold MCP access tokens carry it, once the sidecar has proved over `/health` that it holds the secret.

The listener and `authHeader()` get the bearer token and the window proof only once the sidecar has proved over `/health` that it holds the app secret, and lose both when it stops or exits on its own. While a start is pending, the listener holds every renderer request to `127.0.0.1:<port>` and lets it go when the start publishes both values, or ends without them (`untilServerStartSettles` in `src/main/server-process.ts`). So no renderer request reaches whatever holds the port during a start, and one the sidecar would refuse for want of a token waits for the token instead. Desktop main's own requests are not held.

cowork-server reads its settings from its environment first and from `.env` files second, and the agent's code can write those files. So desktop main and `scripts/start-server.mjs` set four settings in the sidecar's launch environment, after every inherited variable: `COWORK_REQUIRE_AUTH=true`, `COWORK_TENANCY_MODE=local`, `COWORK_TRUST_IDENTITY_HEADERS=false`, and `COWORK_ALLOWED_ORIGINS` as localhost and `127.0.0.1` on the sidecar's port and on the renderer port. `serverSecuritySwitches` in `src/shared/server-launch.ts` builds them, and the script keeps a copy that a test holds equal. A line in `.env` can't change them for a sidecar the app starts. A server started any other way reads them as before, from its environment and then `.env`.

The Claude Code terminal runs with this app's environment minus `COWORK_*`, `MINDSHUB_*`, `CLAUDE_CODE_*`, `CLAUDECODE` and `ANTHROPIC_*`. The git calls in a task's repository run with it minus `COWORK_*` and `MINDSHUB_*` only. Desktop main sets no `OPENAI_*` or `ANTHROPIC_*` variable, so the user's own `OPENAI_*` values reach both, and their `ANTHROPIC_*` values reach the git calls. On Windows, where variable names ignore case, these names match in any case (`src/main/agent-env.ts`).

## Tech Stack

| Layer     | Tech                                   |
| --------- | -------------------------------------- |
| Framework | Electron 45                            |
| Renderer  | React 19 + TypeScript + Vite 6         |
| Backend   | FastAPI (Python, [`cowork-server`](https://pypi.org/project/cowork-server/) via PyPI) |
| Markdown  | marked 17                              |
| Packaging | electron-builder 25                    |
| Styling   | Tailwind CSS + custom theme            |

---

_Built by MindsDB._
