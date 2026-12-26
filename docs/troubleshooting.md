# Troubleshooting

## Blank desktop window

Run `npm run build` and check for `dist/renderer/index.html`. If a packaged build shows the wrong UI, [test the bundled renderer](development.md#debugging-a-build) before clearing any state.

## Backend unavailable

Check [diagnostics](diagnostics-payload.md) and the [server log](environments.md#where-each-channel-saves-its-data). On Windows, scanning a newly installed Python environment can delay the first launch. A running process gets the [startup budget](../src/shared/server-status.ts). If it exits, inspect its output before retrying.

| Diagnostics `lastErrorKind` | Means |
|---|---|
| `spawn-error` | The OS refused to launch the program (`EPERM` from antivirus, `ENOENT` from a broken shim). Nothing ran, so there is no log. |
| `exited` | It ran and died during boot. Exit code + captured output are the evidence. |
| `timeout` | The server was still running at the deadline. Check the logs for a stalled or slow import. |
| `not-installed` | The backend or `uv` isn't on disk; re-run the installer. |
| `data-store` | It ran and exited because it would not open its local data store. See [Cowork couldn't open your local data](#cowork-couldnt-open-your-local-data). |

If another process owns the port, verify its identity before stopping it. Two development checkouts need [separate ports](development.md#running-two-checkouts).

## Cowork couldn't open your local data

Check the path in the error window against the [channel home](environments.md#where-each-channel-saves-its-data). Quit and preserve a separate backup before changing the database. If a newer build wrote it, try updating the app first.

| Code | What it means | Buttons |
|---|---|---|
| `data_store_unstamped` | The file has tables and no version record, so the backend cannot tell which updates it needs. | Back up and start fresh, Upgrade this data, Quit |
| `data_store_newer` | A newer version of the app wrote the file. Updating the app opens it. | Back up and start fresh, Quit |
| `data_store_migration_failed` | An update of the file failed, and the file is back as it was. | Back up and start fresh, Quit |

- **Back up and start fresh** sets aside the database and its companion files under a timestamped name, then creates an empty database. To restore, quit the app, move the new database and its companion files aside, and restore the original names for the whole set.
- **Upgrade this data** attempts a one-time in-place upgrade of an unversioned database. If it fails, Cowork restores the pre-upgrade copy.
- **Quit** leaves the data untouched.

Older desktop shells may lack these recovery actions. Install the current desktop build before trying again. See [pre-migration backups](update-behavior.md#the-pre-migration-database-backup) and [logging overrides](structured-logging.md).
