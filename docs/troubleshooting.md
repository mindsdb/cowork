# Troubleshooting

## App shows blank white screen

```bash
npm run build
ls dist/renderer/index.html
```

## Server shows "Disconnected" immediately after launch

The packaged `.app` doesn't inherit shell PATH. Ensure cowork-server is installed: `uv tool install cowork-server`. Check that `~/.local/bin/cowork-server` exists.

## Backend takes a long time to come up on a first launch (Windows)

Expected, and it is waited out rather than killed. The first execution of a
freshly installed uv venv makes Windows Defender scan hundreds of MB of DLLs
and `.pyd` files, which can push the pre-uvicorn import phase past half a
minute; every launch after that is warm and takes a couple of seconds.

The start wait is progress-aware: `/health` is polled for as long as the child
process is alive, up to a hard cap (`SERVER_START_CAP_MS`, 180s, in
[src/shared/server-status.ts](../src/shared/server-status.ts)). A sidecar that
dies is reported the moment it exits, with its exit code and stderr, rather
than after the full budget. The renderer's status poll is derived from the same
cap so the UI cannot declare the backend offline while the main process is
still waiting.

One cap covers every build and platform, deliberately. A dev-only allowance
means a start that passes locally can still be killed in a packaged build, so
the failure would only ever reproduce on a customer's machine. The cap is
therefore sized for the slowest case any build can hit (a dev source tree
building a fresh `.venv` on a cold cache) and everything else inherits it. It
costs nothing in the normal case: the wait ends the moment `/health` answers or
the process dies, so the cap only ever bounds a process that is genuinely still
alive and still starting.

Failures are classified rather than collapsed into one timeout message:

| Diagnostics `lastErrorKind` | Means |
|---|---|
| `spawn-error` | The OS refused to launch the program (`EPERM` from antivirus, `ENOENT` from a broken shim). Nothing ran, so there is no log. |
| `exited` | It ran and died during boot. Exit code + captured output are the evidence. |
| `timeout` | Still alive and still silent at the cap. Almost always a very slow first import. |
| `not-installed` | The backend or `uv` isn't on disk; re-run the installer. |
| `data-store` | It ran and exited because it would not open its local data store. See [Cowork couldn't open your local data](#cowork-couldnt-open-your-local-data). |

After a failed start the whole process tree is killed (`taskkill /F /T` on
Windows; elsewhere the server first, then its process group), so a retry never collides with a
leftover `python.exe` holding the port. If something else still holds it, the
diagnostics name the PID.

Finding that PID on Windows means parsing `netstat -ano`, where the state
column is both translated and variable in length (`ABHÖREN` on German,
`IN ASCOLTO` on Italian, and a two-word state shifts every column after it).
The lookup reads none of it: a listening socket is the only TCP row with an
all-zero foreign address, and the PID is always the last column.

## Cowork couldn't open your local data

The backend keeps its local data in one SQLite file, `cowork.db`, under the [data home](environments.md#where-each-channel-saves-its-data); the window shows its full path. When it will not open that file it changes nothing, prints one line on stderr and exits with code 3. The line starts with `cowork-server: `, then a code in square brackets, then a sentence. The desktop app reads the code (`dataStoreRefusalOf` in [src/shared/server-launch.ts](../src/shared/server-launch.ts)), reports the start as `data-store`, and shows the reason at sign-in, in the backend status dialog and in Settings → Backend.

| Code | What it means | Buttons |
|---|---|---|
| `data_store_unstamped` | The file has tables and no version record, so the backend cannot tell which updates it needs. | Back up and start fresh, Upgrade this data, Quit |
| `data_store_newer` | A newer version of the app wrote the file. Updating the app opens it. | Back up and start fresh, Quit |
| `data_store_migration_failed` | An update of the file failed, and the file is back as it was. | Back up and start fresh, Quit |

What each button does:

- **Back up and start fresh** renames the data file and starts the backend, which creates a new, empty one. Nothing is deleted. `cowork.db` becomes `cowork.db.set-aside-<time>`, where `<time>` is the UTC time as `yyyymmddThhmmssZ`, for example `cowork.db.set-aside-20261217T101509Z`. The files that belong to it move to the same new name and keep their own endings: `-wal`, `-shm`, `-journal`, `.pre-migration`, `.pre-migration.tmp` and `.pre-migration.restoring`. To go back, quit the app, move the new `cowork.db` out of the way and give the set-aside files their old names.
- **Upgrade this data** starts the backend once with `COWORK_UPGRADE_UNSTAMPED_STORE=true`, which tells it to update the file in place. The app sets that variable for this one start only and never saves it. If the update fails, the backend undoes it and exits with `data_store_migration_failed`, and the app puts the file back from the copy the backend took before the update.
- **Quit** quits the app and changes nothing.

The main process does the work and decides whether it may run (`startFreshDataStore` and `upgradeDataStoreAndStart` in [src/main/server-process.ts](../src/main/server-process.ts)). It renames files only when its own record says the last start failed on one of these codes and no backend is running or starting. It refuses when a file already has one of the new names, and when the data file or a file beside it is a link, a folder or another user's file ([src/main/data-store-set-aside.ts](../src/main/data-store-set-aside.ts)).

The window updates more often than the desktop app around it. An older desktop app has no such actions, so the window shows the reason and where the data file is, with no buttons. Installing the latest desktop app adds them.

## macOS Gatekeeper blocks unsigned app

```bash
# Dev only
xattr -cr "/Applications/MindsHub Cowork.app"
```

## Diagnostics

See [structured logging](structured-logging.md) for defaults, troubleshooting
overrides, retained evidence streams and rollout requirements.
