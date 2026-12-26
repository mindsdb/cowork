# Build channels and server dependencies

Check the build kind before debugging missing data or testing a migration. The staging installer uses the internal name `stable`. Ordinary local packaging uses the checked-in [prod configuration](../build-config.json) and can open production data.

| Kind | Electron app name | Data home | API env | Source | Produced by |
|------|------------------|-----------|---------|--------|-------------|
| `dev` | MindsHub Cowork (Dev) | `~/.cowork-dev` | **staging** (`api.staging.mindshub.ai`) | your working tree | `npm run dev` — a runtime kind, never a shipped installer |
| `preview` | MindsHub Cowork (Preview) | `~/.cowork-preview` | **staging** | the PR branch | CI per-PR installer, for testers |
| `stable` | MindsHub Cowork (Staging) | `~/.cowork-stable` | **staging** | `staging` | CI rolling installer |
| `prod` | anton | `~/.cowork` | **prod** (`api.mindshub.ai`) | `main` | released installer from [downloads.mindshub.ai](https://downloads.mindshub.ai) |

## Where each channel saves its data

**A standalone server or migration can default to the production home.** Set `COWORK_HOME` explicitly, for example `export COWORK_HOME="$HOME/.cowork-dev"`, and back up the target database first. Check for a separate `DATABASE_URI` override.

The [data home](../src/main/cowork-home.ts) holds the database, settings, projects and vault. Electron also uses a separate profile per build kind. Two checkouts of the same kind share state unless you [override the home and ports](development.md#running-two-checkouts).

| Location | macOS | Windows | Linux |
|----------|-------|---------|-------|
| Electron userData | `~/Library/Application Support/<app name>` | `%APPDATA%\<app name>` | `~/.config/<app name>` |
| prod server log (`getPath('logs')`) | `~/Library/Logs/anton` | `%APPDATA%\anton\logs` | `~/.config/anton/logs` |
| Shell-update cache (`anton-updater-<channel>`) | `~/Library/Caches` | `%LOCALAPPDATA%` | `~/.cache` |
| Keychain / secret store | Keychain | Credential Manager (DPAPI) | Secret Service (libsecret) |

- Non-production builds keep server logs, uv tools and the UI cache under the channel home. Production uses the system uv paths and stores its UI cache in Electron userData.
- The [token store](../src/main/token-store.ts) uses Electron secure storage when available. Check the data home for the fallback token file if secure storage is unavailable. Connector tokens use a separate OS keychain service per channel.
- A database reset alone leaves the Electron profile and keychain intact. For onboarding tests, use the [channel-specific procedure](development.md#testing-onboarding-on-macos).

## Server release dependencies

Change dependencies in the upstream server lock, publish the reviewed export with the server, then select that release. The [release installer](../scripts/install_release_server.py) checks versions and source identities during install, update, repair and rollback. Preserve its rollback snapshots beside the uv tools directory. Putting them inside it breaks tool discovery.

Desktop checks the installed inventory. Docker can also enforce wheel hashes. For a supplied Docker lock, follow the [lock instructions](../server-lock/README.md), then run

```bash
docker build --build-arg COWORK_SERVER_LOCK=true -t cowork:locked .
```

The lock selects both server and agent and supersedes ordinary version arguments. Regenerate it when dependencies change. In unpackaged development, `COWORK_SERVER_PACKAGE` and its optional `ANTON_PACKAGE` override bypass release selection. Packaged builds discard both.
