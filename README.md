# MindsHub Cowork - Frontend

[![Ask DeepWiki](https://deepwiki.com/badge.svg)](https://deepwiki.com/mindsdb/cowork)

The Electron desktop app and web SPA for **MindsHub Cowork** — MindsDB's AI coworker platform. Cross-platform: macOS and Windows installers, and an unsigned Linux `.deb` (amd64 and arm64) built on every staging and prod run and on a PR with the `build-linux-deb` label, with no apt repository or update feed. It auto-installs the backend on first run, and provides a chat-based UI backed by a FastAPI server, with Minds integration.

The project is split across two repos:

| Repo | Purpose | Language |
|------|---------|----------|
| [`mindsdb/cowork`](https://github.com/mindsdb/cowork) (this repo) | Electron shell + React SPA | TypeScript / React |
| [`mindsdb/cowork-server`](https://github.com/mindsdb/cowork-server) | FastAPI backend — projects, conversations, agent orchestration | Python |

The frontend and backend are developed and released independently. At runtime, the Electron main process spawns `cowork-server` as a local sidecar and communicates with it over HTTP (`127.0.0.1:26866`). Both the UI and server support over-the-air updates — see [Over-the-Air Updates](#over-the-air-updates).

---

## Shared projects

On deployments with selective project sharing, a recipient sees shared projects in Projects with a read-only file view. Files are addressed by project UUID, so an owned project with the same name stays separate. Received projects show the last eight characters of that UUID on their cards and file views, with the full project ID in a tooltip, to distinguish equal names without revealing owner identities. Shared projects are excluded from task, schedule and move pickers, and send handlers reject them. HTML is shown as text; downloads use authenticated requests. The view rechecks access on focus and every 15 seconds, clearing its contents if access is revoked or a recheck gets no answer within 10 seconds. The server enforces these restrictions and must support `/shared-projects/{id}/files`; older deployments keep their existing project behavior.

## Starting and reopening Code mode tasks

When the server advertises no local run limit (`max_concurrent_runs: null`), you can start or fork a local Code mode task regardless of how many are running on this computer. Older servers still enforce their advertised local limit. A connected worker advertises how many runs it can handle.

After a restart, reopen an interrupted local task and send a follow-up to continue in its saved workspace. If the app stopped before it created the workspace, a portable Git task in Build mode can reopen on a compatible worker. Choose **Reopen task**, then confirm **Start fresh copy**. Plan tasks stay on the local computer. If the server finds no destination, the composer prompts you to start a new task.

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
identities in [`server-lock/`](server-lock/README.md), then run:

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
consume that release's dependency contract, as described below.
Git build backends, apt packages, and the frontend have separate build inputs.

## Build Channels

The *Environments* table above covers **how** you run the app. A build **channel** (or "kind") covers **which env it targets and where it stores its data**. Every launch resolves to one of four kinds. [`src/main/channels.ts`](src/main/channels.ts) is the source of truth: its `CHANNELS` table maps each kind to a data home, API host, and default sidecar branch, and every other layer derives from it.

| Kind | User-facing name | Data home | API env | Source | Produced by |
|------|------------------|-----------|---------|--------|-------------|
| `dev` | MindsHub Cowork (Dev) | `~/.cowork-dev` | **staging** (`api.staging.mindshub.ai`) | your working tree | `npm run dev` — a runtime kind, never a shipped installer |
| `preview` | MindsHub Cowork (Preview) | `~/.cowork-preview` | **staging** | the PR branch | CI per-PR installer, for testers |
| `stable` | MindsHub Cowork (**Staging**) | `~/.cowork-stable` | **staging** | `staging` | CI rolling installer |
| `prod` | anton | `~/.cowork` | **prod** (`api.mindshub.ai`) | `main` | released installer from [downloads.mindshub.ai](https://downloads.mindshub.ai) |

**How the kind is decided** ([`resolveBuildKind`](src/main/cowork-home.ts)): a `COWORK_BUILD_KIND` env var wins if set; otherwise any **unpackaged** run is `dev`; otherwise the kind comes from the bundled `build-config.json`, and an absent config falls back to `prod`. So `dev` only exists when you run from source — it is never packaged into a distributed installer. CI stamps `build-config.json` with `preview`, `stable`, or `prod` when it packages those.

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
| **uv tool install** — `~/.cowork-<kind>/uv/` / `~/.local/{share/uv,bin}` | The `cowork-server` + `anton-agent` Python sidecar (binary + venv). Beside the `tools/` folder, never inside it: `.cowork-release-contracts/`, the release installer's rollback snapshots ([`install_release_server.py`](scripts/install_release_server.py)). uv reads every folder in `tools/` as a tool, and `uv tool list` fails on one it can't name | `UV_TOOL_DIR` / `UV_TOOL_BIN_DIR` |
| **Server logs** — `~/.cowork-<kind>/logs/` / `~/Library/Logs/anton` | `cowork-server.log` | Non-prod redirects to the data home |
| **Electron userData** — `~/Library/Application Support/<app name>` (prod = `anton`) | Renderer `localStorage` (terms consent, UI prefs); the MindsHub refresh token (`mindshub-refresh.bin`, encrypted with safeStorage on every platform); on macOS the `keychain-unavailable` marker | `app.setName` per kind |
| **MindsHub refresh token** — userData `mindshub-refresh.bin`; fallback `~/.cowork-<kind>/refresh-token.dat` / `~/.cowork/refresh-token.dat` only while safeStorage is unavailable | The Keycloak refresh token. On macOS a refused Keychain prompt writes userData `keychain-unavailable` and keeps that install on the fallback file without asking again; delete the marker to use the Keychain again | userData (secure file) / `COWORK_HOME` (fallback) — see [`token-store.ts`](src/main/token-store.ts) |
| **OTA UI cache** — non-prod: `~/.cowork-<kind>/ui-cache` / prod: userData `ui-cache/` | Hot-swapped renderer bundle | `COWORK_HOME` (non-prod) / userData (prod) — see [`ui-updater.ts`](src/main/ui-updater.ts) |
| **Shell-update downloads** — `~/Library/Caches/anton-updater-{prod,stable}` | electron-updater's pending shell installer (**prod + stable only**; other kinds have no shell auto-update) | Per-channel cache dir name, in the OS cache root — not userData |
| **OS keychain** — service `cowork-oauth-<kind>` / `cowork-oauth` | Connector OAuth refresh tokens | Per-kind service name |
| **Legacy `~/.anton`** | Pre-channel global config (`.env`, `state.json`); still read as a fallback and migrated into the prod home once | prod only |

Each data home, and each account root under it, is `0700`, so another account on the same computer cannot list or read anything inside it, on macOS and on Linux. The desktop app pins every home at launch, before the sidecar starts ([`makeHomesPrivateAtBoot`](src/main/cowork-home.ts)). On the first launch of a build that pins them, existing entries are also tightened once: files end `0600`, and executables and folders `0700`. That pass never follows a link, preserves the modes of managed project worktrees under `.claude-mindshub/tasks/`, changes no mode under `coding/`, where it only gives a hard-linked file its own copy, and writes `.private-modes` in the home when it completes ([`tightenHomeOnce`](src/main/private-files.ts)). It also refuses a home that holds an entry another account owns, naming it, as the next paragraph says. The pass never changes a mode that a name outside the home can see. A hard-linked file shares one inode, and so one mode, with its other names, and one of them can sit outside the home, as the package cache that uv, pnpm or bun hard-linked it from does. So when such a file needs tightening, the pass gives the home's name its own copy of the same bytes, renamed over it, with the group and other bits off and the owner's bits kept, and every other name keeps the file and its mode. That copy also cuts off a link another account planted, since nothing the user writes reaches the old inode again. On Linux with protected hard links (`fs.protected_hardlinks=1`), only the user can have made such a link to a file no one else can write, so the pass leaves such a file as it is. A hard-linked file the group or others can write, as a umask of `002` leaves a cache's files on Ubuntu, gets its own copy in the home, and its name in the cache keeps its mode, `0664` included. A FIFO, a socket or a device with a second name, and a hard-linked file whose owner can't read it, have no bytes the pass can copy, so they stay as they are, and the pass's warning for entries it left counts them. New files need no mode of their own, because their folder is private. Packaged channels also tighten the legacy `~/.anton` and its `.env`, following a `~/.anton` that links to a folder the user owns; a `.env` with another name gets its own copy without the group and other bits instead, since a change of its mode would reach that name, which can sit outside `~/.anton`, and that name keeps its mode. Once, they also give each file there that has a second name another account may have made its own copy under the same name, as anton's own check of `~/.anton` does, behind the `.hard-links-cut` marker the two share. That copy keeps the owner's bits and loses the group and other bits, so an executable there still runs. Before that pass reads the folder, it first removes the scratchpad's saved sessions and environments, `scratchpad-sessions` and `scratchpad-venvs`, when another account can write either of them, or an entry in either, by the test the next paragraph gives for the home's `uv` (a group-writable entry whose group only the user and the administrators are in, as Ubuntu's user-private group under a umask of `002` makes one, doesn't count, and a link there counts for nothing), and logs one warning that says so: the next scratchpad loads a saved session and runs an environment's code as you, and anton makes both folders again when it needs them. anton's own check of `~/.anton` makes the same removal before its own walk, but only when no marker counts there, and it takes the marker this pass writes as done, so this pass removes them before it writes that marker. The pass reads each by lstat, follows no link and stays on the folder's disk, and removing them changes no mode, so `~/.anton` keeps its modes. Where the filesystem keeps no modes, they say nothing about other accounts, and nothing is removed. An entry there it can't read is not proven either way, so when nothing else there is exposed, the folders stay, with a warning that names it. A folder it can't remove is named in a warning, and the pass records no marker, so it runs again at the next launch, and anton's check refuses the folder by name. While that pass finds an entry another account owns, or a folder it can't open, it leaves that entry as it is and records no marker, so it runs again at the next launch, and anton's check refuses the entry by name. It leaves an entry root owns there as it is, unentered, and then writes no marker, as for an entry another account owns: anton's check of `~/.anton` judges root's entries by its own rule, which follows root's link to see whose entry it leads to and gives the user a copy of root's readable file, so the pass leaves that check to run, and stops once the check writes the marker. That check writes it only when its walk passes over none of root's entries: it passes over root's entry the user can't read, such as a 0600 `.env` a `sudo anton` run left, root's file its group or others can write, and root's link that leads nowhere anton takes, and keeps no marker while one is there. Until the check writes the marker, or the user runs `sudo chown -R "$USER" ~/.anton/`, the pass walks `~/.anton` again in the background at every launch, and logs the same warning each time. So while `~/.anton` holds such an entry of root's, running anton doesn't end that walk, and only the chown does. Production alone imports legacy files into its private home, and it imports a file only when it is a regular file the user owns (on Windows, one the user, Administrators or SYSTEM owns), so a file another account wrote into a `~/.anton` an older build left open is left out with a warning, and so is a link, except at `~/.anton/.env` on macOS and Linux, as the next sentences say. There the import reads the user's own link with one name, in the user's own `~/.anton`, when it leads to the user's own regular file, as anton and cowork-server read it. On macOS and Linux, a `~/.anton/.env` root owns, as running anton with sudo leaves it, counts as the user's when only root can have made it, the user can read it, by its mode bits and by the kernel, and neither its group nor others can write it: a regular file in the user's own `~/.anton` with one name, or with a second name only the user can have made where Linux protects hard links, as anton and cowork-server read it. Root can already read every file, so that copy exposes nothing new. A link with one name there that root or an administrator owns counts by where it leads, resolved one name at a time without opening anything, as anton and cowork-server resolve it: it is read when every folder on the way is one no other account can write (a sticky folder such as `/tmp` passes when the entry in it is root's or the user's) and it leads to the user's own file, or to root's or an administrator's file that the user can read and that neither its group nor others can write, and the file opened is the one the resolution reached. Such a link through a folder another account can write, or to another account's file, is left out, with a warning that says to run `sudo chown -R "$USER" ~/.anton/` and then delete the link. Root's `.env` the user can't read or that its group or others can write, and root's or an administrator's link to such a file, to no file, or nowhere, are left out, with a warning that gives `sudo chown -R "$USER" ~/.anton/`, and the launch goes on. The reader that finds which names anton's dotenv files set, so the app injects no analytics value at spawn over one of them ([`antonDotenvNames`](src/main/analytics-env.ts)), takes root's `~/.anton/.env`, and root's or an administrator's link there, by the same rules, and reads the user's own link there to the user's own file too. Where the filesystem records no owner, as on vfat or a CIFS share mounted without `uid=`, no owner is compared. On Windows a legacy file inside the profile needs no owner read, since the profile's list admits only the user, SYSTEM and Administrators, and one whose owner Windows can't report, as where AppLocker blocks PowerShell, is left out with a warning while the next file is still imported. On Windows the import first checks the owner of a home whose real path is outside the profile and verifies its owner-only access list before staging either file. If the check fails, the next launch retries the import. Cowork stages each complete file before publishing it, including on filesystems without hard links. An interrupted copy can be retried while an existing destination stays intact. A file a home or an account root holds that another account owns, or that is a link to another account's file, reads as none, and the next write replaces it: the dotenv, the provider state, the record of the sidecar main spawned, the keychain fallback, the fallback refresh token, the device id, the account records and the OTA cache's record of a rejected bundle. Each of those writes puts a new `0600` file beside the name and renames it over the name, so nothing is ever written into a file another account made there or holds a second name to. On Linux, a file at the top of a FUSE mount another account made, or below one, in a home, an account root or `~/.anton`, reads as none too, with the same warning, whatever owner that account's daemon reports there, the user's included, and so does the user's own link to such a file. None of those writes goes there either: each stops with `Another account owns` and the folder that is that mount's top. Nor does a step that makes such a file's folder first or removes such a file, such as the device id, the sidecar's record, the token store's removal of a stale copy, a sign-out's records and markers, and each restore and removal of a store's pre-migration database backup: each checks before any lookup there. Each judges a file's name by the start gate's listing rule, below, so in a folder that holds such a top as one of its own entries, a file the folder lists byte for byte is read and written, while a file not made yet there, which the listing doesn't show, reads as none and is not written; a folder that holds such a top only further down is walked as before. A step that looks into or removes a whole folder also checks for such a top below that folder, before any lookup there ([`refusalOfFolderTree`](src/main/private-files.ts)): boot's sweep of empty quarantine roots leaves a quarantine root with such a top at, above or below it, since its look for data lists the root's folders and its removal goes into every folder below the root; boot's record of whether the install had data counts a home with such a top below it as one that had data, as an unrecorded home reads; the legacy import's sweep of stale copies leaves a copy with such a top at, above or below it; and the in-app browser clears no staged download while such a top sits at, above or below an account root's staging folder. The look for data in that sweep and that record judges each name it looks at the same way, so a name that is a link leading to such a top, or to a place at or below one, as a link another account planted while an older build left the home open, counts as data with no look through it. The legacy import counts a file it would write in the home as there when its name is such a link, and imports nothing over it. The account that planted such a link owns the folder it leads to, and can mount on it at any moment, as right after the table was read, when a check of the table, which follows the link, would reach that daemon. So a link at one of those names that the user doesn't own counts as data by its own lstat, before any check of the table, the legacy import counts any entry at a name it would write as there by its own lstat, before any check of the table, and the dotenv writer's sweep of its stale temp files and a sign-out's checks of its pending-clear records and markers look at each name by its own lstat too: none of them follows a link there. Boot's list of account roots and its sweep of quarantine roots list nothing through a link the user doesn't own at a home's `accounts`, judged by its own lstat, so a session routes as on a home that holds no account root, and the sweep lists no `orgs` folder that is such a link either. A sign-out marks no store in an account root reached through such a link, at `accounts` or at the root's own name. A reader of the files above returns none for a file whose name is such a link, by its own lstat before any check of the table, except root's and an administrator's link in `~/.anton`, which the rules below judge by where it leads. A sign-out, and the sidecar's start, list no organization through a link the user doesn't own at an account root's `orgs`, and never list a link at an organization's own name. On a filesystem that records no owner, as a CIFS share mounted without `uid=`, every entry reports the same foreign owner, the user's own links included, so each of these looks takes a link there as the user's, as the pass does. An lstat follows no link at the name it looks at, but at the top of a FUSE mount it still reaches that mount's daemon, so a reader judges the file's own name, and the sweep the name of each folder it lists, by the table before that lstat. The in-app browser stages no download while such a top sits at or above the staging folder, or in it, since the staged file's name is one the folder doesn't list yet, or beside it in the account root before that folder is made; with one further below that folder, or beside it once the account root lists it, it writes the staged file beside that mount, never in it. Cowork tells such a file from the mount table before any lookup of it, resolving its path one name at a time as the kernel does and following each link, and looks no name up at or below such a top, since that daemon answers a lookup as it likes, or never. While the table lists no FUSE mount that an account other than the user and root made, that costs one read of the table. Where the table can't be read, Cowork neither reads nor writes such a file: a writer refuses, and a reader throws rather than read the file as none, so a change merged into the file is not written back over it. The legacy import of `~/.anton/.env` and the reader that finds which names anton's dotenv files set leave such a file out the same way, and boot's tighten of `~/.anton` leaves a `~/.anton` at or below such a top as it is, with the warning for a legacy home another account owns, so the legacy pass never cuts hard links there either, and leaves `~/.anton` as it is where the table can't be read. On Windows, a file in a home outside the profile that the boot step found another account owns reads as none in the same way, and no write goes there, nor into a folder still to be made there, which Cowork judges by the nearest folder above it that is there, and none of the steps above looks into or removes a folder there. On Windows a home inside the profile has no such file, since the profile's list keeps other accounts out. For a home outside the profile, once the owner-only list is on and verified, one walk of the whole home refuses the home when another account left an entry there, a junction or symbolic link of its own included, as the next paragraph says, and a file that walk found is another account's, or one whose owner Windows won't show the user, reads as none while its name still holds it. Until that walk has checked the home, as at the token load, which runs before the boot step, or while boot goes on past its ten-second wait for the list, the home may be as open as an older build left it, so each of those files is read only once its own owner read, which works under Constrained Language mode, shows the user, Administrators or SYSTEM. A file another account owns, one whose owner Windows won't show the user, and a link read as none. Where Windows won't run that owner read at all, as where AppLocker blocks PowerShell, no owner read, owner-only list or walk can ever run in a home outside the profile, so Cowork uses such a home as it uses a drive with no access lists: it logs one warning that another account may be able to read and change the home, and that the fix is to keep the home inside the profile or to ask the administrator to allow Windows PowerShell, and then it reads and writes the home's files as they are, so the session stays signed in on its own data ([`restrictHomeOutsideProfile`](src/main/private-files.ts), [`readOwnFileSync`](src/main/private-files.ts)). Cowork tells that case apart once an owner read has failed, by asking `whoami` for the user's SID and Windows PowerShell for its language mode. When both answer, the owner read failed only that once, as one past its time limit does, and that file, which may still be the user's own, stays unread for the rest of the launch. A read takes it as none. A change Cowork would merge into it and write back, such as a settings save, a sign-in's dotenv, the organization pick, a keychain fallback entry or the list of stores a sign-out marks, is not written, and the save or sign-in fails with a message that says so. A sign-out writes nothing over an account record read that way, which still names the account and so keeps it on its own root ([`writeActiveAccountSync`](src/main/account-data.ts)). An ownership claim read that way routes the session as if there were no claim only while the home holds no other account's root and this launch has signed in no account but the one the account record named, so a single-account install stays on its default root rather than open an empty one, while every other reader takes the claim as unreadable and nothing is written over it ([`resolveAccountRoot`](src/main/account-data.ts)). A record that names no account, or whose own owner read failed, counts as naming another. Once a second account has a root of its own in `accounts`, or this launch signs in an account the record did not name, as at a second account's first sign-in, the claim may be another account's, so it routes as unreadable. Each signed-in account then uses its own root in `accounts`, and its sign-out marks none of the default root's stores. The account that claimed the default root opens an empty one there for that launch. The device id stays on disk as it is, and that launch uses a new one of its own. Each repository's `.claude-mindshub` is `0700` as well, and its `config` and `tasks` are refused when another account owns them, or when they are a link that another account made or that leads to something that isn't the user's. The first task in a repository also checks everything below `config` once: an entry another account owns is refused, and a file there that has group or other bits and a second name another account may have made gets its own copy under the same name, without those bits, while its other name keeps its mode. On macOS and Linux that check also leaves only the owner's bits on `config` and on each folder below it that has group or other bits, before it lists that folder, through the descriptor it lists it by, so a `0775` folder that a `002` umask made ends `0700`. It refuses a folder there that it can't open, since it can't tell what is inside. A task that goes back to the checkout an earlier task made uses it again only when the checkout is a real folder the user owns and `.claude`, everything below it and `.mcp.json` there are the user's, with any link among them the user's and leading to the user's own entry: Cowork marks the checkout trusted, so Claude Code runs the hooks and MCP servers its settings there name, as the user. Cowork walks through a link there that leads to a folder, as Claude Code reads through it, so a hook reached through `.claude/hooks -> ../tools/hooks` is checked too, and a folder it already walked ends a loop of links. On macOS and Linux a settings or hook file with a hard link another account may hold gets a private copy when its real path is inside the managed checkout. If that path leads outside the checkout, or the task runs directly in the user's repository, Cowork preserves the file and asks the user for a private copy. Cowork checks `.claude/worktrees`, where Claude Code keeps its own checkouts, but does not enter it, since Claude Code loads nothing below it when it starts at the task's root. A link of the user's there that points at nothing is used when what it points at would sit inside the checkout, as `.claude/CLAUDE.local.md -> ../notes/local.md` does for a file git ignores, since no other account can make an entry below the private `.claude-mindshub`; one that points out of the checkout is refused, with a message that says it points at nothing. On macOS and Linux the check also leaves only the owner's bits on `.claude` and on each folder below it that it enters inside the checkout, a folder a link there reaches included, through the descriptor it lists the folder by, before it lists it, as the check below `config` does, so a `0775` folder an older build left admits no new entry, even through a descriptor another account opened in it. A folder outside the checkout that a link of the user's reaches, such as a team folder `.claude/agents` links to, keeps its mode, since the user may share it on purpose. When the group or others can write it, the task is refused, naming the link, with a message that says to remove the link or take group and other write access off that folder (`chmod go-w`). A mode the filesystem refuses (`EPERM`, `ENOTSUP`, `EOPNOTSUPP`, `ENOSYS`) is a warning; any other chmod error stops the check with a message that names the folder. Anything else refuses the task, naming the entry. When git can't make a checkout, as when it refuses a project another account owns, Cowork starts Claude Code in the project itself, which it marks trusted too, only when the project passes the same rules: the project folder is the user's, and its `.claude`, everything below it and `.mcp.json` are the user's. Otherwise the task is refused, naming the entry. In the project itself a link there that points at nothing is refused too, since another account that can write the project could make what it points at, and Cowork changes no mode in the project. A team repository that git trusts through `safe.directory`, though another account owns it, is the user's choice, and Cowork doesn't refuse it: git makes the task's checkout from it, so the checkout and its `.claude` belong to the user, and the check judges owners, not who committed a file. Claude Code then trusts the settings a teammate committed there, as it trusts the user's own commits. Each Code mode refusal says which case it is and what to do. A project the user can't write, or one on a read-only drive, is refused with a message that says to open a copy the user can write or to get write access, since Code mode writes its `.claude-mindshub` there first. A file or a link at `.claude-mindshub`, `config` or `tasks` is refused as not a folder or as a link. An entry that changed while Cowork checked it, as a folder swapped for another while Windows applied its list, is refused with a message that says to try again. A descriptor another account opened to one of those folders while `.claude-mindshub` was open survives the pin, but the kernel checks the folder's own mode at each create or lookup through it, so a closed folder admits no new entry that way. A check that can't finish refuses the task with a message that says what failed, writes no marker, and runs again at the next task, so another account can make a task fail but can never let one through. A one-time pass counts its marker only when all of these hold: the marker is a regular file with one name; the user owns it (on Windows, its owner is the user, Administrators or SYSTEM); on macOS and Linux, it has no group or other bits, where the filesystem keeps modes; and it holds the marker's own JSON body. A file another account planted at a marker's name never counts. On macOS and Linux, where the filesystem keeps modes, neither does one of the user's own files that another account renamed to it, since that account can neither change the file's mode nor write into it. Either way the pass runs again. The check below `config` also ignores its marker at a task that had to close `.claude-mindshub` again, and checks every entry again: on macOS and Linux, a task that had to pin it back to `0700`; on Windows, a task that had to apply its access list, as the first task after the upgrade does. While the folder was open, another account could have added an entry below `config`, or renamed one of the user's files there to the marker's name. On Windows, modes do nothing: the homes rely on the profile's access list, and a home whose real path is outside the profile gets an owner-only access list, as each task gives `.claude-mindshub` before reading or writing its checkout or config. That list grants SYSTEM, Administrators and the user, and the folder must be owned by one of them, or it is refused. It replaces the folder's own list whole, in one `icacls /restore` call: no inherited grant stays, and no other grant either, OWNER RIGHTS and a grant to another account included, whoever added it. Plain deny entries stay; an entry with a condition goes, whether it allows or denies, and so does an object deny entry: the list grants only SYSTEM, Administrators and the user, so a deny entry it drops could only give one of them more, never another account. A grant to another account placed directly on a file or folder below doesn't come from that list, and an older build let any account with full control of the parent add one, so every check that reads the owners below such a folder also removes it from that entry's own list, keeping the list's protection, its plain deny entries and its grants to SYSTEM, Administrators, the user and OWNER RIGHTS. This removal is Cowork's alone: anton and cowork-server replace the folder's own list the same way and leave such a grant below it. An entry Cowork can't read, such as one with a condition, goes too, a conditional or callback deny entry included, since Cowork can't tell whom it admits. Cowork does this for `config` and `tasks` at each task, for every entry below `config` in the one-time check, for a task checkout's `.claude` and `.mcp.json` before the task reuses it, and for every entry on the drive of a home outside the profile, in that home's walk. That includes a grant marked inherited that the entry's folder doesn't pass down, or that sits in a list protected from its folder's, since Windows writes inherited entries only from the folder's list and any account that can change a list can set that mark. A grant the folder's own list passes down goes from the folder alone, and Windows passes the folder's new list to each entry below it whose list isn't protected. When what stays would give the user no full control of their own entry, as a list that admitted the user only through a group such as Users does once that group's grant goes, the user gets full control of it, so a protected list never ends admitting no one. A file with a second name whose own list holds such a grant gets its own copy under the same name instead of a new list, since NTFS keeps one list per file and the other name can sit outside the folder: the copy takes only what its folder passes down, and the other name keeps the file and its list. That holds only for a file whose own list Cowork rewrites. When the owner-only list, or the new list of a folder Cowork rewrites, passes down to a file with a second name below it, Windows writes those inherited entries into the one list the file has, so its other name gets them too. An OWNER RIGHTS entry in such a list stays, since it grants only the entry's owner, whom the same check has accepted. An entry whose list Windows won't change is refused by name, or, in a home's walk, leaves the walk to run again at the next launch, unless SYSTEM or Administrators own it and Windows denies the change, as for a file an elevated installer left with a protected list: such an entry is passed over, with a warning that names it and says to delete it or ask an administrator to remove that access, since an administrator could already read what it holds, and refusing it would stop the use at every launch. Nothing walks the other files of a task's checkout, so a grant placed directly on one of them stays, and the project itself keeps its lists. A home outside the profile that another account owns is then refused at every later write, as on macOS and Linux. Once the list is on, the task makes `config` and `tasks` if they are missing and checks their owners again. The check below `config` runs once that list is on, so no other account can open an entry there after it. Windows checks access only when a handle is opened, though, so a handle another account opened to `config` or to a folder below it while `.claude-mindshub` was still open keeps its right to add entries, and the check does not see what such a handle adds after it ran. Cowork lists every entry there itself, which reaches paths past Windows' 260-character limit, and reads every owner in one PowerShell run, which gets `\\?\` on each path long enough to need it. That run reads its list of paths from a folder only the user can change: the temp folder when its real path is inside the profile, or else the profile itself. `Get-Acl` reads the owner of what a link leads to, not the link's own, so a link at `.claude-mindshub`, `config` or `tasks`, or anywhere below `config`, is refused there, even one the user made. That includes a junction that leads to a volume name such as `\\?\Volume{...}\`, which any account can make and which Node follows as a folder: PowerShell names it a junction in the owner read, and the check below `config` enters a folder that Windows lists as a reparse point only when its real path is where it is listed, as a cloud folder's is. Such a junction at `config` or `tasks` whose target is missing reads as absent to Node, so Cowork refuses it as a link too while `.claude-mindshub` still lists its name. When Windows won't let Cowork look at `config` or `tasks` at all, as when another Cowork user ran the first task in a shared checkout and left `.claude-mindshub` with that account's owner-only list, Cowork reads the owner of `.claude-mindshub`. A `.claude-mindshub` another account owns is refused as that account's. When Windows won't show that owner either, the entry is refused as possibly another account's. Once the list is on, a task also refuses to start unless `config` and `tasks` are real folders. The check below `config` reads the owner of an entry on another volume too, and never enters one. An entry whose owner Windows won't show the user is refused too, as possibly another account's: Windows lets an entry's owner read who owns it unless the entry's own list takes that right away. So is an entry that `Get-Acl` reports as gone while Cowork still finds it, and one whose folder lists a name Cowork can't reach. A marker whose owner Windows won't show the user is refused the same way, naming it. Cowork reads the marker's owner in the same PowerShell run as the owners of `config` and `tasks`. A check whose owner read runs past its time limit can't finish either. That limit grows with the number of entries, so a large `config` finishes. These checks also work where WDAC or AppLocker runs PowerShell in Constrained Language mode: the user's SID comes from `whoami`, run by its System32 path, and each owner from `Get-Acl`'s SDDL. Only the question whether a volume keeps access lists, which Cowork asks after an access-list step fails or when a folder on a local drive has an owner it refuses, needs Full Language mode. Under Constrained Language mode a failed access-list step refuses the task with a message that names that mode and FAT and exFAT drives. So does a folder whose owner Windows reports as Everyone, as it reports every owner on a FAT or exFAT drive, since no standard account can make Everyone the owner of an NTFS folder. A folder any other account owns is refused as that account's. A network share that maps no owner, such as one that reports the server's own SIDs, makes every entry look like another account's. So when a folder on a network share has an owner Cowork refuses, Cowork makes a probe file in it, and holds it open with share mode 0 while Windows reads its owner, so no other account can delete or rename it meanwhile: if the probe reports a foreign owner too, the share records no owner, and the folder is used as it is, with a warning; if the probe reports the user, Administrators or SYSTEM, the folder's owner is real and the folder is refused, as it is when no probe can be made, or when the probe's name no longer holds it once its owner is read. On a local drive no probe decides. Share mode 0 does not stop an open that asks only to change a file's owner, so the account that owns the folder could make itself the probe's owner while Windows reads it. There a folder another account owns is refused, unless the drive keeps no access lists at all, as FAT and exFAT drives don't. On a network share the probe still decides, so the same race is a known limit there: on a share that records owners, the account that owns the folder can make itself the held probe's owner while Windows reads it, and Cowork then uses the folder as it is, with the warning. Boot waits at most ten seconds for a home's list, and logs that it went on when the list is still being applied. A list that is already owner-only is left alone once an apply has finished, so a task start doesn't rewrite every checkout below it. Cowork records each finished apply in `.claude-mindshub`, and that record counts only as a regular file with one name that the user, Administrators or SYSTEM owns. Cowork reads its owner in the same PowerShell run as the folder's own, so a record another account planted never skips an apply. A filesystem that keeps no modes or records no owner, such as WSL's `/mnt/c`, exFAT, an SMB share or a VirtualBox shared folder, or a Windows volume with no access lists, such as FAT or exFAT, is used as it is, with a warning, since no mode protects a folder there. So is a Windows home outside the profile where Windows won't run the owner read at all, as where AppLocker blocks PowerShell: there another account may still read and change the home, and the warning says so and what to do. On such a filesystem or volume the checks of `config`, `tasks` and everything below `config` compare no owners, because every entry reports the same foreign one, and the check below `config` passes over an entry it can't list or read. On macOS and Linux it still gives a file there that has a second name its own copy. Where files keep no modes, a marker counts without the mode condition, since no mode decides who can write there: Cowork tells such a filesystem by a probe file it makes at `0600`, which reports group or other bits there. A folder another account owns is still refused.

On Linux, Cowork's first step at launch is a start gate ([`passStartGate`](src/main/start-gate.ts), [`othersFuseStartRefusal`](src/main/private-files.ts)). It reads the mount table once. When the top of a FUSE mount that an account other than the user, root and the administrators made, by the `user_id` the mount table gives it, sits at, above or inside a Cowork home, an account root, an organization root or `~/.anton`, Cowork doesn't start. It shows a message that names that top and says to unmount it (`sudo umount <top>`), or to ask an administrator to, and quits, before the token store, the legacy migration, boot's pins, the one-time pass or the sidecar's start reads, writes or looks up anything there. The message shows each path in one line: a newline or another character that isn't printable shows as `?`, and so does each byte of a top that is in no valid UTF-8 sequence in the mount table, as cowork-server shows it. It gives the top in its command as one word for a POSIX shell, as `shlex.quote` writes it, so a top whose name holds `;`, `$(` or a quote runs nothing when the command is copied. Each refusal of the checks below shows the entries it names in one line the same way, and one that meets such a mount says so in the gate's words: it names the mount's top, says to unmount it, and, where making a name on the way lets the check go on, says to make it (`others-fuse-mount`). The message names the folder Cowork keeps private from `~` where it sits in the home folder, as anton's and cowork-server's do, and every other path in full. That account's daemon answers every lookup at or below its mount's top as it likes, with any owner, mode or error, or never, so the gate looks nothing up there: it resolves each folder's path one name at a time as the kernel does, following each link and checking each name against the table before it reads that name, and it asks nothing of the mount's program. Some filesystems find one entry by more than one name. On one that folds case, a lookup of `theirs` finds the entry at `THEIRS`, and some take a name's composed and decomposed Unicode forms as one. vfat, exFAT and a share a Windows server serves also drop the dots at a name's end, so a lookup of `anton` finds the entry at `anton.`, and vfat finds an entry by its 8.3 short name too, as `ANTON~1`. The table may name a mount by any such spelling, the one the lookup that made it used, and a link may name an entry by any such spelling too, while a folder lists each entry once, by the name it was made with. So the gate matches no spellings, and compares names and asks each folder that holds such a mount instead. It compares the path of each folder it walks with the table's path of each such mount one name at a time, from `/`, and leaves out a mount whose top sits inside another such top, since the outer one refuses first. Where the names at one depth are the same byte for byte, they name one entry. Where they differ, the folder the walk stood in is asked: its listing reads its names as bytes and asks nothing of a mount on one of them, so where it shows both names byte for byte and they don't fold to one name (as below), they are two entries, and the gate looks at nothing on that account's way to its mount. Otherwise, as where that folder can't be listed, the gate looks at the entry the table's path names there by an lstat, at most once per start, and compares its device and inode with those of the walk's own entry, which it also looks at by an lstat at most once per start, however many mounts it compares that entry with. It makes that look only for a mount that would change its verdict if that entry held it, which it tells from the path and the listings alone: at a folder's entries, one whose own name is the next name on the way or one the listing leaves open (as below); where the walk ended early, one whose path leads at, above or inside the rest of the folder's path; and at the walk's end, any mount below the folder. Among those, it takes first a mount whose path the walk's own path matches name for name, which needs no look. Then, before any look, it takes a mount the table names at, above or inside the path the walk is walking, the folders it resolved with the rest of the folder's path joined on, where no `..` is left among those names: the table's paths are the kernel's own, every name of them a folder, so such a mount refuses the start whatever a look would show. A mount inside the folder the user's own link at `~/.anton` leads to refuses the start this way, with no look, as in cowork-server's gate. It looks only where no such mount decides. That is the gate's only look off the walk's way. Every name above that entry is one the walk looked up, so the look follows no link another account can put in, and it reaches another account's program only where that account mounted on that very entry after the gate read the table. A look that ends as the user's own lookups end there, as at a folder removed since the gate read the table, finds no such entry. Any other failure of that look, as `EIO`, refuses the start with a message that names that folder, the mount's top and the folder Cowork keeps private, and says to start Cowork again, but only once every folder is judged and no mount refused one, since starting again never helps while such a mount stays; a mount the table names at, above or inside the folder's own path, which needs no look, refuses that folder in its place. A look that failed is not made again in that start. In a folder that holds another account's mount as one of its entries, the walk goes on only with a name the folder's listing shows byte for byte that isn't the mount's own name, and only while the listing shows the mount's own name byte for byte too. A listed name that is the mount's own name once both are folded refuses too, since a CIFS share or an ntfs3 disk mounted with `nocase` can list both `THEIRS` and `theirs` and find the entry the mount sits on by either. The fold is NFC, then lower case, then upper case, then lower case again, then NFC, with no locale, as anton's and cowork-server's gates fold a name: it joins each character with what NFC and Python's `str.casefold` give it, as `ẞ` with `ss`, and more, as the dotless `ı` with `i`, and [`tests/fixtures/name-fold.json`](tests/fixtures/name-fold.json), which Python writes, holds what it gives for each code point. A longer name whose marks NFC puts in another order may fold apart from one `str.casefold` alone takes for it: `α` with a ypogegrammeni (U+0345) and a grave accent, and `α` with an iota and a grave accent, which upper case takes as one name too, fold apart, since NFC puts the accent before the ypogegrammeni, as they do in anton's and cowork-server's gates. A name that holds a byte in no valid UTF-8 sequence is compared as it is. The listing reads the folder's names as bytes and asks nothing of a mount on one of them. Any other case refuses the start and names that mount's top: a name the folder doesn't list, as `anton.` where the folder lists `anton`, or a name not made yet; a top whose own name the folder doesn't list, as one the table names `ANTON~1`; or a listing that fails, as of a folder the user may search but not list, since the kernel's lookup by name there needs only the search bit. That refusal says the mount sits in a folder on the way to the folder Cowork keeps private, and that Cowork could not tell from that folder's listing that the way doesn't lead onto it. Where the listing worked and showed the mount's own name byte for byte, while the name on the way is neither in the listing nor the mount's own name once both are folded, as for `~/.anton`'s target in a `/tmp` a reboot cleared beside another account's mount there, the message also gives that name's full path and says to make it (`mkdir <path>`) and start Cowork again instead, since the listing then shows it and the walk goes on. Two names a folder lists byte for byte that don't fold to one name are two entries, so another account's mount on its own `theirs` changes nothing for the user's `anton` beside it. A `/home` the user may search but not list lets the start go on where another account's mount sits in that account's own home. Where that mount could change the verdict, the gate can't list `/home`, so it looks at that home by an lstat, once per start, finds an entry other than the user's own home, and looks at nothing inside it. Where it couldn't, as a mount whose path below that home leads nowhere near the folder Cowork keeps, the gate looks at nothing there at all, so a stale network home whose look would fail refuses nothing. Where the walk goes all the way, a mount the guarded folder holds at any depth, by the same comparison, refuses the start too, so a mount inside a guarded folder counts when the folder's path is spelled another way, as `~/.Anton` on a disk that ignores case. The checks below judge each name by the same rule, so each reader, writer, pin and folder step refuses where the gate can't tell a name apart from such a top. Each check reads the table again and keeps what its own looks found only for itself. A check that can't read the table refuses what it guards, as the gate refuses the start, and says to start Cowork again: a pin, a writer, a folder step and the sidecar's start each refuse (`mount-table-unread`). A reader reads nothing and throws `OwnerUnread`, as it does where Windows can't report a file's owner. So a caller that only reads takes the file as missing, a caller that would write back a change merged into it writes nothing, and the device id keeps the stored value and uses one of its own for that launch. Where a reader so leaves a root's `.env` unread, that root counts as one that holds data. Where the home pass can't read the table at its start, it looks nothing up in the home, the removal of a `uv` it moved aside included, and it runs again at the next launch. Where there is no `/proc` at all, there is no table to read, and the checks go on, as anton's and cowork-server's do. A check whose look off its way fails, as with `EIO`, finds nothing by that look, but a top the table names by its own path still refuses: one below the folder's real path where the check's walk got there, and, where that walk failed, at such a look or at a name on its way, one at or above the path the check was given, or inside it for a check of all a folder holds (`refusalOfFolderTree`, `startRefusalOfHome`), while a pin of a home and the check of a name go on beside a mount inside, as they do where the look works (`foundPastFailure`). A check takes the path it was given as it is spelled, so where that path runs through the user's own link, as a `~/.anton` that links elsewhere, a mount made after the gate inside where the link leads refuses no check whose walk fails, at a look or at a name on its way; the gate, which walks where the link leads, refuses it at the next start. It guards every channel's home by its name, whether that home exists or not, or only the development override when that is set. An account root sits in its home's `accounts` folder, and an organization root in the `orgs` folder of a home or an account root, but a link at `accounts`, at `orgs` or at a root's own name, as one another account planted while an older build left the home open, puts the root wherever that link leads. So once the gate has judged a home, it lists that home's `accounts` folder, and the `orgs` folder of the home and of each account root, each by the real path it resolved once it has judged that folder, and judges each link it finds there the same way, by where that link leads. Where the walk to such a folder ended early, at one of the ends below, the gate finds no root there, and neither lists that folder nor asks anything of it, since the gate judged the rest of its path only by its names, against the table. A listing of a folder whose walk went all the way that fails at the folder itself, for a reason that ends a walk, as one of a folder that isn't there, finds no root there, since no lookup of the user's gets below that folder either. A folder the user may not list (`EACCES`, `EPERM`) is such an end only where the user may not search it either, and a search check that fails for another reason refuses the start. On a filesystem that gives no entry types, as NFSv3, XFS without ftype or 9p, Node's listing looks at each entry by its lstat, and a failure there, as for an entry removed since the listing, says nothing of the folder, so it refuses the start. A lookup by name, as Cowork's of each account root and organization root, needs only the search bit, so a folder the user may search but not list, as one at mode `0311` or another account's at `0711`, refuses the start: a root there that the gate can't list is one Cowork still reaches. Any other failure of a listing refuses the start too. A name on the way that isn't there or isn't a folder, one in a folder the user may not search (`EACCES`, `EPERM`), and a FUSE mount whose program is gone (`ENOTCONN`), which the table doesn't list as another account's, each end that walk, as they end the kernel's own lookup and every lookup after it, and the rest of the path is judged by its names, so such a top among them, or inside the folder they name, still refuses the start. So does a top below the name the walk stopped at, which the last folder the walk stood in holds by the same comparison, so a mount inside the guarded folder counts though the user's path spells a folder above it another way than the table does, while a top that folder holds off the walk's way doesn't count. A `..` among those names refuses the start too, at once or a name later: where it climbs to depends on where the name the walk ended at leads, which another account can make a link that leads anywhere once it is there, and a judgment by names alone would drop that name and the `..` and miss a link after them. Any other name on the way it can't read, as one that fails with `EIO` or `ESTALE`, which the next lookup may not meet, refuses the start too, and so does a mount table that can't be read, and the message says to start Cowork again. So does a path with more links than the kernel follows in one path (`ELOOP`), a loop of links included: the kernel's own lookup stops there, but Node's `fs.realpathSync`, which Cowork runs on a home, resolves one name at a time, so it follows links spread over a path's names past that limit, as Python's `os.path.realpath` does in anton, whose gate refuses there too. A link on the way whose text holds a byte that is in no valid UTF-8 sequence refuses the start as well: Node would read that text with each such byte replaced, and so name a path that isn't there, while the kernel follows the link's own bytes, wherever they lead. The second line takes such a link as the top of another account's FUSE mount, and a reader takes a file reached through it as none. Nothing that runs as Cowork's main-process modules load, before that first step, looks those folders up, and neither does a timer or a child process those modules start. A mount of the user's own, root's or an administrator's passes, and the gate looks at nothing on its way, so a look there that would fail refuses nothing, as in anton's and cowork-server's gates. The gate walks the guarded folders only where the table lists a FUSE mount that neither the user nor root made, an administrator's included, since it reads the account directory only for a mount its walk meets. So beside only an administrator's mount, a name on the way that fails with `EIO` or `ESTALE`, or a link whose text is no valid UTF-8, still refuses the start, where anton's and cowork-server's gates, which drop an administrator's mount before they walk, pass. A FUSE mount whose line in the table gives a `user_id` that is no number, or none, counts as another account's, since the kernel writes a number there for every FUSE mount, so such a line is one the table's reading lost. Every line of the table counts, not only the last at a mount point, since the last is not always the mount on top: root's `mount --move` of an older mount onto a point keeps that mount's earlier place in the table. So another account's FUSE mount at a point refuses though a later line there, as root's tmpfs, may hide it, which fails closed, as anton and cowork-server do. Off Linux the gate does nothing. The checks the paragraphs above and below describe stay as a second line, for a mount made after the gate ran. Such a mount needs write access to the folder it mounts on. Boot's pin closes the homes and their account roots to other accounts, but a link another account planted leads to a folder that account owns, where it can mount at any time, so the second line judges such a link by its own lstat before it follows it, as the paragraph above says. A reader also reads nothing where its walk to the file fails for any reason but a name that isn't there while the mount table lists another account's FUSE mount, since that account can make its own folder behind such a link unsearchable while the walk looks and searchable again before the open.

What another account left in a home refuses that home the first time a build with this check runs, and stays where it is. On macOS and Linux the one-time pass looks at every entry in a home, and an entry another account owns, a file, a folder or a link, which counts by its own owner and is never followed, is never entered or changed. When it finds any, the pass records no marker, and the home is refused: the sidecar doesn't start, and the message names up to five of those entries, with how many there are in all, and says to delete them or make them yours (`sudo chown -R`), then start Cowork again, and to delete a link even once it is yours, since another account still decides where it leads. Only what runs from the home is refused: the sidecar's start, the install check, the updater's server update, its rollback and its update check, and a non-prod build's UI cache. A pin of the home goes on, so sign-in and settings writes still work, since nothing reads those entries: Cowork reads no file another account owns there, and on Linux none at or below the top of another account's FUSE mount, where it writes none either, as the paragraph above says. One log event, `private_files_refused_a_home_that_holds_entries_another_account_owns`, names the same entries, relative to the home. The pass records that refusal as soon as it has looked at everything outside the `coding/` folders and `uv`. The start reads it once the pass ends or the start stops waiting for it, and again once the verdict on `uv` below is made, so it refuses the home whenever the pass recorded the refusal by then. A pass still walking those folders after both waits, as on a large home on a slow network share, records the refusal only after the sidecar has started; it then stops the sidecar, and the start error names the entries ([`stopOnLateHomeRefusal`](src/main/server-process.ts)). The top of a mount is left as it is: one on another device, and on Linux a bind mount on the home's own device, which the mount table names. Only root, or the user through an fstab entry an administrator wrote, can mount most filesystems there, but on Linux FUSE lets any account that can write a folder mount its own filesystem on it, as an older build's group-writable `uv` let one. So a FUSE mount that an account other than the user, root and the administrators made, by the `user_id` the mount table gives it, counts as that account's entry wherever it sits in the home outside `uv`, `.claude-mindshub/tasks` included, whatever its daemon answers there: the pass names its mount top straight from the mount table and refuses the home, as for any other entry of that account's, and never looks at that top, so a daemon that fails or stalls a look there changes nothing. The pass compares each name in the home with the table exactly, so where such a mount was made after the start gate ran, which refuses one at launch, at another spelling of a name in the home, as a case variant on a filesystem that folds case, the pass's look at that name reaches that daemon. Where the pass's first read of the table lists that mount, the pass names that top from the table before its walk and refuses the home. A mount top the pass finds on another device that its read of the mount table did not name, as a mount made since that read, is judged by the table read again then, at the name the pass reached, compared exactly, so the pass passes over such a mount at another spelling of that name and records its marker, and the start's own read of the table, below, refuses the home at each launch while the mount is there. The sidecar's start, the install check, the updater and a non-prod build's UI cache also read the mount table themselves, each time they check the home, and refuse the home for each such mount in the home, whether or not the pass has reached it, as one made after the pass read the table whose daemon never answers the pass's look at it, and one at or below `uv` in a home whose marker shows, where no verdict on `uv` runs. For each such top, those past the entries a refusal names included, the pass's refusal and theirs say to unmount it (`sudo umount`), or to ask an administrator to, rather than to delete it or make it yours, since a delete of a mount's top fails and a chown of it goes to that daemon. The pass leaves such a mount below the home's `.moved-aside`, or below a `uv` the pass moved out of the way, since it never enters those, and a link of root's that leads there counts it as that account's entry, as below. At the home's `uv` or below it, such a mount is exposure of `uv` instead, which the verdict on `uv` takes from the mount table before it looks at `uv`, and from the table read again for a mount top it finds below `uv` that the first read did not name: below `uv`, the pass removes `uv`, as the `uv` paragraph below says, and at `uv` itself, since no rename can move a mount top, the sidecar's start is refused for that launch, naming `uv`, and the pass runs again at the next launch. A home at the top of such a mount or below it, or a link to such a place, is that account's folder, whatever owner, marker or error its daemon gives there. Cowork finds such a home from the mount table, resolving the home's path one name at a time as the kernel does and following each link, and looks no name up at or below that top. Boot's list of the homes, every pin of the home from boot's first on, the sidecar's start and the pass each check that first, so they refuse the home at every launch, with `Another account owns` and the folder that is that mount's top, before they look it up. Settings writes and the legacy migration's copy of `~/.anton/.env`, which pin the home first, stop there, and every other read and write of a file there stops too, as above, the fallback files for the refresh token and the connector tokens included, which Linux uses when no Secret Service runs. This holds while the mount table can be read; where it can't, the home's marker decides, and a home with no marker refuses the start until the table can be read, as below. Code mode refuses a task on Linux when a project's `.claude-mindshub` sits at or below the top of such a mount, as in a project inside one, or when such a top sits at its `config` or `tasks`, or below them, as at a task's checkout, from the mount table before any lookup there. That includes a top a lookup of `config` or `tasks` may reach by the start gate's listing rule, where `.claude-mindshub` holds such a top as one of its entries: where its listing doesn't show `config` or `tasks` byte for byte, as before Code mode makes them, or doesn't show the top's own name, as for `tasks.` or a case variant the table gives, or shows a name that folds to the top's own name, or can't be listed. The pin of `.claude-mindshub` judges that name by the same rule, so the first task in a project that holds such a mount as one of its own entries, as at `datasets`, is refused until `.claude-mindshub` is there or the mount is gone, since the project's listing doesn't show `.claude-mindshub` yet; a mount further down in the project, as at `data/remote`, doesn't stop it. That refusal names the mount's top and says to unmount it (`sudo umount <top>`, with the top as one word for the shell), or to ask an administrator to, since neither a delete nor a chown changes a mount, and shows that top in one line, as the start gate's message does, since the account that made the mount named it. Where `.claude-mindshub`, `config` or `tasks` isn't there yet beside such a mount, in a folder whose listing shows that mount's own name, the refusal also says to make it (`mkdir <path>`) and try again instead, since the check then goes on. Every Code mode message shows each entry it names in one line, an entry the check could not open or saw change included, since another account may have named it. An entry root made is left where it is too, and counts as the user's: only root can make one at its name in the user's folder, and root can already read the home, so a folder a Docker bind mount or an earlier `sudo` run left, such as a build folder in a Code checkout, doesn't stop the start. Root made an entry when it is a folder the user can list and search; a regular file with one name, or with a second name only the user can have made where Linux protects hard links (`fs.protected_hardlinks=1`, under which no other account can link a file it can't write), that the user can read and that neither its group nor others can write; or a link with one name, which root or an administrator owns and which counts by where it leads. The pass resolves such a link one name at a time, from the link's folder, without opening anything, as anton and cowork-server resolve one, and takes it as the user's when every folder on the way is one no other account can write, by the test the `uv` paragraph below gives (a sticky folder such as `/tmp` passes when the entry in it is root's or the user's), and it leads to the user's own entry, or to root's or an administrator's file or folder that the user can read and that neither its group nor others can write, such as `lib64 -> lib` in an environment a `sudo` run made. A link that leads to a folder outside the home counts by everything below that folder, since no walk follows the link there and the sidecar reads through it, where each folder must be one no other account can write, the user's own included, and the user's own file there counts as the user's whatever its mode, as when the link leads to it: a link it takes, and a link it passes over because that folder's group can write it when that group holds only the user and the administrators, as python.org's `root:admin` `0775` framework folders on macOS. So does a link that leads into the home's `.moved-aside` or a `uv` the pass moved out of the way, which the pass never enters, or to the home itself or a folder above it, through which a reader reaches them; that look never lists what the pass walks. In that look, and in the resolution of the link, the top of a FUSE mount another account made counts as that account's entry, by the mount table, without a look at it, whether it sits in the home or outside it, as on root's `0777` folder, which fusermount lets any account mount on. Both judge each folder they pass through by the start gate's listing rule: in a folder that holds such a top as one of its entries, by the gate's comparison of names, they go on only by a name the folder's listing shows byte for byte that isn't that top's own name, nor that name once both are NFC-normalized and case-folded, while the listing shows that top's own name byte for byte too, and take that top as reached in every other case, as for a case variant, a name with a dot at its end or an 8.3 short name, or a listing that fails. So does such a mount the look finds that the first read of the table did not name, as one made since, by the table read again then, at the name the look reached. It knows those folders by the name the volume keeps on disk, so on a volume that folds case, as macOS's APFS does by default, a link that spells `.moved-aside` or the home in another case counts the same way. Whether the user can read an entry is judged by its mode bits and by the kernel, which also applies an access list. Root's entry the user can't read, a folder of root's the user can't both list and search, root's file whose group can write it when that group holds only the user and the administrators, and root's link that leads to nothing, past 40 links, behind a folder the user can't search, or to such an entry, are left as they are, as anton leaves them, since they don't count as the user's, and one warning names them and gives `sudo chown -R "$USER"` on the home's folder, with a trailing slash, which makes them yours. Root's file another account can write, as a `0666` one, counts as another account's entry, since the sidecar reads the home's entries by their path, and so does root's file or link with a second name another account may have made, root's link whose resolution passes through a folder another account can write or leads to an entry another account owns or can write, and root's link to a folder outside the home that holds such an entry, whether the pass would take that link or pass it over for that folder's group bit. anton's and cowork-server's checks of a project's `.anton` still refuse such an entry by name. An entry another account owns in the home's `uv` refuses nothing, since it is an exposure for which the pass removes that folder, as below. A `.moved-aside` folder that an earlier preview build made in a home, to hold what it moved out of the way, is never entered, so what it holds stays as it is, and nothing in Cowork, cowork-server or anton reads it; one another account owns refuses the home as any other of its entries does. On the launch that finds no `.private-modes` marker in the build's own home, the sidecar starts, and the install check looks for cowork-server, once that home's pass has finished or after three minutes, whichever comes first, and once the verdict on `uv` below is made ([`makeHomesPrivateAtBoot`](src/main/cowork-home.ts), [`untilHomePassFinishes`](src/main/home-pass-gate.ts)). The pass visits every entry outside the `coding/` folders and `uv` first, then `uv`, and the `coding/` folders, which hold the most entries, last, so what the store roots hold, which cowork-server reads, is judged first. A pass that could not finish, as on a disk error, logs it and lets the start go on, unless it could not judge or move `uv`, as above, and runs again at the next launch. A pass that runs past the three minutes, as one blocked on a dead NFS or FUSE mount inside the home, logs `home_pass_gate_let_the_start_go_on_before_the_home_pass_finished`, goes on in the background, and runs again at the next launch if it never finishes. The pass judges the home's `uv` folder, which holds the sidecar's tool environment and its commands outside prod, before it changes anything there, and removes it only on proven exposure, that is, when another account can write an entry there, and the installer builds it again. It removes it by moving it out of the way first, in one rename to `.cowork-discarded-uv-<time>` in the home, which needs no write access on `uv` itself, and then deleting that folder; what it can't delete stays there, unread, with a warning. Each later launch tries again to remove what is left of a folder the user owns at such a name, and one that holds an entry the user can't remove, such as another account's folder with files in it, stays there for good, unread, with that warning at each launch. A `uv` another account owned, which the pass itself moved to such a name, is not the user's to remove: it stays there, unread, with a warning. That pass listed the home before it moved `uv`, so it never visits the new name, and while its marker holds no later pass lists the home, so that warning is the only one that names the folder. When that pass records no marker, as when it fails or refuses the home for another entry, the next pass names that folder among that account's entries and refuses the home, as it does for any entry another account left at such a name. When even that rename fails, every mode in `uv` stays as it was, the pass writes no marker, so the next launch judges `uv` again, and the sidecar's start is refused for that launch, naming `uv` and saying to remove it; Cowork itself still opens. The sidecar never starts from a `uv` no one has judged: on a launch that finds no marker, the start waits for that judgment, and when the pass has not reached `uv` because the start stopped waiting for it, the start makes the judgment itself ([`toolEnvironmentRefusal`](src/main/private-files.ts)). On Linux, a pass that can't read the mount table can't finish, so it writes no marker, and the start's judgment, which reads that table too, refuses the start until it can. The install check waits for the same judgment before it runs uv against that folder, and never looks at a `uv` the judgment refuses, so the start's refusal says why. Boot's recovery from a failed start, which reinstalls the sidecar with uv, never runs after a start refused for the home or for `uv` ([`recoverFromFailedStart`](src/main/boot-recovery.ts), [`StartServerResult.refused`](src/main/server-process.ts)), and the updater runs no server update, rollback or update check against `uv` while the start is refused ([`serverStartIsRefused`](src/main/server-process.ts)). When the judgment removes `uv`, the start reports cowork-server as not installed, and the installer builds it again. When that judgment can't finish within three more minutes, as on a dead mount inside `uv`, the start is refused with a message that says to start Cowork again in a few minutes, or to remove `uv` if it keeps happening. The reason for all this: uv writes that environment with the umask and no mode of its own, so an older build under a umask of `002` left it group-writable, and no mode or owner shows a Python file another account changed in place. An entry is exposed when another account owns it (root's own entries, as above, excepted), when others can write it, or when its group can write it and that group has a member other than you, counting the group's listed members and every account whose primary group it is, with the administrators (`admin` on macOS; `sudo`, `wheel` and `admin` on Linux) counted like root ([`provenExposure`](src/main/private-files.ts)). A group Cowork can't list counts as exposed. On macOS that includes a group whose members the system computes, such as `everyone`, and every group on a Mac whose search path (`dscl /Search -read / SearchPath`, the path of the policy in effect) names a directory beyond the local one, as on a Mac bound to Active Directory, or on one on the automatic search policy that took an LDAP server from DHCP, whose accounts the local directory doesn't list. An answer that names no directory, as `No such key: SearchPath`, counts the same way. On Linux it includes every group on a host whose `/etc/nsswitch.conf` reads accounts or groups from a service other than the local files and systemd, such as `sss`, `ldap` or `winbind`, since such a service may not list a domain account whose primary group is a local group. So a group-writable `uv` in Ubuntu's user-private group, which only you are in, stays, and the pass takes the group bits off it as it does everywhere else in the home. uv's own lock file, `uv/tools/.lock`, is no exposure either: every `uv tool install` makes it with mode `0666`, whatever the umask, so that every account that shares the folder can take its lock, and uv only locks it and never reads what it holds. The verdict on `uv` passes over that file when it is a regular file of yours with one name, and the pass then tightens it to `0600`, like every other file in a `uv` it keeps. Any other file there, and a file at that name that has a second name or another owner, is judged like any other entry ([`UV_LOCKS_IN_A_HOME`](src/main/private-files.ts)). A `uv` with an entry the pass can't read is kept, with a warning, since its exposure is not proven, and so is one with a link of root's the rule above passes over, and one on a filesystem that keeps no modes. The pass that first runs over a home also removes the OTA UI cache that sits in it, whichever channel's build runs that pass, and the next update check downloads it again. Cowork checks a cached bundle's signature and every file's hash right before each load, but the window reads those files from disk after that check, and another account could hold a file there open for writing from when an older build left the cache group-writable. The pass removes the cache even when it refuses the home for another account's entry elsewhere. A cache that holds such an entry itself stays where it is, and the refusal names that entry with the others. A cache the pass can't remove stays held for the rest of that launch, so the window serves its bundled renderer and the updater writes nothing there, and the pass, which then writes no marker, removes it at the next launch. Until the pass over its own home has run, and while it refuses that home, a non-prod build's window serves its bundled renderer, and its updater writes nothing into that cache. Prod keeps its cache in userData, outside the home, so nothing there waits. On Windows a home inside the profile needs no such walk, since the profile's own list kept other accounts out before the upgrade. A home outside the profile gets one walk of the whole home, behind the same marker, once its owner-only list is on and verified ([`restrictHomeOutsideProfile`](src/main/private-files.ts)). Node lists every entry, never entering a junction or symbolic link, and one PowerShell run that works under Constrained Language mode reads every owner, with a time limit that grows with the number of entries. An entry whose owner is not the user, Administrators or SYSTEM, or whose owner Windows won't show the user, refuses the home as on macOS and Linux, and stays where it is. `Get-Acl` reads the owner of what a link leads to, so a second PowerShell run reads each junction's and symbolic link's own owner through WMI (`Win32_LogicalFileSecuritySetting`), without following it ([`readLinkOwners`](src/main/private-files.ts)): the user's own links stay, such as the skill junctions cowork-server makes below `projects/<project>/skills` and a package manager's junctions in a Code workspace, and one another account owns refuses the home, wherever it leads, since under an older build another account could have renamed a folder such as `streams` or `files` away and left a junction to its own folder in its place. An entry on another volume is left as it is. An account root another account owns is refused, as on macOS and Linux. That walk also judges the home's `uv` by proven exposure, as the pass does on macOS and Linux, in Windows' terms and with the cheapest evidence first, and removes it, so the installer builds it again, only when another account could write it: when the folder above the home passes a write grant to another account down and `uv` isn't protected from its folder's list, since under an older build the home took its list from that folder; when another account owns an entry in `uv`, a link's own owner included; or when an entry's own list lets another account write it ([`walkHomeOnWindows`](src/main/private-files.ts)). A `uv` whose owners or lists it can't read is not proven, so it stays, with a warning, and the walk judges its entries with the rest of the home. The walk always removes the OTA UI cache. It unlinks each junction or symbolic link in what it removes first, by itself, so the removal never reaches what one leads to. It judges and removes them right after Node's listing, before the owner read of the rest of the home, which is slow, so its verdict on `uv` is made while the sidecar's start still waits. It then reads the owners of everything outside the `coding/` folders, refusing the home at once when it finds an entry another account owns, and reads what the `coding/` folders hold last. A walk that can't remove an exposed `uv` refuses the sidecar's start for the rest of that launch, naming `uv` and saying to remove it, as on macOS and Linux, and a UI cache it can't remove stays held for that launch, so the window serves its bundled renderer. Either failure, or an owner read that fails, writes no marker, so the walk runs again at the next launch. When only the links' owner read fails, an entry the first owner read found another account owns still refuses the home. Boot still waits at most ten seconds for the list, so on a large home the window can open before the list and the walk have finished. The sidecar's start, the install check and a non-prod build's UI cache wait for them, for at most three minutes, and the start and the install check then wait for the walk's verdict on `uv` alone, for at most three minutes more, as on macOS and Linux. Until the walk has checked the home, each file the reads described above take from it passes its own owner read first, except where Windows won't run the owner read at all, as the paragraph above says: such a home gets no list and no walk, and its files are read and written as they are.

The packaged bundle identity (`appId`, `productName`, icon, Linux package name) is also set per kind at build time (`scripts/channel-identity.mjs`), so non-prod builds install as distinct apps beside prod.

Everything under the `~/.cowork-<kind>` home — the data home, uv install, and non-prod server logs — is identical on every OS; only `~` resolves differently. The three OS-managed locations follow each platform's convention:

| Location | macOS | Windows | Linux |
|----------|-------|---------|-------|
| Electron userData | `~/Library/Application Support/<app name>` | `%APPDATA%\<app name>` | `~/.config/<app name>` |
| prod server log (`getPath('logs')`) | `~/Library/Logs/anton` | `%APPDATA%\anton\logs` | `~/.config/anton/logs` |
| Shell-update cache (`anton-updater-<channel>`) | `~/Library/Caches` | `%LOCALAPPDATA%` | `~/.cache` |
| Keychain / secret store | Keychain | Credential Manager (DPAPI) | Secret Service (libsecret) |

The [fresh-install reset function](#fresh-install-reset-macos) below wipes all of these locations; use it as a checklist of everywhere state hides.

> **Caveat — standalone `cowork-server` defaults to prod.** The Electron shell enforces the home split by injecting `COWORK_HOME`. A `cowork-server` launched outside the desktop app — a bare `uv run cowork-server`, or an Alembic command — inherits no `COWORK_HOME` and silently targets the **prod** home `~/.cowork`. Set the target explicitly before any standalone DB or migration work: `COWORK_HOME=~/.cowork-dev` (or `DATABASE_URI=sqlite:///$HOME/.cowork-dev/cowork.db`). Back up the target `.db` first.

---

## Quick Start

### Local development

Both dev modes expect a sibling `cowork-server` directory (override with `COWORK_SERVER_DIR`):

```
parent/
  cowork/              ← this repo
  cowork-server/       ← github.com/mindsdb/cowork-server
```

```bash
npm install
# Electron no longer downloads its binary on install; fetch it once.
npx install-electron --no

# Build everything (main + renderer)
npm run build

# Run locally
npm start
```

Or jump straight into dev mode:

```bash
# Electron dev (hot reload for renderer)
npm run dev

# Web dev (no Electron, opens in browser)
npm run dev:web
```

In dev mode the server runs from source (`uv run cowork-server`), so local Python edits are picked up immediately.

#### Environment variables

Copy `.env.example` to `.env` and fill in any optional tokens (e.g. `VITE_POSTHOG_MINDSHUB_MAIN_PROJECT_TOKEN` for analytics). Vite auto-loads `.env` at build/dev time. The `.env` file is gitignored.

### Dev Mode With Inspector

```bash
npm run dev:debug
```

This opens the Electron app against the Vite dev server and auto-opens Chromium DevTools in a detached window. It runs three processes concurrently:

1. `tsc --watch` for main process
2. `vite dev` for renderer (port 5173)
3. Electron with `VITE_DEV=1` flag

### DEV_MODE (packaged app testing)

The `DEV_MODE` variable in the app's `.env` controls which renderer the app loads. A local `npm run pack` build is prod-kind and reads `~/.cowork/.env`. An unpackaged run is dev-kind and reads `~/.cowork-dev/.env`.

| Value | Behavior |
|-------|----------|
| `full` | Load the bundled renderer only, and skip the OTA cache and the OTA update check |
| `live` | Unpackaged runs only: load from the Vite dev server (`localhost:5173`), which needs `npm run dev:renderer` running separately. A packaged build ignores it, as it ignores `VITE_DEV`, and never loads its window from the dev server |
| _(unset)_ | Production mode — loads OTA-cached UI if available (`prod` builds only — see [Over-the-Air Updates](#over-the-air-updates)), otherwise bundled |

To test a packaged build against the bundled renderer, add `DEV_MODE=full` to `~/.cowork/.env`. Remove the line to return to production behavior.

> **Tip**: If you build the app and it looks outdated, the OTA cache may be serving an older published bundle. Either set `DEV_MODE=full` to bypass it, or clear the cache: `rm -rf ~/Library/Application\ Support/anton/ui-cache/current`

### Fresh-install reset (macOS)

To test first-run onboarding you need a true fresh-install state. App state hides in several places: the cowork homes (`~/.cowork` plus per-build-kind variants), the legacy `~/.anton` home, the Electron userData dirs (**one per build kind** — prod's `anton` plus the Dev/Preview/Staging apps), the prod log dir, the per-channel shell-update caches (`anton-updater-{prod,stable}`), the uv-managed tool installs, and the macOS Keychain (connector OAuth tokens, **one service per kind**: `cowork-oauth` plus `cowork-oauth-{dev,preview,stable}`). This zsh function wipes them all — drop it in `~/.zshrc`:

```zsh
# Reset MindsHub Cowork to a fresh-install state: kills the app, wipes
# per-user state (API keys, chat history, .env, DB, OTA cache, keychain
# tokens), and uninstalls the uv-managed packages so the .app runs full
# onboarding on next launch.
# Usage: anton-reset [--deep]   (--deep also removes uv itself + shims)
anton-reset() {
  local deep=0
  [[ "$1" == "--deep" ]] && deep=1

  echo "About to wipe Cowork state for $(whoami) (HOME: $HOME)"
  (( deep )) && echo "Deep mode: also removes uv and ~/.local/share/uv"
  read -q "?Proceed? [y/N] " || { echo; echo "Aborted."; return 1; }
  echo

  # Stop the app (current product name, plus older builds)
  killall "MindsHub Cowork" 2>/dev/null
  killall Anton 2>/dev/null
  sleep 1

  # Per-user runtime state — all build kinds (prod uses ~/.cowork and the
  # 'anton' userData dir; dev/preview/stable use suffixed homes and their own
  # userData dirs). The userData dirs hold the refresh token and the Keychain
  # marker; the homes hold the fallback refresh-token.dat, if any, and the
  # non-prod ui-cache; the 'anton' userData dir holds prod's ui-cache.
  rm -rf "$HOME/Library/Application Support/anton" \
         "$HOME/Library/Application Support/MindsHub Cowork (Dev)" \
         "$HOME/Library/Application Support/MindsHub Cowork (Preview)" \
         "$HOME/Library/Application Support/MindsHub Cowork (Staging)" \
         "$HOME/Library/Logs/anton" \
         "$HOME/Library/Caches/anton-updater-prod" \
         "$HOME/Library/Caches/anton-updater-stable" \
         "$HOME/.anton" \
         "$HOME/.cowork" "$HOME/.cowork-dev" "$HOME/.cowork-preview" "$HOME/.cowork-stable"
  rm -f  "$HOME/Library/Preferences/com.anton.app.plist"

  # Connector OAuth tokens live in the macOS Keychain, not on disk — one
  # service per build kind (prod keeps the historical unsuffixed name)
  for svc in cowork-oauth cowork-oauth-dev cowork-oauth-preview cowork-oauth-stable; do
    while security delete-generic-password -s "$svc" >/dev/null 2>&1; do :; done
  done

  # uv-installed packages (the installer re-installs these on next run)
  uv tool uninstall anton anton-agent cowork-server 2>/dev/null

  # Deep clean: force the installer to bootstrap uv itself too
  if (( deep )); then
    rm -f  "$HOME/.local/bin/uv" "$HOME/.local/bin/uvx" "$HOME/.local/bin/anton"
    rm -rf "$HOME/.local/share/uv" "$HOME/.cache/uv"
  fi

  # Verify the key file is actually gone (the critical check)
  if [[ -e "$HOME/.anton/.env" || -e "$HOME/.cowork/.env" ]]; then
    echo "STILL THERE: a .env survived the wipe"
    return 1
  fi
  echo "GONE: all Cowork state removed. Relaunch the .app for fresh onboarding."
}
```

---

## Web Build

The cowork SPA also runs as a plain web app, served by the same FastAPI
backend. The renderer is shell-agnostic — there is one source tree, one
component library, and two entrypoints.

### Run dev (web)

```bash
npm run dev:web
```

Web development defaults to MindsHub UI off. In this build, Settings hides LLM Providers and Model Router, the composer hides model and reasoning-effort controls, and questions send `model: null` without a `reasoning_effort` override. The server uses its configured models and role-specific efforts. To configure providers and models in the development UI, run `VITE_PLATFORM_UI=true npm run dev:web`.

This boots both servers:

1. The cowork-server FastAPI backend on `127.0.0.1:26866` (via `uv run cowork-server` from the sibling source directory). `scripts/start-server.mjs` hands it a fresh bearer token, window proof and app secret on stdin, as desktop main does, and keeps the pipe open, so the server exits with `dev:web` (see [Loopback authentication](#loopback-authentication)). It takes the server as ready only when its `/api/v1/health/` answer reports `app_secret_protocol: 2` and proves it holds that app secret. Any other answer means something else holds the port, or the checkout predates the launch hand-off, and `dev:web` stops with an error that says so. It also stops as soon as the server it started exits.
2. Vite dev server on `localhost:5173`, with `BUILD_TARGET=web`, in the `dev:web` process itself. `scripts/dev-web-vite.mjs` hands Vite's config the bearer token and the window proof as an argument to Vite's `createServer`, so neither value enters an environment variable or the client bundle.

The dev server opens at `http://localhost:5173/` (a small Vite
middleware rewrites `/` → `/index-web.html` so the bare URL is
canonical). API calls hit the FastAPI sidecar via Vite's
`/api` proxy, which adds the bearer token and the window proof to a request
whose `Origin` (or, without one, whose `Host` and `Referer`) is Vite's own
page, and removes a window proof from any other request
(`src/renderer/dev-api-proxy.ts`). Press `Ctrl-C` once for a clean
shutdown — vite quiesces first, then the python child.

`dev:web` gives up the window proof's protection. Vite's proxy trusts a request's `Origin`, `Host` and `Referer` headers, and only a browser sets those honestly. Any local process, including an agent's, can send `Origin: http://localhost:5173` and get both values added. Test that an agent can't answer for the person in `npm run dev` or a packaged build.

### Build a production bundle

```bash
npm run build:web
```

Outputs to `dist/renderer-web/` (separate from `dist/renderer/` which is
the Electron build). Drop this directory behind any static-file server
and point its `/api` requests at a running cowork-server process.

### Browser tab icon

Settings > Appearance lets web users upload a browser tab icon independently
of the sidebar logo. PNG, ICO, SVG, and WEBP files must be smaller than 100 KB;
a square image of at least 32 × 32 pixels works best. Changes preview immediately
and persist through the settings API. Removing the override restores the page's
original icon, including a deployment's custom branding. Desktop does not show
this control, and the browser's home-screen icon is unchanged.

### Deployment brand

A web build with MindsHub UI off (`BUILD_TARGET=web` and `VITE_PLATFORM_UI` not `true`) reads an optional brand from its own origin when the page loads. One build then serves any number of deployments, and a deployment changes its brand by serving different files, with no rebuild. Hosted web and desktop never load a brand: their HTML has no reference to it.

| Path | What it is |
|---|---|
| `/brand/brand.js` | A classic script that only assigns `window.COWORK_DEPLOYMENT_BRAND = { ... };` |
| `/brand/brand.css` | A stylesheet, loaded after the app's own CSS |
| `/brand/<file>` | Any image the config names |

The build marks the stock title, favicon comment and icon links with `<!-- cowork-deployment-brand:start -->` and `<!-- cowork-deployment-brand:end -->`. A deployment server can replace that entire region with its escaped title and literal icon links before sending the page. The markers appear only in web builds with MindsHub UI off. Without a replacement, the stock content stays.

The blocking brand script and title line follow this region, before the app's
bundle, so the first render already has the brand. The script must never be
`async` or `defer`. The stylesheet goes last in `<head>`. Cowork ships empty
stock files in `src/renderer/public/brand/`, and `scripts/spa_wrapper.py`
and the frontend image's nginx (`scripts/nginx-frontend.conf`) serve them, so
a deployment that serves nothing of its own looks stock. A hosted deployment
that serves its own brand mounts its files over the image's `/brand/` folder.
nginx sends them with `Cache-Control: no-cache` and an ETag, and answers a
missing one with a 404.

`scripts/spa_wrapper.py` marks its HTML shell responses with `X-Cowork-Spa-Shell: 1`,
including `/`, `/index-web.html` and deep client routes. Assets, API responses
and redirects have no such header. A deployment proxy can use the header to
distinguish the shell from other HTML. The build rejects missing, duplicate or
reordered title and icon anchors, and markers already present in the source.

The hosted build adds the artifact domain (`https://*.mindshub.co`), where draft links and
published full-stack apps live, to the page's CSP meta tag as well.
That tag allows same-origin scripts, inline scripts, styles and images, so the
brand's script, its title line, its stylesheet and its images load there too.
Both changes are made at build time, and either order gives the same page.

Every field is optional. A field that breaks its rule is ignored, with one
console warning, and the rest still apply. Unknown keys are ignored, so the
format only ever gains optional fields.

| Field | Rule | Used for |
|---|---|---|
| `productName` | 1 to 64 characters after trimming | The tab title and the places that name the product |
| `skin` | `{ "id", "label" }`: an id of lowercase letters, digits and single hyphens, up to 32 characters; a label of 1 to 32 characters | A style listed first in Settings > Appearance > Style. `brand.css` styles `body[data-skin="<id>"]` |
| `theme` | `light` or `dark` | The theme a browser starts in |
| `skinLocked` | `true` or `false` | `true` keeps every browser on the default style: the brand's `skin` when its id is not a stock style's (`normal`, `8bit` or `custom`), or Normal otherwise. Settings shows the style without a picker, and the corner and top-bar buttons switch only light and dark. A browser's saved style is kept and comes back once the lock is off. The theme stays each person's choice |
| `logoUrl`, `iconUrl`, `appleTouchIconUrl` | `/brand/<file>`, with an optional `?v=<token>` | The sidebar logo, the tab icon and the home-screen icon |

A person's own Settings win over the brand: a sidebar title, logo or tab icon
set there is shown instead, and clearing the tab icon brings back the brand's.
The style is the one exception while the brand sets `skinLocked: true`.
If `brand.js` doesn't load, or doesn't set an object, the page shows stock
names, styles and icons with no style lock, and logs one console error naming
the file. A server that serves the brand should send `Cache-Control: no-cache`
with an ETag, so a changed brand shows after a reload.

### Platform abstraction

The cowork tree (`src/renderer/cowork/`) **never** touches
`window.antontron` directly. All host-bridge access goes through
`src/renderer/platform/host.ts`, which exposes:

| Method | Electron | Web |
|---|---|---|
| `getPlatform()` / `isMac()` | `'darwin' \| 'win32' \| 'linux'` | `'web'` / `false` |
| `getApiOrigin()` | `http://127.0.0.1:26866` | `window.location.origin` |
| `openExternal(url)` | Electron shell.openExternal | `window.open(url, '_blank')` |
| `openPath` / `showItemInFolder` / `trashItem` | OS shell | `{ ok: false, reason: 'unsupported' }` |
| `serverInfo` / `serverStart` / `serverStop` | IPC to main | static `{running: true, …}` |
| `oauthConnect(...)` | IPC PKCE loopback flow | inline error (redirect-based OAuth not yet wired) |

Affordances that depend on Electron-only bridge calls (server pill +
power button in the sidebar, "Open in OS" / "Show in Finder" /
"Move to Trash" buttons in the artifact views, the
`ServerOfflineHelpModal`) are hidden when `host.isWeb` is true.

### Web entry layout

```
src/renderer/
  index.html              # Electron entry (loads main.tsx)
  index-web.html          # Web entry (loads web-main.tsx)
  main.tsx                # Electron entry: App.tsx → CoworkApp (with onboarding gates)
  web-main.tsx            # Web entry: cowork SPA directly (no onboarding gates)
  platform/host.ts        # Shell abstraction (the only sanctioned bridge surface)
  cowork/                 # The shared SPA — never imports window.antontron
```

`vite.config.ts` branches on `BUILD_TARGET=web`: when set, `rollupOptions.input`
points at `index-web.html` and `outDir` becomes `dist/renderer-web/`. When
unset (the Electron path), behavior is byte-identical to before.

---

## Architecture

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

### Key Design Decisions

- **FastAPI sidecar**: The Electron main process manages the [`cowork-server`](https://github.com/mindsdb/cowork-server) Python FastAPI backend on `127.0.0.1:26866`, installed from [PyPI](https://pypi.org/project/cowork-server/) via `uv tool install`. The renderer communicates exclusively through this HTTP API — there is no PTY or terminal emulator.

- **Minds integration**: The GUI replicates the `/connect` flow — lists minds via REST API, handles datasource selection (normalizes string/object refs), and writes non-credential config to `~/.cowork/.env`. The MindsHub credential itself is never written there; see [MindsHub credentials](#mindshub-credentials).

- **OTA updates**: The React UI and the Python backend update over-the-air (coupled, auto-applied at boot) without a new installer; the Electron shell auto-updates on stable/prod via `electron-updater`, installing on relaunch. See [Over-the-Air Updates](#over-the-air-updates).

- **Upload and request errors**: Cowork shows the server’s explanation when it supplies one. If a proxy returns HTTP 413 without an explanation, Cowork gives guidance in the current UI language. File uploads suggest picking a smaller file or sending fewer files together. Other requests, including text-only chats, suggest sending less content. Other statuses keep the caller’s fallback, such as “Upload failed (502)”. Creating a project still succeeds if its files are refused. cowork-server answers with a 4xx before it writes any file, so only a 4xx makes the toast say the files didn’t upload. After a 5xx, a dropped connection or an unreadable answer, the toast asks the user to check the project’s files before retrying. When an upload succeeds but the server reports a file it didn’t save, such as a dotfile, the new-project toast and the project files rail name that file.

### Loopback authentication

Desktop main passes the selected MindsHub API origin in the sidecar launch. Packaged builds use their baked API host or channel default. For an unpackaged development run, set `MINDS_API_HOST` in the launching shell to select a private gateway. A sidecar that supports this field uses it for account-authenticated inference and derives the publishing destination from it. Older sidecars need an update to enforce the selection.

The standard preview installer uses staging. To package the current Cowork PR against its own deployed MindsHub API, a `pull_request` workflow can call [build-installers.yml](.github/workflows/build-installers.yml) with `build_kind: preview` and `minds_api_url: https://api-pr-cowork-${{ github.event.pull_request.number }}.dev.mindshub.ai`. The build verifies that exact origin against the PR ref before baking it into main and the renderer.

Desktop main makes three values fresh for every launch of the sidecar, each 32 random bytes in hex: the bearer token, the window proof and the app secret. It sets `COWORK_APP_SECRET_STDIN=2` in the sidecar's environment and writes the three as one JSON line to its stdin, `{"app_secret": …, "auth_token": …, "window_proof": …, "stdin_held_open": true, "minds_api_origin": …}`, and keeps stdin open until it stops the sidecar. A sidecar that reads `stdin_held_open` moves the pipe off its stdin before it starts any process and exits when the pipe closes, so it outlives a crashed or force-quit app by seconds at most. Such a sidecar lists `stdin-watch` in its `/health` capabilities. An older sidecar ignores the key and keeps the pipe on its stdin, so main closes the pipe once it answers, and its children never inherit a stdin that does not end. The values live only in desktop main's memory (`src/main/server-auth.ts`, `src/main/app-secret.ts`) and in the sidecar's: nothing writes them to disk or into a process environment, which the agent's code would inherit. cowork-server takes its bearer token from this line alone and removes any `COWORK_AUTH_TOKEN` line from `~/.cowork/.env`. A sidecar whose `/api/v1/health/` does not report `app_secret_protocol: 2` is incompatible, and the start fails, with no legacy fallback. A sidecar that refuses the hand-off exits with one line, `cowork-server: <problem>`, which the start error in the backend help panel repeats. Desktop main never adopts a running sidecar, since only one it spawned in this launch holds this launch's values:

- **Its own sidecar only.** Main records each sidecar it spawns, its process id, command and start time, in `.server_process.<key>.json` in the Cowork home, keyed on the app's userData folder (`src/main/server-record.ts`). Each record is a new `0600` file renamed over its name, a record another account wrote, or a link to one, reads as none, and none is read, written or removed at or below the top of another account's FUSE mount. At the next launch it stops that process and its children (its process group on macOS and Linux, its process tree on Windows), then spawns a fresh one. It stops it only while the record names this build's server command and the process is still the one it spawned: the pid and its recorded start time name one process, also after a version manager's shim `exec`s into the real program, and a record without a start time needs the process to still run the recorded command. A process whose start time or command line can't be read is left running, and its record is kept beside the new one, so the next launch checks it again. The sidecar gets SIGTERM first, and the pipe closes with it, so it drains for 1 s and ends its own children and tasks; what is left of its group goes after it. Main never stops a process it did not start: when anything else holds the sidecar's port at any address, another account's sidecar or a `cowork-server` started from a terminal included, a packaged build leaves it running and starts its own on a free port. A development build fails the start and names the holder instead, since Vite's proxy targets a fixed port. Later starts in the same app process keep the window's port and fail, naming the holder, while another process holds it.
- **Before either secret goes out**, the start checks that the `/health` answer proves this launch's app secret over a fresh challenge, and that the sidecar it spawned is the only process listening on the port (`src/main/server-os.ts`). A sidecar that binds its process id into the proof (`server_pid` and `app_secret_pid_proof`) must be the only listener; an older sidecar's listeners must belong to the process tree main spawned. A lookup that can't answer gets two retries, and the start error names the tool. On macOS, `lsof` run as this user lists no other user's socket, so the start also opens a fresh connection for every request to the port and drops every pooled one before the credentials go out. A start whose spawned process exits fails, whatever still answers the port. The sidecar's `/health` names no owner: the app stamps none, and the empty `OWNER` in the spawn environment outranks an `OWNER` line in a `.env` file.
- **One Cowork per build kind.** A second launch focuses the first window and exits (`app.requestSingleInstanceLock()` in `app.ts`), so it never starts a second sidecar or stops the first one's. A launch while the first one quits relaunches the app once the quit ends. A lock refused because the userData folder isn't writable shows an error naming the folder instead of exiting as if Cowork were open. The lock follows the userData folder, which each build kind has its own of, so a release build and a development build run side by side. Two development checkouts share the userData folder, the Cowork home (`~/.cowork-dev`) and port 26866, so a second one needs its own `--user-data-dir`, `COWORK_DEV_HOME`, `COWORK_SERVER_PORT` and `VITE_RENDERER_PORT`.

`src/shared/server-launch.ts` holds the flag, the protocol number and the header name, which cowork-server's `cowork/app_secret.py` mirrors.

- **Bearer token**: the session's one `onBeforeSendHeaders` listener (`src/main/server-token-listener.ts`) adds it to every renderer request to the sidecar, except from the document preview frame, a frame inside it, or a request with no frame.
- **Window proof** (`X-Cowork-Window-Proof`): the same listener adds it only to a fetch or XMLHttpRequest from the main window's own top-level frame, and removes it from every other request to the sidecar. A frame inside the window, an image, a navigation, a download, another window and a request with no frame go without it. Desktop main's own requests carry both values through `authHeader()`.
- **App secret** (`X-Cowork-App-Secret`): only desktop main's requests on the routes that hold MCP access tokens carry it, once the sidecar has proved over `/health` that it holds the secret.

The listener and `authHeader()` get the bearer token and the window proof only once the sidecar has proved over `/health` that it holds the app secret, and lose both when it stops or exits on its own. While a start is pending, the listener holds every renderer request to `127.0.0.1:<port>` and lets it go when the start publishes both values, or ends without them (`untilServerStartSettles` in `src/main/server-process.ts`). So no renderer request reaches whatever holds the port during a start, and one the sidecar would refuse for want of a token waits for the token instead. Desktop main's own requests are not held.

cowork-server reads its settings from its environment first and from `.env` files second, and the agent's code can write those files. So desktop main and `scripts/start-server.mjs` set four settings in the sidecar's launch environment, after every inherited variable: `COWORK_REQUIRE_AUTH=true`, `COWORK_TENANCY_MODE=local`, `COWORK_TRUST_IDENTITY_HEADERS=false`, and `COWORK_ALLOWED_ORIGINS` as localhost and `127.0.0.1` on the sidecar's port and on the renderer port. `serverSecuritySwitches` in `src/shared/server-launch.ts` builds them, and the script keeps a copy that a test holds equal. A line in `.env` can't change them for a sidecar the app starts. A server started any other way reads them as before, from its environment and then `.env`.

The Claude Code terminal runs with this app's environment minus `COWORK_*`, `MINDSHUB_*`, `CLAUDE_CODE_*`, `CLAUDECODE` and `ANTHROPIC_*`. The git calls in a task's repository run with it minus `COWORK_*` and `MINDSHUB_*` only. Desktop main sets no `OPENAI_*` or `ANTHROPIC_*` variable, so the user's own `OPENAI_*` values reach both, and their `ANTHROPIC_*` values reach the git calls. On Windows, where variable names ignore case, these names match in any case (`src/main/agent-env.ts`).

---

## IPC Reference

All channels defined in `src/shared/ipc-channels.ts`:

| Channel                                             | Direction | Purpose                                   |
| --------------------------------------------------- | --------- | ----------------------------------------- |
| `install:check`                                     | invoke    | Check if cowork-server is installed       |
| `install:start`                                     | invoke    | Run the installer                         |
| `install:log/progress/done/error`                   | send      | Installer status events                   |
| `install:cancel`                                    | invoke    | Cancel an in-progress install             |
| `install:cancelled`                                 | send      | Confirms install was cancelled            |
| `settings:read/save/check-configured/validate`      | invoke    | Settings & API key management             |
| `terms:accept`                                      | invoke    | Record terms acceptance                   |
| `usage-events:get/set`                              | invoke    | The "Send agent usage events" switch in desktop Settings |
| `ui:update-check`                                   | invoke    | Check for OTA UI updates                  |
| `ui:update-apply`                                   | invoke    | Download and apply a pending UI update    |
| `ui:update-status`                                  | send      | Update status events (available/reloading)|
| `server:restart`                                    | invoke    | Restart the FastAPI sidecar               |
| `server:update-status`                              | send      | Server OTA update progress (PyPI check)   |
| `auth:get-access-token`                             | invoke    | Retrieve current access token             |
| `auth:logout`                                       | invoke    | Clear auth session                        |
| `oauth:cancel`                                      | invoke    | Cancel an in-progress PKCE OAuth flow     |
| `mindshub:login`                                    | invoke    | Start MindsHub OAuth login                |
| `mindshub:refresh`                                  | invoke    | Refresh MindsHub token                    |
| `mindshub:finalize`                                 | invoke    | Pick the organization and hand the credential to the sidecar |
| `mindshub:get-cached-token`                         | invoke    | Read cached MindsHub token                |
| `mindshub:list-orgs`                                | invoke    | Organizations this account belongs to     |
| `mindshub:switch-org`                               | invoke    | Change organization and refresh the session credential |
| `app:ready`                                         | send      | App finished initializing                 |
| `app:get-platform/ui-version/open-external`         | invoke    | Platform info, open URLs                  |
| `shell:show-item-in-folder`                         | invoke    | OS shell operations                       |
| `browser:ready`                                     | invoke    | The UI shows the in-app browser; main may register it with the sidecar |
| `browser:show/hide/set-bounds`                      | invoke    | Show a task's in-app browser over the pane's stage, park it while the stage is covered or under 200 px, or stop showing it; show and set-bounds answer whether it draws |
| `browser:navigate/activate-tab`                     | invoke    | The person's back, forward, reload and tab switch |
| `browser:take-over/hand-back`                       | invoke    | The person takes the browser, or hands it back with Done |
| `browser:answer-login/answer-download/clear-data`   | invoke    | Answer a site's sign-in prompt or a waiting download; Sign out of all sites |
| `browser:state`                                     | send      | A task's in-app browser changed (page, tabs, control) |
| `browser:registered`                                | send      | The local server took the in-app browser's registration, so the UI asks `/browse/status` again |

### Provider validation is answered in main, not proxied to the sidecar

`settings:validate` is handled entirely in the main process. The IPC handler is in
`src/main/app.ts` and the validators it calls (`validateMinds`,
`validateOpenAICompatible`, `validateAnthropic`) live in
`src/main/provider-validation.ts`. It never reaches the Python sidecar. The same
logic also lives in the sidecar (`cowork-server/cowork/services/providers.py`), and
that copy answers `POST /api/v1/settings/validate-provider`, which is the path the
**web** build takes because it has no main process.

So a change to how a provider is validated has to land in both places. The two
have drifted before: a fix that moved the MindsHub probe onto the free model
landed in the sidecar and left main probing a paid one, and probing a paid model
means an account with an empty wallet is told its working key is invalid.

The rule both copies follow: probe `mindshub_air`, whose usage draws the free included allowance rather than the wallet, so the result reports reachability and key validity instead of billing state. For `openai-compatible` and `anthropic` a model the caller asked for explicitly is sent as asked; `provider: 'minds'` always sends the probe model and ignores `model` on both copies.

Which copy a given build actually runs is decided by the onboarding screen, not by
the platform alone. The MindsHub card renders a pasted-key form on web and
Keycloak sign-in buttons on Electron (`OnboardingScreen.tsx`), and the pasted-key
form is the only caller that passes `provider: 'minds'`. Since `host.validateProvider`
reaches this IPC channel only under Electron, **main's `validateMinds` has no live
caller**: on desktop the MindsHub path goes through `mindshub:finalize`, which
provisions a key and probes no model. The validators a packaged build does run are
the openai-compatible and anthropic ones, from the BYOK step. Main's MindsHub probe
is kept in step with the sidecar anyway, because the drift is what caused this bug
and a future caller should not have to rediscover it.

Rollout is not symmetric between the two. On `prod` the renderer bundle
hot-updates at boot, while the Electron shell (so everything under `src/main/**`)
downloads its own update in the background (`shellAutoUpdateEnabledFor` in
`src/main/shell-auto-update-rollout.ts`, on by default for `prod` and `stable`)
and only changes on the next relaunch — so each new UI first runs on the previous
shell until the user quits. On `stable` only the shell moves: UI OTA is prod-only
(`otaUiEnabled` in `src/main/update-logic.ts`). Either way a main-process change
lands a relaunch later than a sidecar change, and how far a prod shell may fall
behind before the UI says so is the "Supported desktop window" in
[docs/update-behavior.md](docs/update-behavior.md). See
[Shell updates](#shell-updates-auto-update--installer).

---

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

MindsHub's ingress allows the console origins and no Cowork host, and a per-PR Cowork host cannot be added to a static allow-list. A direct call would therefore work in the packaged app (`webSecurity` is off there) and fail in the web SPA. Going through the sidecar is what lets both hosts read the same thing, which is why Settings → Usage is offered on the hosted build and not filtered off it.

**The credential goes in `X-MindsHub-Authorization`, not `Authorization`.** The
main process overwrites `Authorization` on every loopback request with the
sidecar's own token, so the Keycloak JWT cannot arrive under that name. The
exceptions are requests from the document preview frame, from frames inside
it, and requests with no frame: the main process adds no token to those
(`src/main/document-preview-guard.ts`).

Only `/api/v1/hub/usage/` and the `/api/v1/hub/workspaces/` routes send `X-MindsHub-Authorization`. The sharing reads, `/api/v1/hub/teams/` and `/api/v1/hub/people/`, send none, because cowork-server answers them from the `Authorization` the gateway validated (`cowork.principal.caller_bearer`).

### The MindsHub workspace selector

A bordered control at the bottom of the sidebar, docked with the account row, names the MindsHub workspace you are working in and opens a menu listing every workspace you can use with a check on the active one. A **MindsHub Workspace** is an org-internal container that owns MindsHub resources (API keys, artifacts, model entitlements) and lives in MindsHub. It is not the working folder this app also calls a workspace, which is why the stored key and the code are named `hubWorkspace` throughout. There is no create entry: workspaces are created in the console, and the last row deep-links there.

**One workspace draws nothing.** Everyone starts in `Default` on their own, and
a switch offering only the place you are already in asks a first-time reader to
work out what a workspace is for no benefit. The control appears once the
organization has a second one, which is the first moment "which workspace am I
in" has more than one answer. The count is taken on the rows the sidecar offers,
which already exclude archived workspaces except the one you are currently in.
So a live workspace beside an archived one counts as one and draws nothing, and
a live workspace beside the archived one you are in counts as two and does draw.
The second case is deliberate: the control is the only way out of a workspace
that was archived under you.

**It sits at the bottom rather than the top of the rail.** A workspace is a
container inside the organization, not what a reader starts a task from, and the
top of the rail is where the first task begins. It is not a group inside the
account menu either, which is where it shipped first. Two things were wrong with
that: the current workspace was invisible until you opened the menu, which is
the opposite of what a scope indicator is for, and the account menu is where the
organization selector lands, so two levels of one hierarchy would have nested
inside a menu about identity.

| State | Control |
|-------|---------|
| The gate is off | absent |
| The read has not come back yet | absent |
| MindsHub could not be reached | absent |
| Gate on and reachable, but the org has no workspace | absent |
| One workspace, with nowhere to move to | absent |
| One live workspace and an archived one you are not in | absent |
| One live workspace and the archived one you are in | shown, so you can leave it |
| Two or more, gate on | shown |

A read that has not settled is retried three times over about forty seconds and then left alone. The renderer can mount before the sidecar is listening, so one attempt per session made an ordinary cold-start blip hide the control until the app was relaunched. Two shapes count as unsettled: a thrown transport error or 5xx, and a 200 that says the gate is on but MindsHub could not be reached, which is how the sidecar reports a failed hop to MindsHub in band. A 404 is not retried, because a sidecar without the route will not grow one, and neither is a gate-off answer, because it is definite.

After a successful desktop organization switch, `useMindsOrgs` notifies
`useHubWorkspaces` to discard the old listing and read the new organization.
Late reads and workspace switches from the old organization cannot replace it.
If leaving an archived workspace hides the focused selector, focus moves to the
sidebar's Settings button. Focus already moved elsewhere stays there.

**The switch is a server-side Statsig gate, not a build flag.** MindsHub declares `authorization_ui` in its own `configs/statsig_gates.json`, evaluates it with its server SDK, and reports the verdict; cowork-server reads it and passes it on. So one gate governs the console and this app, and turning the surface off does not need an installer. That matters here specifically: `src/main/**` reaches users only through a new installer, so a `CODING_MODE_OPTIONS_ENABLED`-style preload flag could not be switched off in an incident. `COWORK_HUB_WORKSPACES_FORCE_ON=true` on the sidecar is an ON-only development override for walking the surface where no rule targets you.

**Picking a workspace changes what this app shows, not what a turn is billed to.**
Attribution rides the credential a turn presents, and neither credential carries a
workspace today.

### Which organization the session uses

The access token's `activate_organization` claim decides whose credits a turn
spends. On web it also partitions tasks, settings, and storage; desktop's local
database is not organization-filtered. The current server auth path resolves
that identity for each request. A turn already in flight keeps the scope it
started with; later requests use the refreshed credential's organization.

Packaged desktop sign-in still runs through the Electron bridge and main
process. Main owns the Keycloak session and hands its access token to the
sidecar at `/api/v1/runtime-credential/minds`. Its selection rules live in
[src/shared/minds-orgs.ts](src/shared/minds-orgs.ts), and the Keycloak calls live
in [src/main/minds-auth.ts](src/main/minds-auth.ts).

Three things decide it, in order:

1. **A pick the person made** — stored in `state.json` under
   `preferences.mindsOrganization`, keyed by the Keycloak subject so one
   machine signed into a second account does not inherit the first's choice.
   Only a pick is ever written: the onboarding picker and the account menu.
   Where a sign-in happens to land is not recorded, because the key is a single
   slot and an automatic write to it would replace whatever a person chose —
   possibly another account's, which no guard keyed on the stored value can
   even see.
2. **Company organizations rank ahead of the personal one**, which Keycloak
   names `personal_<userId>`. Within each group the order Keycloak returned is
   kept, so "the first company organization" means the same thing on every
   sign-in.
3. **The claim the token already carried**, which used to be the whole answer.
   That is how turns ended up billed wherever a console tab happened to be
   pointing.

`ensureActiveOrg` switches only when the answer differs from the claim, so an
account with one organization makes no extra round-trip.

Changing it later happens in the account menu's Organization group
(`components/UserMenu.jsx`, hook `hooks/useMindsOrgs.js`). It lives there
because an organization is who pays. A MindsHub workspace is a container inside
one, which is why its picker is its own control lower down the rail rather than
a group in this menu.

Desktop lists and switches through `mindshub:list-orgs` and
`mindshub:switch-org`. Main switches the Keycloak session, refreshes its token,
and hands that token to the sidecar before it reports success. A later failure
switches back, and main stores the preference only after the hand-over succeeds.

Web lists and switches directly against Keycloak through `public-client`;
cowork-server has no organization-switch write proxy. The selector has no
product or authorization feature flag, but it stays hidden until the
same-origin server reports organization-boundary protocol v1 as both enforced
and enabled. That compatibility handshake lets the transition-aware client
deploy before old browser bundles are rejected and the picker is exposed. The
menu shows switch rows only when the listing contains multiple organizations.
Names also come from the listing, including the generated label for a personal
organization; the token claim supplies only its id. An unsuccessful read times
out after ten seconds, keeps the rows hidden, and retries after 2, 8, and 30
seconds.

After Keycloak accepts the web switch `PUT`, Cowork forces
`keycloak.updateToken(-1)`. A confirmed switch, or any result where the `PUT`
may have committed, clears the settings and composer-draft caches and hard
reloads every open same-origin Cowork document. On canonical web, settings and
drafts are namespaced by the initial token's subject and organization as well
as the durable transition epoch. That keeps a close, external Keycloak switch,
and reopen from hydrating the former organization's data; the epoch also means
a late old-document write cannot overwrite or delete the current value. A
switch request that does not settle within ten seconds is treated as possibly
committed. Known refusal statuses 400, 401, 403, and 404 leave the current page
and organization in place.

Web Locks serializes switch attempts across tabs, and a local-storage marker
blocks ordinary token reads from the moment the `PUT` starts until refusal or
reload. Each document remembers the epoch in which its JavaScript heap started
and rechecks it after bfcache restore. A browser without exclusive Web Locks or
writable same-origin storage refuses before sending the `PUT`.

Mandatory reloads are budgeted. A tab that reloads three times inside ten
seconds did no work in between, which is a loop rather than a person changing
organization, so the fourth reload does not happen. That tab has already
cleared its tenant caches and it goes on refusing access tokens, so it fails
closed and visibly instead of reloading forever.

Every authenticated browser API request also carries `X-Cowork-Expected-Organization-Id`, pinned to the organization in which that document started. In MindsHub mode, cowork-server always enforces this boundary for browser JWT requests. A missing header from a pre-protocol bundle receives HTTP 426; a malformed header or one that differs from the gateway-resolved organization receives HTTP 409. Both responses require a reload. This closes the gap between the token check and actual request dispatch, and it also catches a Keycloak session change made from another origin. The client clears tenant state and reloads before consuming such a response.

Canonical-web attachment and project-file bytes use that same authenticated fetch path, then render, open, or download from a checked Blob URL; a native resource navigation cannot attach the expected-organization header. Project HTML preview URLs are the exception: the server mints a short-lived preview token bound to the requesting tenant scope, so a token requested in one organization returns no content after the principal changes. Private artifact `serveUrl` routes are unavailable in MindsHub mode and therefore are not part of the organization-switch protocol.

The initial four-stage rollout was superseded by
[cowork-server#524](https://github.com/mindsdb/cowork-server/pull/524), promoted
to `main` through [#489](https://github.com/mindsdb/cowork-server/pull/489) on
2026-09-13. It removed `COWORK_ORGANIZATION_BOUNDARY_MODE` and enabled the picker
in the dev, staging, and production overlays. There is no audit setting that
can reopen the boundary. The server still logs `organization boundary:` for
refused requests.

`COWORK_ORGANIZATION_SWITCH_ENABLED=false` remains the deployment control for hiding switch targets without weakening enforcement. The capability handshake still requires MindsHub mode and enforced identity before advertising switching. Verify every deployed replica and authenticated browser behavior when checking a rollout; an enabled source value alone does not prove the deployed state.

### Shared-resource permissions come from the server

Hosted Cowork never derives project, skill, project-memory, or instruction permissions from a role in the renderer. Each resource response carries its allowed actions, and a missing capability fails closed: the corresponding rename, edit, disable, or delete control stays unavailable until a fresh server response explicitly allows it. Packaged skills and the General project therefore remain immutable according to the same response contract. The packaged desktop app keeps its local-owner fallback because its files have no organization principal or server-owned capability record.

Attribution is display metadata, not authority. The UI may name the immutable
creator and current last editor, but only the capability fields decide whether a
control is enabled. Protected deletes wait for the server before removing
anything from local state; a refusal keeps the resource, selection, tasks,
drafts, and route in place. Successful protected mutations force a fresh read
generation, superseding any coalesced pre-mutation request so stale attribution
or capabilities cannot overwrite the response that just succeeded.

The server ships first. Because the hosted client fails closed on an absent
capability, a renderer that reaches hosted users before cowork-server#417 is
deployed reads every response as carrying no capabilities, and rename, delete,
edit, and disable go unavailable for everyone, creators and organization admins
included. Deploy cowork-server#417, confirm hosted responses carry
`capabilities`, and only then deploy the renderer.

A person can share their own skill with everyone, read-only, or stop sharing
it. The skill's page and its Edit form show that "Who can use it" control only
when the skill's `capabilities.canShare` is true; a change goes to
`PUT /api/v1/skills/{skill}/sharing` (the Edit form sends it after saving the
rest). Creating a skill (the Write form, Upload and the chat's skill card) asks
the same question, with Only me preselected, only when the skills list's
top-level `canShare` is true, and sends the answer as `shared`. The chat's
skill card creates a skill shared with everyone without the chat's project
scope, since a reader applies the creator's scope. Unlike the other capabilities, a missing `canShare` is false on
every build, desktop included. cowork-server grants it only where each person
keeps their own skills, so hosted Cowork, the desktop app and a deployment
whose skills everyone already shares never show it. Deploy cowork-server
first: against an older server the renderer shows no control and sends no
`shared` field.

The Connections page reads the same way. Each connection carries `managed` and
`shared`, and the page keys its Reconnect, Remove and read-only note on them; a
missing field keeps every control, and cowork-server's 403 enforces the rule
when a change is refused.

### MindsHub mode, single-tenant mode, single-user mode and MindsHub UI

Two separate switches decide what the app shows: how the cowork-server it talks to keeps tenants, and whether the web build carries MindsHub UI. Neither implies the other. The cloud build turns both on; the self-hosted VM runs single-tenant mode with MindsHub UI off.

| Name | Set where | How the app reads it | What changes |
|---|---|---|---|
| MindsHub mode | cowork-server `COWORK_TENANCY_MODE=org`: many organizations, many people | `/health`'s `org_mode`, read at boot (`host.checkConfigured`) into `src/renderer/lib/orgMode.ts` (`useOrgMode`). A web build that can't reach `/health` at boot takes itself for MindsHub mode (`App.tsx`). | Artifacts are addressed by project and id and shared through `PUT /api/v1/artifacts/workspace/{project}/{id}/access`; desktop's `/publish` routes (version history, Stop sharing, Update) are hidden; sharing inside the org can turn on (below). |
| Single-tenant mode | cowork-server `COWORK_TENANCY_MODE=local` with `COWORK_TRUST_IDENTITY_HEADERS=true`: one organization, many people, each with their own space | `org_mode` false | No sharing inside the org: an artifact is shared with people by email, and a skill offers "Who can use it" (Only me, or Everyone (read-only)) where its `capabilities.canShare`, or the skills list's `canShare` for a new skill, is true. |
| Single-user mode | cowork-server `COWORK_TENANCY_MODE=local` without trusted identity headers: the desktop app | `org_mode` false | No sharing inside the org; artifacts share by email. |
| MindsHub UI | the web build flag `VITE_PLATFORM_UI=true`, baked in by `src/renderer/vite.config.ts` and read as `PLATFORM_UI` (`src/renderer/lib/deployment.ts`). The cloud image sets it (`Dockerfile.frontend`, `.github/workflows/build-deploy.yml`). | `PLATFORM_UI` | MindsHub's model, provider and workspace controls, the organization menu and its landing (`lib/orgLanding.js`), and Public as a first share's starting choice. |

### Sharing inside the org

In MindsHub mode, when `GET /api/v1/skills/sharing-capabilities` answers `enabled: true`, skills and artifacts are shared with Only me, Everyone at ‹org›, or Specific teams and people. An artifact also takes people outside the org by email, a password, or a public link. The org's default team ("All members") is never listed: an audience that names it reads as Everyone at ‹org›.

- **Who may pick Everyone at ‹org›:** `canShareSkillsOrg` (`skills.share_org`) for a skill, `canShareArtifactsOrg` (`artifacts.share_org`) for an artifact. Without it the card is grayed with "Only admins can share with everyone in the organization" for a skill. Every built-in MindsHub role holds `artifacts.share_org`, so for an artifact only a custom role that withholds it grays the card, with "Your role can't share with everyone in the organization". MindsHub refuses an artifact save that newly sets everyone without `artifacts.share_org`, whichever client sends it. cowork-server answers that refusal with 403 `{"detail": "<the reason>", "code": "share_org_required"}` on `PUT .../access`, `POST /publish`, and `POST /publish/update`, and `PUT .../access` answers its own check of the same that way, before anything publishes. The app shows the reason once, as it is, with no "Sharing failed:" or "Update failed:" in front and no Try again, since asking again gets the same answer: under the Share panel's choices, and in a toast on the Artifacts page, whose card keeps its state (`publishRefusalMessage` in `components/artifact/publish/publishErrors.js`; the code is `SHARE_ORG_REQUIRED_CODE` in `lib/sharingContract.js`).
- **When MindsHub couldn't be asked:** `permissionsKnown: false` means the `can…` flags say nothing, so a locked control reads "Couldn't reach MindsHub" instead of a permission lock, and the artifact Share panel and the Skills page offer Retry. `teamsKnown: false` means skills shared with the caller's teams are left out of the list; the Skills page says so, with Retry. Such an answer is never cached.
- **Always on:** a skill shared with everyone or with a team can be part of every task for everyone it reaches. The switch on a skill shared with everyone needs `canShareSkillsOrg`; on a team skill it needs edit rights (its owner, a member of one of its teams, or an admin). People named one by one always use a skill on demand.
- **Waiting on reads:** the artifact Share panel waits for the capabilities read and, in MindsHub mode, for the access route. An artifact card there doesn't say who a restricted artifact reaches: cowork-server answers its `orgAllowed`, `ownerOnly`, `allowedTeamIds`, and `allowedUserIds` as null, and `lib/sharingContract.js`'s `readArtifactAudience` reads a null as unknown, never as an empty audience or "Only me". A failed read, or an access answer with nulls, offers Retry and saves nothing. Until the access route answers, the Share button and the panel title read "Share", never "Shared", a draft seeded from the card picks nothing and can't be saved, and the Artifacts list says "Restricted. Open Share to see who can open the link." The Skills page waits for the capabilities read too, and a failed read shows "Couldn't load the sharing settings." with Retry instead of the list.
- **The people directory:** `GET /api/v1/hub/people/` lists the org's members, the caller left out, up to MindsHub's cap; `truncated: true` says there are more. `?ids=` names stored people and `?emails=` finds members past the cap. Typing filters the loaded list and asks nothing. An address the list has is that person. One a list over a minute old, or a capped one, doesn't have reads "Add …", with no claim about the org. Adding it (Enter, Tab, a comma, or a click) holds it as "Checking…" while the app reads the whole list again (`GET /hub/people/`, for a list over a minute old) or asks MindsHub about the address (`?emails=`, past a capped list's end, also once a list read again comes back capped). Then it is added as that member, added as an outside email ("Outside ‹org›"), or reported "Not added: … (not in ‹org›)" where only people in the org may be named; a check that gets no answer leaves it in the input with its reason, and Enter checks again. Only an address a list under a minute old answers for (the list is complete, or MindsHub has answered for that address) reads "Invite … (outside ‹org›)" or "Only people in ‹org›" while it is typed. Addresses are checked with `lib/emailAddress.js`, the rule MindsHub's lookup applies; one cowork-server still refuses (400 `invalid_email`) is reported as not an email, and the rest of its batch is asked again. A stored id cowork-server refuses as no UUID (400 `invalid_id`) reads as an Unknown person and is never asked about again; the rest of its batch is asked again.
- **When MindsHub says no:** a people or teams read that MindsHub refused (403 or 400 `mindshub_refused`) or throttled (429 `mindshub_throttled`) says so in its own words, never as an outage. A refusal reads "MindsHub refused to list your organization's people" (the directory), "MindsHub refused to name some people." (stored people) or "MindsHub refused to list your teams.", with no Retry, since asking again gets the same answer; the next open asks again. A throttle reads "MindsHub is limiting requests. Try again in a minute.", with Retry where the field has one, and nothing asks again on a timer. An outage keeps its "Couldn't load …" line, and Retry where the field has one. `lib/sharingContract.js`'s `readMindsHubFailure` reads the code, and `lib/orgSharing.js`'s `mindsHubFailureText` picks the line.
- **The organization's name:** "Everyone at ‹org›" reads the organization's name from the same two places as the account menu (`useSharingOrgName`, `sharingOrgName` in `lib/orgSharing.js`). The app's own organization list (`useMindsOrgs`' active organization) gives its display name. The browser reads that list only where `GET /api/v1/capabilities/organization-switch` answers enabled (`COWORK_ORGANIZATION_SWITCH_ENABLED`). Without the list, the access token's `activate_organization` claim gives the organization's Keycloak name, which can differ from its display name: it can be a slug, and for an organization MindsHub's staff created it is an id, `staff-org-<uuid>`. With no name known, it reads "Everyone in the organization": MindsHub UI off, the token not read yet, a personal organization (one named `personal_<the viewer's id>`), or a claim that names the organization only by an id: `staff-org-<uuid>`, or `personal_<uuid>` for someone else's personal organization. So where switching is off, the label of such an organization stays generic.

Which file owns what, under `src/renderer/cowork/`:

| File | Owns |
|---|---|
| `lib/sharingContract.js` (`.d.ts`) | The wire field names, one reader per answer field and one builder per request body, `LOAD_STATUS`, the bounds the app mirrors, and the refusal and lookup codes |
| `lib/orgSharing.js` | What the capabilities allow (`isOrgSharingOn`, `orgShareLockReason`, `skillAlwaysOnLock`), the audience choices and their copy (`AUDIENCE_CHOICE`, "Only me", "Specific teams and people"), the default team, and the Share or Shared state |
| `hooks/useOrgSharing.js` | The reads, once per organization: `useSharingCapabilities`, `useMindsHubTeams`, `useKnownPeople`, `useOrgDirectory`, and the organization's name (`useSharingOrgName`) |
| `api.js` | `fetchSkillSharingCapabilities`, `setSkillAccess`, `fetchMindsHubTeams`, `fetchMindsHubDirectory`, `fetchMindsHubPeopleByIds`, `fetchMindsHubPeopleByEmails` |
| `components/AudiencePanel.jsx`, `AudienceOption.jsx` | The cards both panels use (`onlyMeOption`, `everyoneOption`, `specificOption`) |
| `components/RecipientField.jsx`, `hooks/useRecipientTokens.js` | The teams, people and emails picker, and how a typed or pasted address resolves |
| `components/RecipientRows.jsx` | The read-only rows of who something is shared with |
| `components/LoadStatus.jsx` | Loading, a failed read, and the Retry notices |
| `components/SkillAudienceFields.jsx`, `SkillShareMenu.jsx`, `SkillModal.jsx`, `SkillDetail.jsx`, `views/SkillsView.jsx`, `views/useSkillSharing.js` | Skills |
| `components/artifact/publish/AccessChooser.jsx`, `PublishMenu.jsx`, `useArtifactShareState.js`, `usePublish.js`, `publishErrors.js`, `components/artifacts/ArtifactStatus.jsx` | Artifacts |

### Sharing wire names

Requests take snake_case and answers come back camelCase only; `lib/sharingContract.js` reads no other spelling.

| Request field | Answer field | Means |
|---|---|---|
| `org_allowed` | `orgAllowed` | Everyone at ‹org› |
| `allowed_team_ids` | `allowedTeamIds` | Teams, by MindsHub team id |
| `allowed_user_ids` | `allowedUserIds` | People in the org, by MindsHub user id |
| `allowed_emails` (MindsHub mode), `emails` (desktop `POST /publish`) | `accessEmails` | People outside the org, artifacts only |
| `owner_only` | `ownerOnly` | Only me, artifacts only |
| `always_on` | `alwaysOn` | Part of every task, skills only |
| `notify: { user_ids, emails }` | none | The individuals a save adds whom MindsHub emails |

`GET /api/v1/skills/sharing-capabilities` answers `enabled`, `canShareSkillsOrg`, `canWriteSkillsOrg`, `canShareArtifactsOrg`, `permissionsKnown` and `teamsKnown`. It names no organization.

| Sharing limit | Value | Mirrors |
|---|---|---|
| `MAX_IDS_PER_LOOKUP`: ids per `GET /hub/people/?ids=` batch | 50 | MindsHub's `MAX_IDS_PER_LOOKUP` |
| `MAX_EMAILS_PER_LOOKUP`: addresses per `GET /hub/people/?emails=` batch | 50 | MindsHub's `MAX_EMAILS_PER_LOOKUP` |

The per-rule caps (`MAX_TEAMS_PER_RULE` and `MAX_PEOPLE_PER_RULE`, 100 teams and 100 people a rule names, and `MAX_NOTIFY_EMAILS`, 100 outside addresses a save may notify) belong to cowork-server and MindsHub. The app doesn't check them before a save; a save past one shows the server's refusal.

### A model that can't run right now is not selectable

MindsHub's `/v1/models` marks each model with whether it can run for the org
right now: a paid model on a drained wallet, any model once a free org has spent
its free allowance, or a model an org admin's model rule blocks, arrives as
`enabled: false`. That map reaches the renderer as `settings.modelEnabled`, and
`isModelLocked` (`lib/modelCatalog.js`) is the single definition both pickers
read, so the Settings rows and the composer's menu can never disagree about what
a user may choose.

A locked model renders **visible, tagged "Needs credits", disabled, and
carrying an "Add credits" button**. It stays on screen so the model is still
discoverable, and the button is what keeps the row from naming an action it does
not offer: once the row is closed off it is no longer a click target, so a tag
and a tooltip would leave a user told to add credits with nowhere to do it.
`ModelSelect` attaches that button from the option's `locked` flag, so Settings
and the composer cannot end up offering different ways out.

Settings additionally puts a "Top up your balance" link under the picker, but
only when the **current** model is locked — the stranded-pin case, where the
wallet drained under a model already saved. It says nothing about a row the user
is merely looking at, which is why the button on the row is the general answer
and the hint is the specific one.

An admin's model rule is the one reason money cannot fix, so it is told apart.
MindsHub sends each disabled row's `disabled_reason`, and cowork-server relays it
from the MindsHub listing only (never a custom endpoint) as
`modelDisabledReasons`. A row whose reason is `model_restricted` renders
**disabled and tagged "Restricted"**, with the tooltip "An admin in your
organization restricted this model.", and is never `locked`, so it carries no
"Add credits" button. `unavailableModelFields` in `lib/modelCatalog.js` builds
the row fields for both pickers, so they cannot drift. The Settings hint under a
restricted current model names the admin and has no billing link, and Code
Mode's new-task check says "An admin restricted this model. Choose another
model." A server too old to send reasons leaves every disabled row on "Needs
credits", exactly as before. cowork-server relays any non-empty reason string,
so `knownModelDisabledReasons` keeps only `model_restricted`, `wallet_empty`,
`included_allowance_exhausted` and `budget_exceeded`: a row with any other reason
reads as having none, and shows "Needs credits". `mergeRecommendedModels` replaces the reason map
whenever it replaces `modelEnabled` and keeps it whenever it keeps that map, so
a reason never outlives the enabled map it described.
A row whose reason is `budget_exceeded` (a spending budget is used up)
renders disabled and tagged "Budget reached", also never `locked`: credits do not
raise a budget. The Settings hint under such a current model links to the
console's Budgets tab instead.

Why it is not merely tagged: `cowork-server` resolves a stored model it knows
the gateway will deny into an affordable one instead, so allowing the pick meant
the turn ran a different model from the one the picker named. The user was told
one model wrote their code while another did. The stored choice is never
rewritten, so the moment the balance goes positive the original pick resolves
again with nothing to re-select.

Availability is re-read whenever either picker opens, so a top-up made in a
browser unlocks the rows on the next open rather than after a restart. A failed
refresh keeps the map already held, and a model the map does not mention counts
as available, so a degraded response can never empty a picker.

The settings load fills the composer's MindsHub model list. When the server's MindsHub listing is slow or fails, the list comes back empty, or holds the ids the server stored at its last good listing, without labels, effort levels or grouping. The server marks that second case with `"mindsCatalog": "stored"` on `GET /settings/recommended-models`, and the app reads a missing marker as live. Where MindsHub is configured (always on the hosted web app, and elsewhere when `/health` names MindsHub as the ready planning provider), the app retries the MindsHub listing while the list is empty or stored: after 2, 5, 10 and 20 seconds, then every 30 seconds while the app is visible, and at once when the window regains focus or the app becomes visible, unless a retry ran in the last 2 seconds (`hooks/useModelListRetry.js`). A stored list shows the picker as usual while the retries run.

While the list is empty, the composer's model pill reads "Loading models" with a spinner. Once the fourth retry has failed, 37 seconds into a visible wait (the sum of the four backoff delays), the pill reads "Couldn't load models" with no spinner, and its tooltip points to the provider in Settings. The 30-second retries go on, so the list still fills in by itself. A click on either pill retries the MindsHub listing alone, at once or at the end of the 5-second window the availability refresher keeps between requests. A screen reader hears "Models loaded" when the list arrives, and focus on the pill moves to the model picker that replaces it. With no provider configured, the pill still opens Settings.

### The app says how much is left before a task stops

The app reads `GET /hub/usage/` on the sidecar every 30 seconds while signed in,
and again whenever the window regains focus, so a top-up made in a browser shows
up without a relaunch. `useHubUsage` holds the answer. One read carries the free
allowance, the paid balance, auto top up state and credit spend for the period.
`reachable: false` is the resting state, so every surface renders exactly as it
did before this existed until the sidecar says otherwise. A sidecar too old to
serve the route answers 404, which reads as unreachable and paints nothing.

`deriveComposerWarning` in `lib/usageWarnings.js` turns that read into at most one
notice, and it is the only thing that decides which. The notice sits above the
composer rather than in the conversation, so it is in view when the next task
starts and never becomes part of the task history. `usageTransitions` handles the
other half: when the free tokens cross a step of the low band, run out, or auto
top up fails while a task is streaming, `ChatView` drops a card into the timeline
instead, because that turn is still running and the person has not come back to
the composer yet. It reads the same BYOK gate the bar does, so a task billing
someone else's key never hears about these tokens.

Which resource the warning names depends on what the next turn will spend.
Without a paid plan, an explicit MindsHub Air pick runs on the free allowance,
and so does an explicit pick the Free tier covers, one whose `coveredByTier` is
`free`. Without a paid plan, any other explicit pick, including one whose
coverage is unknown, only ever bills the balance. The router can land on either,
so both matter for it. On Plus or Pro no pick spends a free allowance: auth
serves the plan's own windows in the same fields, so `usageTransitions` sends no
free-allowance notice there, and `freeAllowanceState` gives the stopped-task
cards no figure to speak from. The two resources are always named apart. "Out of
tokens" on its own is never one of the outputs.

When nothing is wrong, the bar still says where the free grant stands: "3.4M of
5M free tokens left. Resets on Oct 1." A warning a person first meets at 20% left
is a warning they cannot plan around, and the grant is the only conversion moment
the product has, so it is not left to a blank space. The standing figure is
neutral rather than amber and carries no close button. An uncapped grant has
nothing to count down and gets no figure. A BYOK user, a signed-out one and an
unreachable sidecar get nothing, exactly as before. An empty balance is named
here too, in the same words the warning uses, because it is true and actionable
from the moment it empties rather than from the moment the grant crosses 20%.
The tone stays neutral: while the grant can still pay, nothing is blocked.

An explicit pick that only bills the balance cannot spend the grant, so it gets
no figure, but the bar's height is reserved with a hidden copy of it. Otherwise
switching picks moved the whole composer up and down, and for a free user the
healthy state is the state they are in nearly all month.

Announcing is a separate, permanently mounted `sr-only` region rather than a role
on the bar. `aria-live` announces content CHANGES, so a region has to be in the
DOM and empty first; since the bar is now on screen all month, adding a role to
it when a warning arrives would only be promoting a node that is already there,
and the warning would be silent. The region is polite rather than assertive, and
a standing figure puts nothing in it, so nothing is read out on a poll that only
moves the number.

Closing a notice hides it per dismissal key, not forever. A "low" state is a band
the resource sits in the whole way down, so keying on the kind alone would let one
close hide the last warning until the resource emptied. Both low states carry a
stepped key instead, from `balanceDismissStep` and `freeDismissStep`, so a close
holds for the step it was made in and the next step down asks again. The free
grant's steps are 20%, 10% and 5% remaining, and 20% is also the band's own edge,
so a task that runs from healthy into the band crosses a mark like any other.
That is what lets `usageTransitions` report a crossing mid-task rather than only
reporting the tokens being gone. Every dismissal is forgotten once usage is
healthy, and a standing figure never counts as something to forget. Dismissals are
kept per organization (`useUsageBarDismiss({ scope })`), so closing a warning in one
organization never hides it in another, whose allowance and balance are its own.
Compare's credit notice shares the same store, keys and scope.

Closing the free warning steps down to the standing figure, never to nothing. The
close button means stop shouting, not hide the number, and 20% left is where the
number is worth most. The warning carries that figure with it as `whenDismissed`,
so one place decides what the bar says at rest.

The free grant's 20% line is the console's 80%-used line read from the other side.
`FREE_TOKENS_LOW_FRACTION` is the one place it is written, and Settings reads the
same constant, so the meter's warning tint cannot drift from the bar.

Money moves in the console, never here. Each action opens a console URL through
`usageActionUrl`, except View usage, which opens Settings > Usage wherever the
surface can open Settings (the chat, home and project composers), and the console
elsewhere. A billing owner lands on the form itself: add credits for "Add
funds", the automatic tab for "Set up auto top up". Anyone else gets the billing
page, because every wallet control the console offers is owner-only and a member
following a deep link would reach a dialog they cannot submit.

Each Get Plus or Upgrade control opens the console's plan confirmation through `useUpgradeOffer`, with `?upgrade=<tier>&start_surface=cowork_<placement>` on the link. The same click records `upgrade_clicked` with `placement`, `start_surface`, `tier` and `from_tier`, and `surface` stays `desktop` or `web`, as on every event. The placements live in `UPGRADE_PLACEMENTS` in `src/renderer/lib/startSurface.ts`. A placement outside that list gets no start surface on the link or the event, and a click with no placement records `placement: 'unknown'`. The Manage link and the Add funds and auto top up links carry no start surface.

The left rail carries a usage gauge (`components/usage/UsageGauge.jsx`), decided
by `deriveUsageGauge` in `lib/usageGauge.js`. Collapsed, it is a ring showing the
limit closest to running out; in the wide sidebar it is a bar above the account
row. Each shows a share left and, once a limit is at 20% or less, when more is
available. The limits refresh continuously (usage stops counting 5 hours or 7 days
after it happens), so the time is when room starts to come back, never a full
refill. While the balance pays for the next task (a model the allowance does not
cover, a used-up limit the balance carries on past, or an account with no
allowance), the ring carries a "$" badge, or shows a coin alone when there are no
limits to draw. Colour means the next task is likely to stop, as the banners do:
amber at 20% or less and red at 10% or less only when nothing would take over.
Either gauge opens a panel with what pays, the limits, the balance, the plan offer
for a personal organization's owner, and Manage usage, which opens Settings >
Usage. The pick the gauge reads is App's `currentTaskModel`, passed through
`HubUsageContext` as `model` and `coveredByTier`. Free's two windows come from
auth's `plan.windows`; an older auth sends none and the gauge shows Free's one
figure. `usage_panel_opened` and `usage_panel_action` count opens and actions.
Open `/usage-gauge-fixture.html` under `npm run dev:renderer` for every state,
with `?theme=dark` for the dark pass.

Settings carries the same figures under Usage, on desktop and on the hosted web
build alike: the free grant with its reset date, the balance, the spend for the
period and auto top up state. The web nav drops the sections a hosted user cannot
act on, and Usage is not one of them. It reads the route both hosts already call
and every control opens the console in a browser, so hiding it left a hosted free
user with nowhere to see the grant at all.

To see the notices without an account near its limits, run `npm run dev:renderer`
and open `/usage-bar-fixture.html`. It renders every state from the real
`deriveComposerWarning`, so the copy on the page is the copy a user sees. Add
`?theme=dark` for the dark pass. Each case carries an `id` off its label, so a
screenshot run can crop to one state rather than a page too tall to read.

A task that stops on a billing limit gets a card in its timeline, and the card names the limit that fired. The drained-wallet card (`token_limit`) reads the same usage view through `freeAllowanceState` in `lib/usageWarnings.js`, and stops speaking from it once that view shows a wallet that can pay (a balance `isBalanceEmpty` does not flag): the card stays in the task, and the view describes the account as it is now. A view with no balance, which cowork-server sends when its wallet read fails, leaves the stop standing. With free allowance left, it says the priced model is what stopped and offers Switch to MindsHub Air. On Plus or Pro, the view's allowance figure is the plan's windows rather than a free allowance, so the card reads the windows instead (`airRoom`): while none is used up, it offers the same switch and says the plan's allowance still covers MindsHub Air. With the allowance spent, it names both resources and the reset time, in the sentence the spent-allowance card uses for the same state (`allowanceStopCopy`). It keeps the fixed balance copy, with Add funds only, when the view gives it nothing to go on (usage unreachable, no grant, an uncapped grant, no usable time, or a Plus or Pro plan with a window used up), when there is no Switch to offer (the task already runs on MindsHub Air, Air is not offered or is locked, or there is no message to resend), and when the wallet can pay again, as it can after a top up. The spent-allowance card (`included_allowance_exhausted`) names the reset time the gate sent on the failure, on a desktop or a hosted turn. When the failure carries none, as a hosted turn from an older cowork-server does, the card takes the reset time from the usage view. With no usable time from either, it offers funds alone and promises no reset. For an org with no free grant (the usage view's `freeTokens.limit` is 0, which cowork-server sends when MindsHub reports `free_grant_eligible: false`), `freeAllowanceState` answers `no_grant` and the card shows the console's no-grant sentence (`NO_FREE_GRANT_SENTENCE`) with no reset time, whatever time the gate sent. `free_serving_paused` has its own card: MindsHub's daily spend fuse has paused free serving for every org that cannot pay, which is not the user's allowance, so the card says so and names when it lifts, from the reset time on the failure. Without one, as on a hosted turn from an older cowork-server, it says the pause lasts until the daily budget resets. `model_restricted` is not a billing stop but shares the page: an org admin's model rule refused the model, so the card names the model and an admin, and offers Open Settings only. `budget_exceeded` has its own card: a hard-capped spending budget is used up, which credits do not lift, so the card never asks for funds. Its title names the budget's scope (organization, workspace or API key) from the failure's `budget_scope`, and is neutral when that is missing or unknown. It offers View budgets (the console's Budgets tab, recorded as `billing_opened` with trigger `budget_exceeded`), and Switch to MindsHub Air while the usage view shows the free allowance has room or, on Plus or Pro, no plan window used up. While it offers that switch, its sentence names the allowance Air runs on.

To see those cards, open `/billing-stop-fixture.html` under the same dev server. It renders the drained-wallet card in each usage state and after a top up, the spent-allowance card with the gate's reset time, with the usage view's, with no usable time at all, and for an org with no grant, the paused card with and without a time, the restricted-model card with and without a model name, the budget card with and without Air room, and the connect-a-provider card, all from the components ChatView renders. `?theme=dark` works the same way, and each case has a fixed `id` for cropping.

Settings > Agent tests configured providers by default on desktop and web, independently of `VITE_PLATFORM_UI`. For the Python-served Docker app, set `COWORK_PROVIDER_TESTS_ENABLED=false` in the container environment to skip provider tests on open, save and retry. Recreate the container and reload the page after changing it; the same image supports either value. The setting accepts `true` or `false` and defaults to `true`. The SPA wrapper supplies the value before the renderer starts. Static hosting and desktop retain enabled defaults.

With MindsHub UI off, provider and model controls are hidden, but that does not disable background provider testing. Configure the runtime flag separately when the operator manages providers outside Cowork. Memory and Advanced Settings remain visible, and model or provider error cards direct users to the operator.

An operator can show the composer's model picker in that build at run time. For the Python-served Docker app, set `COWORK_MODEL_PICKER` in the container environment to `default` or `open`; it defaults to `off`, which writes nothing into the page. The picker's first row, "Operator default", sends no model, so the question runs on the operator's role models. The other rows are the models the server lists for the planning provider, less any it lists with `enabled: false`. With none left, the composer shows no picker. In `default` mode each new conversation starts on "Operator default"; in `open` mode it starts on the user's last pick until the page reloads. A conversation saved on a model the picker no longer lists sends no model. Settings' model rows stay hidden in every mode. Recreate the container and reload the page after changing it.

With the picker on, the operator can also let users pick a reasoning effort. Set `COWORK_MODEL_EFFORTS` to a JSON object of each model's efforts users may pick, such as `{"opus-5-5": ["xhigh"]}`. The composer then shows an effort control on a model the object lists, with "Default" first, which sends no effort, then those efforts. With "Operator default", it offers the efforts both `PLANNING_MODEL` and `CODING_MODEL` list there, since the question runs on both. A model the object doesn't list shows no effort control. The server applies the effort to the question's planning and coding calls, not to its router call. The app refuses to start when `COWORK_MODEL_EFFORTS` is set with the picker `off`, or holds anything but lists of lowercase efforts. Without it, the effort control stays hidden.

A conversation keeps the model and effort its latest question sent: cowork-server saves them on the conversation, and the conversation list and a reopened conversation return them, so the composer shows them again after a reload. A pick made in the composer stays on the conversation through the list's background refreshes until a question saves it. A question sent on "Model Router", "Operator default" or "Default" sends no model or effort and names that pick in `reset_picks` instead, so cowork-server clears the saved one and a reload shows the default. A saved model the picker no longer offers, such as one the wallet locks, also goes out as no model, but sends no reset, so the conversation keeps that pin. A conversation with no saved pick shows and sends the default, whatever the home composer shows: the home composer's picks seed only a new conversation.

The Share box in that build follows where cowork-server publishes. When `COWORK_PUBLISH_TOKEN` is set in the container environment, the server publishes with that one shared token, so Share offers no "Only me" (a shared token has no owner to let in) and Public says "Anyone with the URL". Without it, the server publishes to MindsHub with the person's own key, so Share offers "Only me" and Public says "Anyone on the internet with the URL". The SPA wrapper tells the page only whether the token is set, never its value. It reads only the container environment: cowork-server also takes the token from its `.env` files, so a token kept only there still publishes with the shared token while Share offers "Only me", which the publisher refuses. A page served without the wrapper keeps the shared-token choices. Share starts with nothing picked in either case. The wrapper doesn't read `ANTON_PUBLISH_URL` or a saved publish URL, so a deployment that points either at a publisher other than MindsHub, without a shared token, still sees the MindsHub choices.

With testing disabled, Save still persists changes and validates configuration; its tooltip says "Save changes." and no provider test is reported as passed. Existing stored provider results remain available. This controls browser requests, not API authorization. For a failed MindsHub probe the sidecar adds
`providerStatusReasons`, the gateway's own reason per provider type
(`{ code, resetAt }`), and only for a response from the configured MindsHub host.
`mindsProbeNotice` in `lib/providerStatus.js` turns it into the notice under each
role row: no credits (`wallet_empty`), the spent-allowance copy shared with the
card (`included_allowance_exhausted`), the paused copy shared with the card
(the daily fuse), a spent budget with a View budgets link and no funds
action (`budget_exceeded`), a muted slow-down line (`rate_limited`), or a muted
billing-outage line (`policy_unavailable`). The LLM Providers row names the same
stop instead of calling every 429 "Rate limited". A sidecar that sends the map
but names no reason for a failed probe, such as an upstream vendor's 429 that
the gateway relays without its own reason, gets the generic "failed its last
test" warning and no billing notice. Only a sidecar too old to send the map at
all keeps the old check, where any 402 or 429 in the detail reads as no credits.
The map lives in the settings blob beside `providerStatusDetails`: it is left
out of the Save button's dirty check, never written back, cleared for a provider
whose key is edited, and replaced per provider type on every test (a tested type
the sidecar named no reason for is held as `null`, which is how the notice tells
it from a type an old sidecar never classified). To see the notices, the Providers row
copy, the restricted hint and an open picker with a restricted row, open
`/settings-agent-fixture.html` under the same dev server; `?theme=dark` and the
per-case `id`s work the same way.

Settings > Appearance carries "Show where figures came from", on by default and kept with the server's settings (`show_figure_sources`); the switch shows only when the server serves that key. With it on, each figure in a finished answer that cowork-server traced (the `response.figure_sources` event) is a button: a grey dotted underline when a step returned it, a solid amber one when no step did. A figure no step of this turn returned but one of the chat's earlier answers gave also gets the grey underline, and says "Repeated from an earlier answer" with no source listed. Hover or keyboard focus shows where it came from, and a click or Enter lists every source: its SQL and requests with a Copy button each, a web link, Open step, and View file. View file opens the file read only, as it is now: a project file by its path, offered only while the chat is in the project the answer ran in, or a file attached to the chat by its files-store id, offered only while the chat has a project, since the attachment route goes through it. Inside a table the figures share one tab stop and the arrow keys move between them. With the setting off, answers render with no marks.

To see every mark without running such a turn, open `/figure-sources-fixture.html` under the same dev server; `?theme=dark` and the per-case `id`s work the same way. `npx playwright test --config playwright.figure-sources.config.ts` checks on that page that a figure's popover stays on screen on 375x667 and 320x568 phones and at 200% zoom.

---

## The shared browser

The agent and the person share one browser beside the chat. On the web, the browser router serves it under `/browser` on the app's own origin.

- Settings > Agent shows a "Shared browser" group when `GET /browse/status` answers `available: true`. On the web that means a browser router is configured and the person's account may use it. On the desktop it means the app's own browser has registered with the local server. An answered `unavailable` shows no group. Settings and the + menu read the status the same way (`lib/browseStatus.js`): a server with no such route (a 404) predates the browser and counts as an answered `unavailable`, and a read with no answer in 20 s has failed. The renderer sends this call no MindsHub credential header. Settings asks again when the window gets focus, when the tab shows again, and on the desktop when main sends `browser:registered`. As in the + menu, a focus or a visible tab while a read is still out waits for that read, so its 20 s limit still passes.
- An account the browser isn't enabled for gets `available: false` with `status: "not_entitled"`, and the group shows one line: "Not available for your account." An organization whose admin turned the browser off gets `status: "organization_off"`, and the line reads "Your organization turned off the browser." Either way the group still offers Sign out of all sites. When the status call fails before any answer came, on the web or a desktop that hosts the in-app browser, the group says "Couldn't confirm the browser right now. Try again in a moment." with a Retry button, and keeps the switch and Sign out of all sites, which need no answer. A call that fails after an answer keeps that answer.
- The group holds one switch, off by default until the person turns it on. Each task can still switch the browser off from the composer's + menu, whose tooltip names the agent the person set. The + menu shows that switch while `/browse/status` last answered `available: true` (`hooks/useBrowseAvailable.js`, joined in `lib/browserSwitch.js`), so a self-hosted stack, which offers no browser, shows none. The hook reads the status as Settings does (`lib/browseStatus.js`), so a 404 counts as an answered `unavailable` and a read with no answer in 20 s has failed. The hook asks again on focus, when the tab shows again, on the desktop when main sends `browser:registered`, and after a failed read, at 5 s, 15 s and then every 60 s. A failed read keeps the last answer. If a read fails before any answer has come, the switch shows while Settings has the browser on. A task's pane and the web warm-up follow the same answer. A switch that hides keeps the person's Off, so a task started from Home still starts with its browser off. Switching a task's browser off mid-turn leaves the running turn's pane open until that turn ends.
- The group says what runs today: where websites see the browser come from, that sign-ins are kept for later tasks in every organization the person belongs to (on the web until 90 days unused or until the person signs out of all sites; on the desktop until the site signs them out or they sign out of all sites, and a site's session cookies end when the app quits), and that page text and screenshots go to the model provider, which a desktop signed in to MindsHub names as MindsHub. On the web it adds what "Fast answers with Jev" sends: the goal of each browser step, the page's address, title, element names and first 1,500 characters, and the recent steps.
- Sign out of all sites on the web calls `DELETE /browse/logins`, which clears every site's cookies and sign-ins from the browser and from storage. Saved tabs stay. cowork-server answers 424 `browser_unreachable` when its call to the router fails or times out. After a timeout the router can still finish the sign-out, so the group says the sign-out didn't confirm in time and may have finished, and asks the person to sign out again to be sure.
- On the web the browser runs in MindsDB's cloud, so websites see MindsDB's addresses. There is no city, proxy or exit choice, and no setting for a browser service of your own.
- The web pane says, under its header, that what the pane shows and what the person types there, passwords included, pass through Cloudflare and MindsDB's browser service, that the agent's page reads go to the model provider, and, in Settings' own words, what Jev gets and that sign-ins stay. The desktop pane says where page reads go and, while the person holds the browser, that sign-ins stay, also in Settings' words.
- **The commit hold.** The web browser holds a step that submits, buys, sends or deletes until the person approves it on the chat card. That card's question id is `browser:approve:<session_id>:<pending_id>`. Its Approve first calls `POST /browse/approve {session_id, pending_id}` and answers the card only after a 200 that names the same step; on any refusal the card stays open and says why (`lib/browserApproval.js`). An Approve sent again after the card's answer failed doesn't record the approval twice. A card with that prefix whose ids can't be read refuses Approve and runs nothing. Skip, Cancel and every other answer first call `POST /browse/decline {session_id, pending_id}`, which drops the held step and any approval already recorded for it. That call is best effort: the card is answered whatever it answers, a 404 from a server without the route included, or after 10 seconds with no answer. A card with another id, and every card on the desktop, is answered directly. The card names the step's site and action as pills that wrap rather than cut, and while it waits a typing step's text shows whole under them, line breaks kept and with no height cap, since nothing is typed before Approve. Each line break and tab is marked where it falls, ⏎ for a line break and ⇥ for a tab, and so is each invisible character (a zero-width character, a soft hyphen, a bidi control, a tag character or another character that shows as nothing), named by its code point as ⟦U+202E⟧, so the card reads as what is typed; the caption says what the marks mean. A line break each host types as the Enter key can send the text (the desktop keys a text's first 100 characters and inserts the rest); a tab or a lone carriage return goes in as text. The answered step in the turn's steps and a voice call never carry that text, and a voice call can only cancel a held step, or any other card of the agent's approval gate: those are approved on the screen.
- The agent's `response.browser_session_opened` event carries the session id alone, and becomes a Browser step on the turn. The live turn's step opens the pane while the browser is on. A past turn's step opens it only when the person clicks it. A pane the person closes stays closed until the next turn's step or a click.
- The pane mints a viewer link with `POST /browse/embed` each time it shows the viewer, because the router honors a link once. It mints when the pane opens, when the tab becomes visible again, when the network comes back, on Reload, and when the viewer posts `{type: "browser-viewer-closed"}`. It never mints on a timer.
- The pane checks that message's `source` against its own frame, because the sandboxed frame's origin is `null`. Every router refusal of the view is a page that posts that message with a close code. A close that comes before the viewer posts `{type: "browser-viewer-ready"}`, however late, or within 10 seconds of its link, is a failed open, and after two in a row the pane stops asking and offers Try again. A 4401 before ready and 10 seconds or more after the link is the starting page's own link lapsing, so the pane mints again without counting it. On 4503 the pane says every browser is busy, and on 4429 that the person's browser already has 4 tasks open. Neither mints on its own; Try again, the tab coming back and the network coming back still do. The "taking longer" state comes 90 seconds into a wait, and the new links a close brings don't restart that clock.
- The pane frames only `/browser/sessions/<id>/view` for its own session, on the app's own origin, with no user name or password, and refuses an answer with no `ticket_expires_at`, the time by which the link must be opened. The viewer it opens closes at `lease_expires_at`. The frame is sandboxed with `allow-forms allow-scripts`, without `allow-same-origin`. While the tab is hidden the pane drops the frame, so a browser nobody watches can go to sleep.
- On the web, a task that used the browser wakes it early with `POST /browse/provision`, when the task opens and when the person types, at most once every two minutes per task. The desktop wakes nothing.
- The pane takes a grid column from 1160 px up and floats over the chat below that width. `BROWSER_PANE_INLINE_MIN` in `src/renderer/cowork/lib/breakpoints.js` holds the edge for both `useBreakpoint` and `browser-panel.css`.
- The desktop shell frames only its loopback server. Its `frame-src` and `child-src` carry no scheme source such as `https:`, and `src/renderer/shellCsp.test.ts` refuses one.

### The desktop's own browser

On the desktop the shared browser is Electron's own Chromium inside the app's window. It works with a MindsHub account and in bring-your-own-key mode. No browser router, pod, proxy, warm-up or viewer link is involved, and websites see the person's own connection.

- **The bridge.** Electron main serves the routes anton's browser tool calls (`src/main/browser-bridge.ts`) on `127.0.0.1` and a free port. Every request needs this launch's 32-byte key as `Authorization: Bearer`, compared in constant time. The `Host` header must be exactly `127.0.0.1:<port>`, and a request a web browser sends (with `Origin` or `Sec-Fetch-*` headers) is refused, so no web page can drive it. Bodies are capped at 1 MB. There is no `/_embed`, no route that runs script and no cookie export. `GET /healthz` answers `{ok, api}`.
- **Registration.** Main tells the local server where the bridge is with `PUT /api/v1/runtime-credential/browser {url, token}` (`src/main/browser-register.ts`). It sends it only after the UI sends `browser:ready`, and only to a server this app started: a start counts once `/health` proves this launch's app secret and the server is the only process listening on its port, and nothing goes to the port while a start runs, since another local process may be the one answering it. It sends it again after every server start (the same started hook as the MindsHub credential) and after a key change. When the window closes, or the UI reloads, it sends an empty pair, which clears it. The server keeps the pair in memory only, and a server that predates the route answers 404, which leaves the browser off.
- **Accounts.** One profile per account, `<userData>/browser-profiles/<key>` with the key named by the account's data root (`session.fromPath`, folder mode 0700), shared by the account's organizations. It sits under the app's userData because Electron 44 and later keep a `fromPath` session's cookies across a restart only there. An account or organization switch closes every task's tabs and makes a new key, so the old one stops working. The profile and the store follow the account the local server runs on, so they move together with the tasks and the key when the server moves, not when the sign-in does. A launch that can't name its account gets an in-memory profile, whose sign-ins end when the app quits. Saved tabs and signed-in sites live in `<account data root>/browser-host.json`, mode 0600.
- **Tasks.** Each task has its own tabs (one `WebContentsView` each), an active tab, a control record and a one-at-a-time queue (`src/main/browser-sessions.ts`). At most 6 tasks stay live: opening another closes the least recently used one, and the person's own use (input in the page, the pane's buttons, showing or hiding the task) counts as use. One idle for 15 minutes closes too. Neither ever closes the task the pane shows or one the person holds; when those are all the live tasks, another task gets 503 `at_capacity`. Sign-ins stay: a site's persistent cookies last until the site signs the person out or they sign out of all sites, and its session cookies end when the app quits.
- **The views.** Each runs sandboxed with context isolation, no preload, no DevTools and Blink's `AutomationControlled` and `SharedWorker` features off, on its own profile, never the app's default session; a popup's page gets the same preferences. Every permission and device request is denied, and a site that asks for a TLS client certificate gets none. Top-level pages are `http` and `https` only, and the LAN stays reachable. Requests a page makes to the local server's port or the bridge's port are canceled, apart from the two kinds the request listener never sees (see Destinations). The user agent loses the app and Electron tokens. Outside macOS the person's Control+W in a page does nothing, since the app menu's Close would close the window and every task's browser with it. The person's reload chord (Command+R on macOS, Control+R elsewhere) reloads the site, and with Shift it reloads past the cache. A tab the pane doesn't draw, a parked one included, stays laid out at the size the pane last drew at, with one pixel in the window's top-left corner, because Chromium gives a hidden view a zero-sized viewport.
- **Page reads** run in an isolated world (`src/main/browser-page-script.ts`), so element numbers live in that world and nothing is written into the page. Password, one-time-code and card fields, and any field once seen as one of those, never return their value. A watch, started on each new document and when the person takes the browser, marks secret fields so a password the person shows still reads as hidden. Electron runs isolated-world script only once the page stops loading, so the watch starts then: a password shown before the load ends, with no read in between, reads as an ordinary field, and so does one toggled in a closed shadow root before a read has seen it. Ordinary field values are read up to 200 characters. A check frame (Cloudflare, reCAPTCHA, hCaptcha and others) is reported when the person can see it, or by its presence when the page holds it where a read can't see it (a closed shadow root or another frame). A read that takes over 10 seconds answers 409 `page_busy`.
- **Agent input** (`src/main/browser-input.ts`) attaches the view's debugger for one step, sends only `Input.*` commands plus focus emulation, and detaches when the step ends. The mouse moves along eased paths to a random point inside the element. A type or press step focuses its element rather than clicking it, as on the web. Text is typed key by key, with a tab character inserted as text so typing never moves the focus, and past its first 100 characters it is inserted in chunks, so the longest text the contract takes ends inside the step's time limit. Keys are named as `KeyboardEvent.key` names them (`Enter`, `ArrowDown`, `Control+a`), as on the web, and another spelling gets 400. A type, a select, or a press of a key that edits text into a secret field gets 403 `password_field`; Enter, Tab, Escape and the keys that move or submit still go. Typing checks the focus before every key and stops with 409 `stale_element` once it leaves its field. The paste shortcuts are refused, since the person's clipboard may hold a password, and so is a middle click outside macOS and Windows, which pastes the person's last selection. No key event carries a native key code, so a key the page leaves alone never reaches the app menu, where Control+W would close the window on Windows and Linux, and the agent's keys never reach the pane's own key claims.
- **Screenshots** are captured in main, scaled to at most 1024 pixels wide, and the element numbers are drawn into the bitmap there (`src/main/browser-screenshot.ts`).
- **Control.** The agent hands the browser to the person through the API, which answers the control record plus `watching`, whether the app watches the hand-over for what it waits for (`wait_for`) and hands the browser back by itself once the person did it. The pane reports each change of hands to the chat, as the web viewer does, so a task whose turn ended while the person held the browser carries on once it comes back. Only the person's Done in the pane hands it back; the API refuses `holder: "agent"` with 403 `person_only`. While the person holds it, page, action, screenshot, tab and `DELETE /sessions/{id}` calls get 409 `human_in_control`, and a step in flight is cut off, its waits included, and answers 409 too, so no debugger is attached during the person's turn. A step that finished as the person took over answers 200 without its page, and a page read or screenshot that control changed under answers 409. A site's sign-in prompt during the person's own take over leaves the hold theirs.
- **Popups** become tabs of the same task, keeping `window.opener` for sign-in flows, but only within a second of an agent step or the person's own input. While the agent holds the browser they open in the background. A site's username and password prompt goes to the person as a form in the pane, and its values go only to that site.
- **Downloads** land in the account's own folder inside the OS Downloads folder ("Cowork browser"), never loose in it. While the person holds the browser because they took it over themselves, they save at once. Otherwise, the agent's or a page's hand-over included, each one waits, paused in the account's staging folder outside Downloads, until the person picks Save or Don't save in that task's pane; nothing reaches Downloads without that yes. The pane keeps the oldest waiting download on its line and arms Save a moment after it appears, and a task that closes cancels the downloads it left waiting. A task keeps at most 5 downloads waiting and cancels any past them, and a download no task owns is canceled. Two downloads in flight never get one name. On macOS each saved file gets the `com.apple.quarantine` mark, so Gatekeeper checks it before it first opens; a file that can't be marked is removed and reads as interrupted. Chromium writes a download's first bytes to a temporary file in the OS Downloads folder before it moves to staging.
- **Destinations.** Besides the local server's and the bridge's ports, every page request to MindsHub's own hosts (every name under `mindshub.ai` except the apex and `docs.mindshub.ai`, and all of `mdb.ai` and `4nton.ai`) or to a cloud metadata address (`169.254.0.0/16`, `fe80::/10`, AWS's `fd00:ec2::254`, their mapped forms and metadata names) is canceled, and an agent step that asks for one gets 400 with the reason. A name is also checked by what it answers, through the profile's own resolver: an answer in `169.254.0.0/16` or `fd00:ec2::254` is canceled anywhere, and a loopback answer on the local server's or the bridge's port. An `fe80::` answer is not, since LAN names often give one beside their IPv4 address. Two limits remain. A name that changes its answer between that check and the page's own lookup (DNS rebinding) gets through, and so do a service worker's WebSockets and any WebTransport session, since the request listener sees only a WebSocket that belongs to a frame and no WebTransport at all. Shared workers, whose WebSockets would skip it too, are off in every view. Private ranges and the LAN stay reachable.
- **The pane** (`LocalBrowserStage.jsx`) mounts no frame. It shows the task once when it opens, reports its stage's bounds as they change, and main places the task's tab there. The native view draws above the page, so the pane parks it off screen while anything draws over it (`lib/nativeOverlay.js`, raised by `Modal`, `OutsidePressLayer`, `Select` and `Combobox` while open, a shown toast, the floating rail drawer, the narrow sidebar popout and the update curtain) or the sign-in form shows. Main also parks it for any stage under 200 px in either direction after the UI zoom, Code mode's hidden panel included, so the page never draws outside its stage. Only main knows the UI zoom, so main answers each show and each new set of bounds with whether it draws there. A stage too small to draw in, in a short window or a zoomed UI, says "Make the window bigger to see the page", during a take over too. Only the answer to the latest bounds counts, so a task that opens again, or the next task, waits for main's answer to its own show. The line never shows while an overlay is open or the sign-in form shows, since those are why nothing draws then. Parked or not, the task stays the one the pane shows until the pane closes or the task changes, so idle close and the live-task cap still spare it. Its header has back, forward, reload, Take over and Done. While the person holds the browser, the hint names where the page is before the agent's reason: an http(s) page's host ("Your turn on example.com: …"), else its scheme and path with no query or fragment ("about:blank"), and never the page's title, so a lookalike page can't pass its words off as the app's. A download waiting for Save gets its own wrapping row, so Save and Don't save stay in the narrowest pane. Every IPC handler answers only the app's own main frame.
- **Settings** on the desktop say that websites see the person's own connection, that the agent's code runs as the person and can read this browser's sign-ins, that some sites, Google's sign-in among them, refuse sign-in from an app's built-in browser, and that sign-ins last until the site signs the person out or they sign out of all sites, with some sites signing them out when the app quits. While the app is signed in to MindsHub, the model-provider line names MindsHub. Sign out of all sites clears the profile's cookies, storage and cache and the sites the store remembers, and closes every tab.
- **Usage events.** Desktop Settings shows "Send agent usage events" regardless of browser availability. The switch is on by default. The agent sends MindsDB usage events with an installation ID, including events from its browser. Completed turns carry the signed-in user's account and organization IDs. MindsDB can use the installation ID to link other agent events to the same account. Agent events exclude messages and file contents. Browser events also exclude page text and the addresses visited. Turning the switch off writes `COWORK_USAGE_EVENTS=false` to the account's dotenv. On the next restart, the app starts the server with `ANTON_ANALYTICS_ENABLED=false`, which stops the agent's events. The desktop app continues sending its own analytics.
- **The Electron floor.** The in-app browser holds the person's sign-ins, so it runs only on a supported Electron: 44 or later (`MIN_IN_APP_BROWSER_ELECTRON_MAJOR` in `src/shared/browser-contract.ts`, raised as majors leave support and never lowered). Below it the preload reports `supportsInAppBrowser: false`, the host never starts its bridge and registers nothing, so the shell's turns get no browser tool and the UI shows no pane. `e2e/in-app-browser.spec.ts` skips below the floor.
- **Version skew.** The preload reports `supportsInAppBrowser`. An older shell has no flag, so the UI shows no desktop pane. A UI that never sends `browser:ready` never gets the browser registered, so its turns get no browser tool.
- **Limits.** At most 6 live tasks (another gets 503 `at_capacity` when the pane shows or the person holds all six), 20 tabs per task, and 100 saved tabs per project (a new name past them gets 409 `too_many_saved_tabs`), the same per-project number as the web, which `saved_tabs.json`'s `limits` pins.
- **The contract.** `src/shared/browser-contract.ts` types the routes and the IPC. `src/main/__fixtures__/browser-contract` holds verbatim copies of anton's contract fixtures, and `browser-contract.test.ts` and `browser-bridge.contract.test.ts` hold the host to them. `src/renderer/cowork/__fixtures__/browser-router` holds verbatim copies of cowork-server's browser router answers (the embed link, an approval, sign-out), which the web pane and Settings are tested against. `POST /sessions` answers `{session_id, resumed, url}` with `url` null before a page loads, and `DELETE /sessions/{id}/sites/{site}` drops a site's record, not its cookies. `e2e/in-app-browser.spec.ts` drives the real host in Electron (`npm run build:main && npx playwright test e2e/in-app-browser.spec.ts`).

---

## Live-app slot notices

If a launch was refused because the app slots were full, Cowork shows a persistent
notice when the server reports available capacity. You can then ask your agent
to launch again. The notice does not reserve a slot or launch the app.

The app checks `/api/v1/live-apps/availability` every 15 seconds while its tab is
visible, and when you return to it. This works on every page without sending a
chat message, including for someone who has never launched an app. It runs only
when `/health` reports `live_apps`. The server retains each notice until a visible
toast has displayed it and Cowork acknowledges its id. Failed reads and
acknowledgements retry; after each failed read the next check waits twice as long,
up to one minute, and a successful read returns to 15 seconds. Repeated replies do
not create duplicate toasts. A new refusal closes a notice already acknowledged, so
the next one shows as new. A change to the authenticated scope clears the previous
person's notice.

---

## Over-the-Air Updates

MindsHub Cowork updates three independently-versioned pieces, each through its own mechanism, so most updates land without the user reinstalling anything:

- **UI** (React renderer) and **Server** (Python `cowork-server` sidecar) update fully over-the-air — no new `.dmg`/`.exe` needed. These two are **coupled** and auto-apply together at boot (server first, then UI).
- **Shell** (the Electron app binary — everything in `src/main/` and the preload) can't hot-update itself, but on stable/prod it no longer requires a hand reinstall: an `electron-updater` background download installs the new build on the next relaunch (ENG-850). A manually-downloaded installer remains the fallback (ENG-849). The shell is **independent** of the UI/server pair and always needs a restart to take effect.

That coupling split is why the user never sees a single combined "3 updates" prompt — the seamless UI/server pair and the restart-required shell are different surfaces. For *when* updates apply (boot vs. periodic checks, the server-down recovery exception, the `UI_UPDATE_MODE` escape hatch) and **what the user sees for each combination of pending updates**, see [docs/update-behavior.md](docs/update-behavior.md).

UI OTA is gated by build kind (ENG-670): enabled in **`prod` builds only** — `stable`, `preview`, and `dev` builds always run their bundled renderer so testers see the branch under test.

### Server updates (source-aware)

The server updater detects how `cowork-server` was installed (from the tool venv's `direct_url.json`) and updates accordingly:

- **git install** — re-pulls the configured branch/tag HEAD for `cowork-server` **and** `anton` (trigger: changed remote commit SHA via `git ls-remote`)
- **PyPI install** — version comparison against [PyPI](https://pypi.org/project/cowork-server/), then `uv tool install --upgrade`

After an upgrade the server is restarted and probed via `/health` and an authenticated route; on failure the previous version is reinstalled automatically, and the rollback itself is health-verified (a still-broken rollback raises a critical notification rather than being reported as recovered). A new build that fails after migrating its database does not strand the previous one: cowork-server copies the database to `cowork.db.pre-migration` before a pending migration, and the app puts that copy back before the previous version starts (`src/main/migration-backup.ts`; see [docs/update-behavior.md](docs/update-behavior.md#the-pre-migration-database-backup) for when it restores and deletes the copy). If the server is **down**, an available server update is applied immediately regardless of update mode — recovery, not routine maintenance. Set `COWORK_SERVER_DISABLE_AUTOUPDATE=1` to opt out.

See `src/main/server-updater.ts` for the implementation.

### UI updates (GitHub Releases)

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
6. **The update is applied automatically at boot** — the UI reloads silently, no user choice involved. There is no manual/auto setting in Settings anymore (ENG-858); `UI_UPDATE_MODE` in `~/.anton/.env` remains as an env-only support/QA escape hatch, not a user-facing preference. A mid-session periodic check (every 4h) still only surfaces a banner and never auto-applies, so a long-running session can always see and apply an update without an unplanned reload. A freshly-swapped bundle must finish loading within 15s or it is rolled back and quarantined. See [docs/update-behavior.md](docs/update-behavior.md) for the full timing rules.

### Shell updates (auto-update / installer)

The Electron **shell** (`src/main/`, preload, native deps) can't hot-swap itself while running, so it updates one of two ways:

- **Automatic (ENG-850)** — packaged `stable` and `prod` builds carry a channel-specific [`electron-updater`](https://www.electron.build/auto-update) feed under `downloads.mindshub.ai/mindshub-cowork/updates/`. It checks at boot and every 4h — and every 30 minutes once a build is downloaded and waiting for a restart, so the pending installer can't go stale while the feed moves on — downloads the new build in the background, and installs it on the next relaunch (auto mode installs on a normal quit; the quit path first drains any in-flight UI/server apply so the two can't overlap). Enabled by default on both **stable** and **prod** (stable led the rollout ring); `SHELL_AUTO_UPDATE_ENABLED=false` is the emergency kill switch for either ring. `preview`/`dev` fail closed. A downloaded target is persisted so the next launch can detect and report a shell update that didn't actually apply. Signature/checksum failures are terminal for auto-update and fall back to the manual path.
- **Manual notice (ENG-849)** — a `prod`-only fallback (also shown when auto-update is disabled or has failed): the poll compares the installed shell CalVer against `shellVersion` in `latest.json` and, if newer, shows a dismissible "New version available — Download" banner (per-version dismissal) linking to the installer on `downloads.mindshub.ai`. **Detection only** — it never downloads or installs.

Both surface in the sidebar and in Settings → Updates, through the one update coordinator (`src/shared/update-coordinator.ts`) that also folds in the UI/server OTA state, so the two surfaces show the same banner and the same single Restart. See `src/main/shell-auto-update-runtime.ts` (auto-update state machine), `checkForShellUpdate()` in `src/main/updater.ts` (manual notice), and "The update coordinator" in `docs/update-behavior.md`.

#### Publishing

| Trigger | When | Version |
| --- | --- | --- |
| **Push to `main`** (normal path) | Every merge — the release train's auto-release calls `publish-ui` | Canonical CalVer, identical to the prod installer (e.g. `2.26.7.16.1`) |
| **Manual dispatch** | [Actions UI](https://github.com/mindsdb/cowork/actions/workflows/publish-ui.yml) → Run workflow — re-publish/backfill | Entered version, or derived from `git describe` if empty |

The signing job runs in the `ui-signing` GitHub environment, which admits only `main`, so a dispatch from any other branch stops before it signs. The workflow checks for duplicate versions and skips if already published. Because the client refuses downgrades, un-shipping a bad bundle means publishing a **newer** fixed version, not re-pointing `latest.json` at an older one.

#### Verifying a deploy

- **Manifest**: https://mindsdb.github.io/antontron-releases/latest.json
- **Release**: https://github.com/mindsdb/antontron-releases/releases
- **In the app**: Settings → Updates shows App, UI, and Server versions

### Security

- Every UI bundle is signed with **Ed25519** at release. The signing job holds `UI_SIGNING_KEY` and runs nothing but `scripts/sign-ui-bundle.mjs`. The app trusts only the public key in `src/main/ui-release-public-key.ts`, and the signer refuses a key whose public half differs from it. An unpackaged run (`npm run dev`, the e2e suites) also trusts `COWORK_OTA_TEST_PUBLIC_KEY`; a packaged build never reads it.
- At download, the app checks the signature on `latest.json`, then the tarball against the signed SHA-256 before extraction, then the extracted folder against its signed file list. A missing, changed or extra file, or a symlink, discards the update, and the app keeps the UI it has.
- Right before **every load** of the main window from the cache, the app checks the folder against its signed file list again and hashes every file. Every load means the first load, sign-out, a sign-in that changes the data root, View → Reload and Force Reload, and the page reloading itself. A slot that fails is deleted and the bundled renderer loads, so the next check downloads a clean bundle. The version and the server floor come from the signed manifest. The UI version the app reports is the version of the slot the window loaded, and only while the app can still read files from that slot. So it reports no UI version while the bundled renderer runs, after the app refuses the slot, and between an activation and the reload that follows it.
- While the window runs, a `file://` handler serves every file of the loaded update through `readServedUiFile` in `src/main/ui-updater.ts`. It returns a file only when its SHA-256 matches the manifest verified at that load. A changed file gets a 404, and the app refuses the slot, so the next load serves the bundled renderer. Files outside the UI cache pass through the handler unchanged. Chromium does not load a dedicated worker's script through that handler, so only the folder check before the load covers one. The renderer starts no worker today.
- Previous UI version kept on disk for automatic **rollback**; a bundle that fails its post-swap load check is rolled back and **quarantined** (never re-applied)
- A cache slot is served only when its signed version is strictly **newer than the bundled renderer**, so a stale or legacy cache can never downgrade the UI. A slot an older shell wrote from an unsigned bundle has no signed manifest, so it is deleted at the first launch. A slot an older shell took from a signed bundle also holds that shell's `.ota-meta.json`; the app removes that file once the signature checks out, and then checks the slot's files as usual.
- OTA runs only in `prod` builds; the gate fails safe to OFF if the packaged build kind is missing or unrecognized
- All downloads over HTTPS
- `RELEASES_TOKEN` only has write access to the public releases repo, and it can't publish a bundle the app accepts, because it never meets the signing key

### Boot sequence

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

### File layout (on disk)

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

---

## Desktop Builds & Releasing

> This section applies to the **packaged Electron app** (macOS `.pkg` / Windows `.exe`). Not relevant for local development or Docker deployments.

### Releasing

The single source of truth for the app version is [`package.json`](package.json) (`"version"`).

1. Open a PR that bumps `"version"` in `package.json` (e.g. `2.0.5` → `2.0.6`).
2. Merge to `main`.
3. [`.github/workflows/prod-build-deploy.yml`](.github/workflows/prod-build-deploy.yml) automatically creates the git tag and GitHub release, then cuts the installers from it in the same run via [`build-installers.yml`](.github/workflows/build-installers.yml), which builds, signs, and uploads them to S3.

**Don't:**
- Create GitHub releases manually — the `v*` tag namespace is locked via a repo ruleset.
- Push `v*` tags directly — same protection applies.
- Edit `"version"` in `package.json` outside a dedicated bump PR — keep version bumps small and reviewable.

Anything under [`.github/`](.github/) is owned by `@mindsdb/devops` via [CODEOWNERS](.github/CODEOWNERS). PRs touching workflows require their review.

For hotfixes or out-of-band releases, coordinate with `@mindsdb/devops` to bypass the tag ruleset. The prod upload job still verifies `package.json` version matches the release tag.

### Building locally

```bash
# macOS — unsigned DMG (universal: x64 + arm64)
npm run dist:mac

# macOS — .app only, no DMG (faster, unsigned)
npm run pack

# Windows — NSIS installer (x64)
npm run dist:win
```

Prerequisites: Node.js 18+, npm. For signed builds: Apple Developer certificates (macOS) or EV code signing certificate (Windows).

#### Building from local uncommitted source (via parent Makefile)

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

### Code signing

<details>
<summary>macOS Code Signing + Notarization</summary>

#### 1. Get certificates from Apple Developer portal

You need two certificates:

- **Developer ID Application** — signs the app binary
- **Developer ID Installer** — signs the DMG/pkg (optional but recommended)

```bash
security find-identity -v -p codesigning
# Should show: "Developer ID Application: Your Org (TEAMID)"
```

#### 2. Set environment variables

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

#### 3. Build signed + notarized

```bash
npm run dist:mac
# electron-builder will: sign -> notarize -> staple -> create DMG
```

The `electron-builder.yml` config and `scripts/notarize.js` hook are already included in this repo. The hardened-runtime entitlements (`build/entitlements.mac.plist`) are required because Electron uses JIT and dynamic linking. They grant neither `allow-dyld-environment-variables` nor `disable-library-validation`, so the app and its helpers load only libraries signed by the same team (see [Release hardening](#release-hardening)).

#### Troubleshooting

```bash
codesign -dv --verbose=4 "release/mac-universal/MindsHub Cowork.app"
xcrun stapler validate "release/MindsHub Cowork-0.1.0-universal.dmg"
```

</details>

<details>
<summary>Windows Code Signing</summary>

#### Option A: EV Certificate (USB token)

```bash
export CSC_LINK="/path/to/certificate.pfx"
export CSC_KEY_PASSWORD="your-password"
npm run dist:win
```

#### Option B: Azure Trusted Signing (cloud-based, recommended for CI)

See `scripts/azure-sign.js` for the signing hook configuration.

#### Option C: Self-signed (dev/testing only)

```powershell
$cert = New-SelfSignedCertificate -Subject "CN=Cowork Dev" -Type CodeSigningCert -CertStoreLocation Cert:\CurrentUser\My
Export-PfxCertificate -Cert $cert -FilePath cowork-dev.pfx -Password (ConvertTo-SecureString -String "password" -Force -AsPlainText)
```

> Self-signed apps trigger SmartScreen warnings. Only EV certs or Azure Trusted Signing build SmartScreen reputation.

</details>

### Release hardening

A packaged build closes the ways a program running as the user could start the app's own binary and load code of its own into it.

- **Electron fuses.** `electronFuses` in `electron-builder.yml` writes five fuses into every packaged build before signing, on both slices of the universal macOS app. `runAsNode`, `enableNodeOptionsEnvironmentVariable` and `enableNodeCliInspectArguments` are off. `enableEmbeddedAsarIntegrityValidation` and `onlyLoadAppFromAsar` are on. `grantFileProtocolExtraPrivileges` stays at Electron's default (on): with it off, Electron no longer serves `app.asar` over `file://`, and the main window loads its renderer that way, so it can go off only once the renderer loads through a custom scheme. `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS` and `--inspect` have no effect. On macOS and Windows, Electron checks the archive header against the packaged hash when it opens `app.asar` and verifies file contents as it reads them. Linux builds use `onlyLoadAppFromAsar`; Electron provides embedded archive integrity checks on macOS and Windows only. `resetAdHocDarwinSignature` re-signs an unsigned local build ad hoc, so it still launches on Apple Silicon. `scripts/release-fuses.mjs` holds the expected values, and `src/main/release-hardening.invariant.test.ts` pins the config to them. To read a build's fuses, use `npx @electron/fuses read --app <path>`. On a universal app, that reads only the first slice, and `checkFuses` in `scripts/release-fuses.mjs` reads every slice.
- **Entitlements.** The app and its helpers are signed without `allow-dyld-environment-variables` and `disable-library-validation`.
- **Launch switches.** A packaged build exits at start, before any window exists, when its command line carries a switch that hands it or its traffic to whoever started it. The list is `DENIED_LAUNCH_SWITCHES` in `src/main/launch-guard.ts`. It holds `--remote-debugging-port` and `--remote-debugging-pipe`, the switches that start a caller-chosen program in place of a child process, and the switches that expose the app's HTTPS traffic. It also holds `--host-rules` and `--host-resolver-rules`, which redirect the app's requests, `--disable-web-security`, which turns off the same-origin policy, and `--js-flags`, which passes the caller's flags to V8. The tracing switches `--trace-startup`, `--trace-config-file`, `--trace-perfetto-config`, `--trace-perfetto-config-file`, `--enable-tracing`, `--trace-to-console` and `--enable-background-tracing` are on the list too: with the `netlog` category, a trace writes the app's request headers, tokens included, to a file or the console the caller names. For the same reason, the build refuses an `--enable-features` value that names `EnablePerfettoSystemTracing` (`DENIED_LAUNCH_FEATURES`), which hands a trace to a system tracing service; other features stay allowed. The build also refuses a `--proxy-bypass-list` that removes Chromium's loopback exemption (`<-loopback>`): the local server speaks plain HTTP on loopback, so a proxy would read its traffic. Other proxy switches and bypass lists stay allowed. It also refuses `NODE_USE_ENV_PROXY=1`: Node reads it before the main script runs, and with `HTTP_PROXY` it would send main's own requests to the local server through that proxy. A refused launch writes its reason line and a diagnostic line to stderr, appends the diagnostic to `launch-guard.log` in Electron's logs folder (`app.getPath('logs')`, read before the app sets its name: `~/Library/Logs/<package name>` on macOS), and exits with status 1. For a prod build, that is the folder Help → "Reveal Logs in Finder" opens ("Show Logs in Explorer" on Windows, "Show Logs in File Manager" on Linux). A staging or preview build's Help item opens the `logs` folder under its own Cowork home instead, so look for `launch-guard.log` in Electron's logs folder. The same `<-loopback>` rule can also arrive through an operating system proxy setting or a proxy environment variable, and either can change while the app runs. So the main window's token listener asks the session how it routes each request to the local server, as its last check before it adds the bearer token and the window proof, after any wait for a server start (`src/main/loopback-proxy.ts`). When the route is anything but `DIRECT`, the listener cancels the request and logs the `ERROR` diagnostic `launch_guard_refused_loopback_proxied`, once per session. An ordinary manual or PAC proxy keeps loopback `DIRECT`, and the window's own `file://` load never waits on a proxy lookup. At start, the build also deletes `SSLKEYLOGFILE` and `NODE_TLS_REJECT_UNAUTHORIZED` from its environment. It deletes the development overrides that choose the local server, what gets installed and where tokens go as well (`UV_TOOL_DIR`, `UV_TOOL_BIN_DIR`, `COWORK_SERVER_DIR`, `COWORK_SERVER_PACKAGE`, `ANTON_PACKAGE`, `COWORK_SERVER_REF`, `ANTON_REF`, `COWORK_SERVER_CHANNEL`, `COWORK_SERVER_MIN_VERSION`, `MINDS_API_HOST` and `ANTON_DEVTOOLS`), so it uses the values baked in at build time. `SCRUBBED_LAUNCH_ENV` in `src/main/launch-guard.ts` holds the list. The only exception to the refusals and to the route check is a run whose Node inspector is active, which only a copy with the inspector fuse turned back on can reach. To debug, use `npm run dev` or `npm run dev:debug`.
- **HTML lint mode.** anton checks generated pages by running this binary with `ANTON_HTML_LINT_TARGET`. A packaged build runs the lint runner shipped inside `app.asar` (`src/main/html-lint-runner.ts`) and ignores `ANTON_HTML_LINT_RUNNER`. The lint window serves a file target from its own folder through a lint-only scheme, so module scripts and `fetch` of sibling files work as they do in the app's viewer. The folder sits under `cowork-lint://artifact/page/`, not at the origin root, so a root-absolute reference such as `/app.js` fails the lint as it fails in the viewer. An unpackaged run still loads the runner anton names.
- **Certificates.** With the `nodeOptions` fuse off, Electron removes `NODE_EXTRA_CA_CERTS` from the environment. Desktop main's own Node HTTPS clients trust the operating system's root store, and the Node programs the server starts get `NODE_USE_SYSTEM_CA=1`, so a corporate root installed in the system store keeps working for them. The Python server itself still honors `SSL_CERT_FILE`, `REQUESTS_CA_BUNDLE`, `CURL_CA_BUNDLE` and `HTTPS_PROXY` from the environment the app starts with. On Linux, `SSL_CERT_FILE` and `SSL_CERT_DIR` also replace the paths Node reads the system store from.
- **CI.** The macOS and Windows builds run `scripts/release-app-check.mjs` on the app before upload: the fuses, and on macOS the entitlements. The macOS and Windows setup smokes run the same checks on the installed app. They then launch the installed app with a throwaway profile: it exits 1 on `--host-rules`, ignores `ELECTRON_RUN_AS_NODE`, and keeps running after a plain launch. Only then do they turn the inspector fuse back on in a copy of the app, which they re-sign ad hoc on macOS, and drive that copy with Playwright. The nightly pack smoke checks the fuses of an unsigned `--dir` build.

Known limits:

- The Windows installer installs per user by default, so a program running as the user can rewrite the installed `.exe`, fuses included. On macOS, the `.pkg` postinstall hands the whole app bundle to the console user when that user is an admin (`chown -R "$user:staff"` in `build/pkg-scripts/postinstall`), so the app can update without a password prompt. For an admin, the app, its `Info.plist` and `app.asar.unpacked` are then user-owned, and macOS App Management is the only barrier to a program that changes them. A standard user's install stays root-owned.
- `app.asar.unpacked` falls outside asar integrity. It holds only native files: the `.node` modules, node-pty's `spawn-helper` and the other files the app runs by path. The modules' JavaScript sits inside `app.asar`. On macOS, library validation checks only the Mach-O files the app loads, so it covers the `.node` modules and nothing else in that folder.
- An older bundle MindsDB signed can be put back in the UI cache, as long as it is newer than the bundled renderer.

#### Driving a packaged build with Playwright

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

---

## CI/CD

> Relevant for maintainers shipping desktop releases.

### Installer build flow

Installers are built on GitHub-hosted runners (required for Apple notarization and SSL.com signing) and uploaded to S3 from a GitHub-hosted runner too.

| Flavor | Trigger | S3 destination |
| --- | --- | --- |
| **preview** | PR with `signed-macos-pkg`, or a fresh `signed-windows-ev` label applied by a maintainer with write access to the current revision | `s3://anton-installer/mindshub-cowork/{mac,windows}/previews/` |
| **stable** | Push to `staging` | `s3://anton-installer/mindshub-cowork/{mac,windows}/snapshots/` + `mindshub-cowork-staging.{pkg,exe}` + `staging.json` |
| **prod** | Push to `main` (via the CalVer release) | `s3://anton-installer/mindshub-cowork/{mac,windows}/mindshub-cowork-{version}.{pkg,exe}` + `mindshub-cowork-latest.{pkg,exe}` + `latest.json` |

### S3 layout

The bucket is **`anton-installer`** in `us-east-1`. It is **private** — no public reads, no public ACLs. Everything is served through CloudFront. AWS credentials come from the `github-cowork-installer` IAM role, which the upload job assumes over GitHub OIDC (not GitHub secrets). The role has `s3:ListBucket` and `s3:GetBucketLocation` on `arn:aws:s3:::anton-installer`, and `s3:GetObject` and `s3:PutObject` on `arn:aws:s3:::anton-installer/*`, from `templates/eks-oidc-roles/github-cowork-installer.tf` in the `mindsdb/terraform` repo. Only pull request jobs and jobs on `staging` or `main` of this repository may assume it.

```
s3://anton-installer/
  mindshub-cowork/
    mac/
      latest.json                                  # prod — manifest: version, url, size, sha256
      staging.json                                 # stable — the same, for the staging ring
      mindshub-cowork-{version}.pkg                # prod — versioned, written once
      mindshub-cowork-latest.pkg                   # prod — alias, rewritten every release
      mindshub-cowork-staging.pkg                  # stable — alias, rewritten every staging push
      previews/mindshub-cowork-{version}-preview-{sha}.pkg
      snapshots/mindshub-cowork-{version}-stable-{sha}.pkg
    windows/
      latest.json
      staging.json
      mindshub-cowork-{version}.exe
      mindshub-cowork-latest.exe
      mindshub-cowork-staging.exe
      previews/mindshub-cowork-{version}-preview-{sha}.exe
      snapshots/mindshub-cowork-{version}-stable-{sha}.exe
```

Each manifest is named after the alias it supersedes, so a consumer already reading `-latest` or `-staging` knows which one is its own. Preview builds get no manifest: they are per-pull-request, and nothing should be advertising one.

**A prod version's bytes are published once.** If a versioned key already exists with different bytes (rebuilding a version re-signs it, and signing stamps a timestamp), the release fails rather than replacing them. Cut a new version instead of republishing one. The `-latest` and `-staging` aliases are then written as server-side copies of that key, so the alias always serves the exact build the manifest names.

That rule is prod's, because prod is where a version is cut once and its URL is advertised to users. **Previews and stable snapshots overwrite.** Both are named after a commit rather than a release and get rebuilt whenever anyone re-runs the job, so create-only would answer an ordinary re-run with "cut a new version" for a key that has no version to cut. They carry the 60-second alias TTL instead of `immutable`, since advertising a key as immutable while overwriting it is what strands a stale copy at the edge.

Wherever create-only does apply, only a genuine `404` from S3 counts as "not published yet"; a `403`, a throttle or an expired token stops the release rather than being read as absence. The same rule governs the updater payloads under `updates/`, which are immutable in both channels.

**Builds without the launch guard are removed once a guarded build reaches prod.** "Published once" means a version's bytes never change, not that they stay forever. After the first prod release whose build carries the launch guard and the release fuses, the builds made before it are deleted under `mindshub-cowork/` and `anton/`: the versioned prod installers, the stable snapshots, the PR previews and the payloads under `updates/{prod,stable}/{mac,windows}/`. The manifests, the `-latest` and `-staging` aliases, every blockmap, `redirect.html` and `assets/` stay. The deletes are plain deletes, which the bucket's versioning keeps restorable for 30 days. A CloudFront invalidation follows them, so a removed key answers `403` or `404` at both download hostnames. Recovery means a newer release rather than restoring an old build, because the shell updater refuses a downgrade.

**Object headers** are set at publish time, because CloudFront otherwise applies its own one-hour default to everything:

| Object | `Cache-Control` | Why |
| --- | --- | --- |
| Prod versioned installers | `public, max-age=31536000, immutable` | The bytes never change, so a resume can trust a validator that never moves |
| `-latest` / `-staging` aliases | `public, max-age=60` | Rewritten every release; a minute bounds how long a stale edge copy outlives one |
| `previews/` and `snapshots/` builds | `public, max-age=60` | Overwritten on a re-run, so `immutable` would strand the previous bytes at the edge |
| `updates/` payloads and blockmaps | `public,max-age=31536000,immutable` | Named in a channel manifest by hash; the bytes behind that hash never change |
| `latest.json` / `staging.json` | `no-cache, no-store, must-revalidate` | A cached manifest would hide a release entirely |

Installers also carry `Content-Type: application/octet-stream` and `Content-Disposition: attachment; filename="mindshub-cowork-{version}.{pkg,exe}"`, so a file saved from the alias URL is still named after the version it actually is.

No sidecar `.sha256` files are published. The checksum lives in `latest.json`, and OS-level signature verification (Apple notarization, SSL.com EV) remains the tamper guarantee.

> **Lifecycle**: the bucket's one lifecycle rule expires noncurrent versions after 30 days, removes expired delete markers, and aborts incomplete multipart uploads after 7 days. Nothing expires a current object, so `previews/` and `snapshots/` builds stay until someone deletes them.

### Public downloads at `downloads.mindshub.ai`

End users never hit S3 directly. The `anton-installer` bucket is fronted by a CloudFront distribution aliased to **`https://downloads.mindshub.ai`** (the legacy domain `downloads.mindsdb.com` also continues to work during the transition).

**Start from the manifest, not the alias.** `latest.json` names the immutable URL for the current release and the checksum to verify it against, which is the only combination that survives an interrupted download:

```console
$ curl -sS https://downloads.mindshub.ai/mindshub-cowork/mac/latest.json
{
  "version": "2.26.8.10.1",
  "key": "mindshub-cowork/mac/mindshub-cowork-2.26.8.10.1.pkg",
  "url": "https://downloads.mindshub.ai/mindshub-cowork/mac/mindshub-cowork-2.26.8.10.1.pkg",
  "size_bytes": 220393119,
  "sha256": "…",
  "published_at": "2026-08-12T00:22:46.681Z"
}
```

The `-latest` aliases stay for the consumers that hardcode them, and still work:

- macOS: https://downloads.mindshub.ai/mindshub-cowork/mac/mindshub-cowork-latest.pkg
- Windows: https://downloads.mindshub.ai/mindshub-cowork/windows/mindshub-cowork-latest.exe

The difference matters mid-download. An alias is rewritten on every release, so a transfer interrupted across one resumes with a validator that no longer matches and gets the whole body again instead of the tail. A versioned URL is written once, so the resume succeeds, and the manifest's `sha256` is how a truncated file gets told apart from a good one.

Infrastructure:

- **CloudFront + ACM + S3 OAC** live in [`terraform/newprod/us-east-1/anton/cloudfront.tf`](../terraform/newprod/us-east-1/anton/cloudfront.tf), which also defines the bucket policy / public-access-block that keep the bucket private and reachable only via CloudFront's Origin Access Control.
- The bucket resource is in [`terraform/newprod/us-east-1/anton/s3.tf`](../terraform/newprod/us-east-1/anton/s3.tf).
- The CloudFront domain name is published via [`terraform/newprod/us-east-1/anton/outputs.tf`](../terraform/newprod/us-east-1/anton/outputs.tf) (`cloudfront_downloads_domain_name`) and consumed by the Cloudflare stack.
- DNS (`downloads.mindshub.ai` CNAME + ACM validation records) is managed in [`terraform/newprod/global/cloudflare/downloads.mindshub.ai-domain.tf`](../terraform/newprod/global/cloudflare/downloads.mindshub.ai-domain.tf). Legacy DNS (`downloads.mindsdb.com`) is in [`downloads.mindsdb.com-domain.tf`](../terraform/newprod/global/cloudflare/downloads.mindsdb.com-domain.tf).

CloudFront behavior:

- Path mapping is **1:1** — the S3 key `mindshub-cowork/mac/mindshub-cowork-latest.pkg` is reachable at `https://downloads.mindshub.ai/mindshub-cowork/mac/mindshub-cowork-latest.pkg`.
- Viewer-protocol policy is `redirect-to-https`.
- `GET /` → 302 redirect to `https://mindshub.ai` via the `downloads-root-redirect` CloudFront Function (viewer-request).
- `GET /<missing key>` (S3 403/404) → `/redirect.html`, 665 bytes of meta-refresh HTML pointing at `https://mindshub.ai`, served under a `404`. It answered `200` until ENG-1432 corrected the two `custom_error_response` blocks, which is how a missing manifest could pass a status check.
- Cache TTL: min 0, default 1 hour, max 24 hours. The default applies only to objects whose origin sends no `Cache-Control`, and min 0 is what lets `no-store` on `latest.json` be honoured. The 24-hour max caps edge retention, so `max-age=31536000` on a versioned key is a year to the browser and a day at the edge.
- Compression is enabled, but no installer content type is on CloudFront's compressible list. No query strings or cookies are forwarded, so a `?cachebust=` suffix does nothing here.

> **Check these URLs by their bytes, not their status.** A correct status still cannot tell a current object from a stale one, which is the failure an immutable key is most exposed to. And `curl --retry` fires only on a timeout or a 408/429/5xx, so it does not cover the case that actually needs waiting: a key created moments ago, shadowed by an edge that cached the `404` for it. Both checks in the release parse the body and compare a checksum, and wait in an explicit loop.

> **Cache invalidations**: the aliases carry `max-age=60`, so a stale edge copy expires in a minute and a release needs no invalidation to become visible. Versioned URLs are immutable and never need one. Nothing in the release calls for an invalidation, and the upload role holds no CloudFront permission.

The upload, download, and setup checks watch different parts of this path. [`upload-installer-to-s3.yml`](.github/workflows/upload-installer-to-s3.yml) verifies its own work before the release goes green: it re-reads every uploaded object from S3 and compares checksums, then fetches the manifest over the CDN, checks its `sha256` against the installer the run built, and asserts the versioned URL answers a `Range` request with a `206` and a stable ETag. [`release-smoke.yml`](.github/workflows/release-smoke.yml) then downloads the result in a real Chromium, the way a user does, and runs nightly to catch a key that was correct at publish time and has since drifted. The release runs it against the **prod channel only**, passing the version it just tagged: `staging.json` is written by a push to `staging`, so asserting it from the prod pipeline would fail a release that worked, and without the version the suite would pass just as happily against the manifest the previous release left behind. The nightly run takes both channels and pins neither.

[`macos-setup-smoke.yml`](.github/workflows/macos-setup-smoke.yml) installs the published macOS `.pkg` and runs its own setup through Start server. It runs after each successful Stable or prod macOS upload, independently of the other platforms, and nightly at 07:30 UTC on both channels. The nightly Stable run checks out `staging`, so its harness matches the Stable package. Post-publish runs require the manifest to name that upload's URL; prod also requires the tagged release version. This detects a broken published installer but does not prevent someone downloading it before the check finishes.

Stable and prod pipelines finish their running release before starting a newer one, so a new push cannot cancel a published package's setup check. A setup failure fails `build-installers`; prod's dependent OTA UI publish and download smoke wait on that result and will skip on failure.

The check verifies the package checksum, signature, and notarization assessment, then installs it on a disposable GitHub-hosted macOS runner. It checks the installed app's fuses and entitlements, the same checks the build runs before upload. `scripts/installed-app-checks.mjs` then launches the installed app itself three times, each with a throwaway home and Chromium profile, and kills each launch and its child processes before the next. The app must exit with status 1 and the launch guard's stderr line on `--host-rules`, must never print the `-e` marker under `ELECTRON_RUN_AS_NODE=1`, and must still be running about 20 seconds after a plain launch.

The installed app keeps Node's inspector off, so Playwright can't drive it. The check copies the app with `ditto`, turns the inspector fuse back on in the copy, and re-signs the copy ad hoc without the hardened runtime. It then confirms that the copy's fuses differ from the release's in that one fuse only. Playwright opens the copy with a fresh home and browser profile. The app must report that all its data paths stay in that profile and that it cannot find an existing `uv`, including in system package-manager directories. A runner that already has `uv` fails at "Launch and isolate app"; the check does not remove shared tools or silently skip bootstrap.

The harness invokes the app's existing setup IPC without signing in or providing model credentials. It captures the real progress events and requires Install uv, Install cowork-server, Verify installation, and Start server to finish `done`, followed by a healthy server. A startup `warning`, error, cancellation, missing step, app exit, or 15-minute setup timeout fails. The installed renderer must remain bundled. Stable's filename version includes the channel and commit; the app's display version uses `git describe`, so the check correlates those forms instead of comparing them literally.

Every run retains named setup logs, step statuses, package identity, diagnostics, screenshots, and a trace in `macos-setup-<channel>` artifacts for 14 days. It does not upload the profile or credential files. A separate job sends failures to the engineering channel with the failing step and a run link, including outside a release freeze. The installed app receives no CI tokens. The notification reuses existing organization secrets; callers grant `actions: read` for the existing notifier.

Run the workflow from Actions, or after it reaches the default branch:

```bash
gh workflow run macos-setup-smoke.yml --ref staging -f channels=stable
gh workflow run macos-setup-smoke.yml --ref main -f channels=prod
```

For a historical check, select `stable` and provide `snapshot-url` plus its independently recorded `snapshot-sha256`. The URL must name a public macOS Stable snapshot. A failure keeps the failing setup step and sends the same notification. `uv-tool-list.log` also records the resolver's underlying error when an older app's Verify message omits it; `uv-version.log` records the installed uv version. Pinning the app does not pin the uv bootstrap or server packages it downloads today, so an old app may no longer reproduce an older failure. A dependency replay must be recorded separately from the ordinary user path.

This workflow does not cover authentication, chat, Windows, Linux, or every PR. Its fast failure/provenance tests run on PRs with `npm run test:macos-setup-contract`; `npm run test:macos-setup` itself refuses local execution because installing a package changes `/Applications`.

[`windows-setup-smoke.yml`](.github/workflows/windows-setup-smoke.yml) does the same for the published Windows `.exe`. It runs after each successful Stable or prod Windows upload and nightly at 07:45 UTC on both channels, with the same manifest pinning, nightly `staging` checkout, setup verdict, artifacts (`windows-setup-<channel>`) and failure notice. It verifies the installer's timestamped MindsDB Authenticode signature before silently installing it (`/S`). It locates the app through its uninstall registration and verifies the app, its uninstaller, and every other installed `.exe` against the same publisher. It checks the release fuses, exercises the launch guard and run-as-Node fuse, and opens the signed app to confirm it shows a window. It then makes the inspectable copy for Playwright. The setup run uses a fresh profile and an allowlisted environment: the home, app-data and temp variables point into the profile, and `PATH` holds only Windows' own folders, so the runner's uv, Python and git stay invisible. Electron's `home` path follows Windows' known folder and stays the runner's; every other path the app reports must be inside the profile.

The Windows harness attaches an observer before entering the bundled setup screen, which starts installation exactly once. It supplies the renderer's onboarding consent and configured signal without saving credentials; the real installation checks, installer call and return value stay unchanged. Screenshots and traces show the actual setup UI, and `after.png` captures its success or failure before the screen advances.

After the launch checks and the copy, and before Playwright opens the copy, the check trims the runner's root store to what a fresh Windows trusts. Windows ships part of its root list and downloads the rest the first time a program verifies a chain through Windows, but Python's own TLS never asks it to. The hosted image instead holds over 500 roots, including GlobalSign Root CA - R3 (pypi.org) and ISRG Root X1 (raw.githubusercontent.com) among the 14 in `LocalMachine\AuthRoot`, and turns those downloads off with the `DisableRootAutoUpdate` policy. So the check empties `LocalMachine\AuthRoot`, removes both named roots wherever they remain, and confirms `LocalMachine\AuthRoot` is empty while the downloads are still off. It then turns the downloads back on, lists each root it removed, and fails at "Trim root store" if Python's view still holds either. From then on, any program on the runner can download the roots it needs, as on a fresh machine, setup's own Windows downloads such as the uv installer included; `roots-trimmed.json` and `roots-after-setup.json` record which. The other preinstalled roots stay, so a new dependency on one of them would still pass here.

The harness backs up each removed root to `RUNNER_TEMP`, and an `if: always()` step restores the roots and the policy before the job ends. The runner reports the job's end over Windows TLS, so without that step the job stalls until GitHub cancels it.

Hosted runners run Windows Server, not Windows 11, and x64 only; a person's check on Windows 11 stays in the release checklist. Run it the same way as the macOS check (`gh workflow run windows-setup-smoke.yml --ref staging -f channels=stable`); a historical check takes a public Windows Stable snapshot URL and its SHA-256. Its contract tests run on PRs with `npm run test:windows-setup-contract`; `npm run test:windows-setup` refuses local execution because it installs an app and edits the machine's root stores.

### Workflow files

| Workflow | Trigger | Purpose |
| --- | --- | --- |
| [`dev-build-deploy.yml`](.github/workflows/dev-build-deploy.yml) | Pull request | Tests, PR env, and label-gated preview installers |
| [`staging-build-deploy.yml`](.github/workflows/staging-build-deploy.yml) | Push to `staging` | Tests, staging image + rollout, stable installers |
| [`prod-build-deploy.yml`](.github/workflows/prod-build-deploy.yml) | Push to `main` | Tests, prod image, CalVer tag + release, prod installers, OTA UI bundle |
| [`build-deploy.yml`](.github/workflows/build-deploy.yml) | Called | Build + push the web SPA image, then roll it out |
| [`build-installers.yml`](.github/workflows/build-installers.yml) | Called | Both platforms' installers: build, sign, upload |
| [`pipeline-watchdog.yml`](.github/workflows/pipeline-watchdog.yml) | Scheduled | Alerts on runs that never started (`startup_failure`) |
| [`build-macos-pkg.yml`](.github/workflows/build-macos-pkg.yml) | Called | Build + sign + notarize `.pkg` |
| [`build-windows-installer.yml`](.github/workflows/build-windows-installer.yml) | Called | Build + sign `.exe` |
| [`upload-installer-to-s3.yml`](.github/workflows/upload-installer-to-s3.yml) | Called | Publish to S3, write the updater feed and `latest.json`, verify both over the CDN |
| [`release-smoke.yml`](.github/workflows/release-smoke.yml) | Called after a prod release / nightly | Download the published installers in a real Chromium and check them |
| [`macos-setup-smoke.yml`](.github/workflows/macos-setup-smoke.yml) | After Stable/prod macOS upload / nightly / manual | Install the published `.pkg` on a fresh profile and require every setup step through Start server to succeed |
| [`windows-setup-smoke.yml`](.github/workflows/windows-setup-smoke.yml) | After Stable/prod Windows upload / nightly / manual | Install the published `.exe` on a fresh profile and a fresh machine's root store, and require every setup step through Start server to succeed |
| [`publish-ui.yml`](.github/workflows/publish-ui.yml) | Push to `main` / manual | OTA UI bundle: build, sign in the `ui-signing` environment, publish |

### Required GitHub Secrets

Apple signing: `APPLE_DEV_ID_APP_CERT_B64`, `APPLE_DEV_ID_APP_CERT_PASSWORD`, `APPLE_DEV_ID_INSTALLER_CERT_B64`, `APPLE_DEV_ID_INSTALLER_CERT_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`, `APPLE_INSTALLER_IDENTITY`

Windows CI prepares the unpacked app and verifies its release fuses before handing it to the signer. A signing environment then uses a fresh runner and a reviewed tooling commit pinned by `WINDOWS_SIGNER_REVISION`. It signs the app after electron-builder writes the release fuses and asar integrity resource. NSIS embeds the signed app and uninstaller, then signs the finished installer. A separate Windows runner verifies the installed files and opens the original app before publication on every channel.

Two environments run the signing job. Each holds `WINDOWS_SIGNER_REVISION` and needs the four secrets `WINDOWS_EV_USERNAME`, `WINDOWS_EV_PASSWORD`, `WINDOWS_EV_CREDENTIAL_ID`, and `WINDOWS_EV_TOTP_SECRET`. Neither holds them yet, so the signing step reads the repository secrets `SSL_USERNAME`, `SSL_PASSWORD`, `SSL_CREDENTIAL_ID`, and `SSL_TOTP_SECRET` instead, and every workflow in the repository can read those. The step falls back one value at a time, so set all four in an environment before its next run. Once both environments hold them, remove the fallback and delete the six repository secrets: those four, `SSL_ORDER_REF`, and `WIN_CERT_SHA1`.

- `windows-signing` signs Stable and prod builds without waiting. Its deployment branch rule admits only `staging` and `main`. `main` takes changes through a pull request with one approval. `staging` takes pull requests without a required approval outside `.github/` and the other infrastructure paths, so a Stable build signs whatever merges to `staging`.
- `windows-signing-preview` signs PR previews after its required reviewer approves the run. The job signs the pull request merged into its base branch. Approve only when the run's commit is the pull request's current head and its base is `staging`. A push or a label change while the run waits cancels it. To sign a later push, remove `signed-windows-ev` from the pull request and apply it again.

Move `WINDOWS_SIGNER_REVISION` in both environments to a reviewed commit when a change alters what the signer runs or enforces. That covers the signing and naming scripts and what they import, and the update feed and publisher policy in `src/shared/shell-update-feed.ts` and `src/shared/windows-publisher.json`. It also covers the channel identities and Windows icons, the installer settings in `electron-builder.yml`, and the package name and the Electron and electron-builder versions in `package.json` and `package-lock.json`. Until the pin moves, the signer keeps using the tools and settings at the pinned commit.

To replay the unsigned-app regression, run the Windows setup smoke manually with the Stable channel, the historical installer URL, its recorded SHA-256, and `expect-unsigned-app` selected. The run requires the smoke to accept the installer and reject the registered app with `NotSigned`.

OTA UI publishing: `RELEASES_TOKEN` (fine-grained PAT scoped to `mindsdb/antontron-releases`), and `UI_SIGNING_KEY`, an environment secret of `ui-signing` only (the PKCS#8 PEM of the Ed25519 key whose public half is in `src/main/ui-release-public-key.ts`)

> **No AWS secrets.** The upload job assumes the `github-cowork-installer` role over GitHub OIDC. The role needs `s3:GetObject` and `s3:PutObject` on `arn:aws:s3:::anton-installer/*` — `GetObject` as well as `PutObject`, because the publish path reads a key back to check whether it already holds these bytes, and copies the versioned key onto the alias server-side.

### OTA UI publishing setup

This section covers the one-time setup for [`publish-ui.yml`](.github/workflows/publish-ui.yml) only — it's independent of the installer flow above.

1. Create [`mindsdb/antontron-releases`](https://github.com/mindsdb/antontron-releases) as a **public** repo. It only holds release assets and `latest.json` — no source code.
2. Create the `RELEASES_TOKEN`:
   - [**GitHub → Settings → Developer settings → Fine-grained tokens**](https://github.com/settings/tokens?type=beta)
   - Name: `antontron-releases-deploy`
   - Repository access: only `mindsdb/antontron-releases`
   - Permissions: Contents (read/write), Metadata (read)
   - Save the token as `RELEASES_TOKEN` in the source repo's Settings → Secrets → Actions.
3. Enable GitHub Pages on `antontron-releases`: Settings → Pages → Source "Deploy from a branch" → Branch `gh-pages` / `/ (root)`. The `gh-pages` branch is created automatically by the first workflow run.
4. Make the Ed25519 signing key pair on a trusted machine, in a folder only you can read. This writes the private key to `ui-signing.pem` as a PKCS#8 PEM that only your account can read, refuses to overwrite an existing file, and prints the public key as base64 SPKI DER:

   ```bash
   node -e "
   const { generateKeyPairSync } = require('node:crypto');
   const fs = require('node:fs');
   const key = generateKeyPairSync('ed25519');
   fs.writeFileSync('ui-signing.pem', key.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
   console.log(key.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'));
   "
   ```

   The printed public key is one line of 60 characters that starts with `MCowBQYDK2VwAyEA`. It is not a secret: put it in `src/main/ui-release-public-key.ts` as the file's one `export const RELEASE_UI_PUBLIC_KEY = '<public key>';` line. The private key goes only into the `ui-signing` environment's `UI_SIGNING_KEY` secret.

   Create the `ui-signing` environment before the first run, limited to `main`. GitHub would otherwise create it on first use with no rules. Then store the private key in it, and only there:

   ```bash
   gh api --method PUT repos/mindsdb/cowork/environments/ui-signing \
     -F 'deployment_branch_policy[protected_branches]=false' \
     -F 'deployment_branch_policy[custom_branch_policies]=true'
   gh api --method POST repos/mindsdb/cowork/environments/ui-signing/deployment-branch-policies \
     -f name=main -f type=branch
   gh secret set UI_SIGNING_KEY --env ui-signing --repo mindsdb/cowork < ui-signing.pem
   ```

   GitHub can't give the secret back, so keep `ui-signing.pem` wherever you keep release keys.

   To rotate the key, make a new pair the same way and replace the line in `src/main/ui-release-public-key.ts` with the new public key. The signing job checks `UI_SIGNING_KEY` against the public key in the commit it signs, and it refuses to sign while the two disagree. So swap the secret for the new private key once the change reaches `main`, before the sign job of the run that push starts; the sign job waits for the installers to build. A sign job that ran while the two disagreed published nothing, so re-run it once they agree. That run ships the desktop release that trusts the new key, and then the first bundle signed with it. A shell trusts only the key it was built with. A shell that trusts only the old key therefore refuses every update signed with the new one, and keeps the UI it has, until it installs a shell that carries the new key.
5. Verify with:

```bash
curl https://mindsdb.github.io/antontron-releases/latest.json
```

---

## Updating the Icon

```bash
node scripts/generate-icon.js
```

Source SVG is in `assets/icon.svg`. The script renders to PNG then creates `.icns` (macOS) via `sips` + `iconutil`. Windows `.ico` is auto-generated by electron-builder.

---

## Server release dependencies

Fresh installs, updates, repairs and rollback use `scripts/install_release_server.py`. It reads the exact dependency contract embedded in the selected server wheel, or from the same resolved Git commit. It verifies the server wheel against PyPI's SHA-256, checks that the complete dependency set resolves without additions, then verifies the installed versions and source identity. An unavailable pin or missing contract fails the operation.

On Windows the app also hands the consumer the public root certificates bundled with Electron's Node (`tls.rootCertificates`), and the consumer trusts them beside the Windows certificate stores. Python on Windows sees only the roots Windows has already downloaded, and Windows downloads a missing root only when a program verifies through Windows, so a fresh machine couldn't verify PyPI or GitHub. Certificate checks stay on, and roots an organization installs in the Windows store keep working. macOS and Linux keep their platform roots alone. The `release-server-install` Windows jobs remove PyPI's and GitHub's roots from the runner and make real downloads with and without the bundle.

Anton and registry dependencies move through a reviewed server release. A standalone Anton PyPI upload no longer changes an installed server. Normal application updates still select the build's stable or prerelease stream; selecting a release also selects its reviewed dependency set.

Before replacing a healthy older installation that has no contract, the consumer retains its actual versions, official Git identities and server wheel for repair or rollback. This local snapshot is never used to invent a fresh installation. A healthy custom source that cannot be preserved stops migration before replacement. A broken installation keeps its last saved snapshot. Registry wheels and Git source still depend on uv's local cache for fully offline restoration.

Desktop `uv tool install` enforces exact versions and checks the resulting inventory; it does not provide dependency-hash enforcement. Docker's native installer additionally uses `--require-hashes --no-deps --only-binary :all:` for registry packages. An explicit `ANTON_REF` selects code at one Git commit while retaining the server's registry versions. Preflight checks that source against the server's original Anton version requirement and the reviewed registry dependencies before replacing the environment. The supplied `server-lock/` Docker option continues to enforce its complete independent requirements and source contract.

For a dependency update, review and publish the upstream server lock and its generated export, then select that server release. For a complete supplied Docker lock, regenerate and review it before rebuilding. Source-only releases never refresh either selection. Python, build backends, npm's existing lockfile and operating-system packages have their own update policies.

`COWORK_SERVER_PACKAGE` and its optional `ANTON_PACKAGE` remain explicit development overrides. They bypass the release consumer and resolve the developer's custom source. A packaged build deletes both from its environment at start, so they work only in an unpackaged run. The deprecated `scripts/install-anton.sh` refuses installation; use Anton's release installer or this application's server installer.

## Environment Variables

| Variable | Source | Purpose |
| --- | --- | --- |
| `ANTON_ANTHROPIC_API_KEY` | Onboarding | Anthropic API key |
| `ANTON_OPENAI_API_KEY` | Onboarding | Minds/OpenAI-compatible API key |
| `ANTON_OPENAI_BASE_URL` | Onboarding | Minds server URL (as OpenAI base) |
| `ANTON_MINDS_API_KEY` | Minds panel | Minds API key for datasources |
| `ANTON_MINDS_URL` | Minds panel | Minds server URL |
| `ANTON_MINDS_MIND_NAME` | Minds panel | Selected mind name |
| `ANTON_MINDS_DATASOURCE` | Minds panel | Selected datasource |
| `ANTON_MINDS_DATASOURCE_ENGINE` | Minds panel | Datasource engine type |
| `ANTON_MINDS_SSL_VERIFY` | Minds panel | SSL cert verification (true/false) |
| `ANTON_PLANNING_MODEL` | Settings | Model for planning tasks |
| `ANTON_CODING_MODEL` | Settings | Model for coding tasks |
| `ANTON_MEMORY_MODE` | Settings | Memory mode (autopilot/copilot/off) |
| `ANTON_LANGFUSE_HEADERS` | Manual | Set to `1` to emit Langfuse-* headers on LLM calls |
| `DEV_MODE` | Manual | Renderer source override (`full` = bundled only, `live` = Vite dev server in an unpackaged run only, since a packaged build ignores it, unset = production with OTA) |
| `UI_UPDATE_MODE` | Manual | OTA UI update behavior (`auto` / `manual`; default `auto`). Env-only support/QA escape hatch — no Settings UI control (ENG-858) |
| `COWORK_SERVER_DISABLE_AUTOUPDATE` | Manual | Set to `1` to skip automatic server updates on launch |
| `COWORK_SERVER_PACKAGE` | Manual | Development override with a literal `uv` spec; bypasses the release contract and channel/ref selection. Unpackaged runs only: a packaged build deletes it at start |
| `ANTON_PACKAGE` | Manual | Override anton install source (local path / uv spec); only honoured when `COWORK_SERVER_PACKAGE` is also set. Unpackaged runs only |

---

## Troubleshooting

### App shows blank white screen

```bash
npm run build
ls dist/renderer/index.html
```

### Server shows "Disconnected" immediately after launch

The packaged `.app` doesn't inherit shell PATH. Ensure cowork-server is installed: `uv tool install cowork-server`. Check that `~/.local/bin/cowork-server` exists.

### Backend takes a long time to come up on a first launch (Windows)

Expected, and it is waited out rather than killed. The first execution of a
freshly installed uv venv makes Windows Defender scan hundreds of MB of DLLs
and `.pyd` files, which can push the pre-uvicorn import phase past half a
minute; every launch after that is warm and takes a couple of seconds.

The start wait is progress-aware: `/health` is polled for as long as the child
process is alive, up to a hard cap (`SERVER_START_CAP_MS`, 180s, in
[src/shared/server-status.ts](src/shared/server-status.ts)). A sidecar that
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

After a failed start the whole process tree is killed (`taskkill /F /T` on
Windows; elsewhere the server first, then its process group), so a retry never collides with a
leftover `python.exe` holding the port. If something else still holds it, the
diagnostics name the PID.

Finding that PID on Windows means parsing `netstat -ano`, where the state
column is both translated and variable in length (`ABHÖREN` on German,
`IN ASCOLTO` on Italian, and a two-word state shifts every column after it).
The lookup reads none of it: a listening socket is the only TCP row with an
all-zero foreign address, and the PID is always the last column.

### macOS Gatekeeper blocks unsigned app

```bash
# Dev only
xattr -cr "/Applications/MindsHub Cowork.app"
```

---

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

## Diagnostics

See [structured logging](docs/structured-logging.md) for defaults, troubleshooting
overrides, retained evidence streams and rollout requirements.
