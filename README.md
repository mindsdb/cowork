# MindsHub Cowork - Frontend

New to the Engineering Factory on this branch? To use it, install the Preview build and follow the [getting-started guide](docs/factory/getting-started.md). To build it from source, start at [FACTORY-START.md](FACTORY-START.md), and see [Work on Factory](docs/factory/contributing.md) before you open a pull request.

In Factory, an idle Claude Code agent can wake when another agent sends it mail. Open **Messages** on the agent to read the exchange. When a permission rule or a message loop holds a wake, **Deliver now** sends the displayed instruction through the agent's normal input queue. A stopped agent holds its messages until it resumes.

[![Ask DeepWiki](https://deepwiki.com/badge.svg)](https://deepwiki.com/mindsdb/cowork)

The Electron desktop app and web SPA for **MindsHub Cowork** — MindsDB's AI coworker platform. Cross-platform: macOS and Windows installers, and an unsigned Linux `.deb` (amd64 and arm64) built on every staging and prod run and on a PR with the `build-linux-deb` label, with no apt repository or update feed. It auto-installs the backend on first run, and provides a chat-based UI backed by a FastAPI server, with Minds integration.

The project is split across two repos:

| Repo | Purpose | Language |
|------|---------|----------|
| [`mindsdb/cowork`](https://github.com/mindsdb/cowork) (this repo) | Electron shell + React SPA | TypeScript / React |
| [`mindsdb/cowork-server`](https://github.com/mindsdb/cowork-server) | FastAPI backend — projects, conversations, agent orchestration | Python |

The frontend and backend are developed and released independently. At runtime, the Electron main process spawns `cowork-server` as a local sidecar and communicates with it over HTTP (`127.0.0.1:26866`). Both the UI and server support over-the-air updates — see [Over-the-Air Updates](#over-the-air-updates).

---

In Agents, choose **Resume** on a stopped agent to review its latest note, its writer and changes since the stop. If its project coordinator also stopped, review both notes and choose **Resume with the coordinator**. Library Send uses the same order before delivering your notes. An agent's page, the coordinator page's title row and a queued message's "Waits until" line offer the same **Resume**, and each shows the note first. After Cowork closes mid-turn, the agent comes back Idle with "It was mid-turn. Continue?" and takes your messages; **Continue** resumes the interrupted step, and nothing starts it before you do.

On the Coordinator page, the Restart or Replace card is the last thing in the chat. A stopped coordinator's card says when it stopped and who last wrote its note and when, with "Changed since then" after an edit. **Restart** resumes the same stopped coordinator, and **Leave it stopped**, or **Leave it paused** for a paused one, closes the offer. **Open its note** opens the note in the Library. The Replace card says whether the coordinator compacted its context, a second start found it running, or the coordinator requested a replacement. Choose **Keep this one** to keep the running coordinator, or **Replace** to ask the coordinator to write a handoff. While it writes, the page reads "Pausing" with **Stop** beside it, and a line under the title says where the stop stands. When Cowork can't ask for the note for 45 seconds, that line says what keeps it, such as a dialog open in the coordinator's terminal. **Stop** ends the replacement and stops the coordinator with its last note. Review the note and the start line, then choose **Start**. The new coordinator takes the project name and receives messages addressed to the old one. When a coordinator asks to remember a rule, its chat shows the rule with **Save** and **Drop**, and **Undo** for a short time after a save. The Inbox lists each coordinator's request, such as a permission or a Replace, as a row of its Needs you group, named "Coordinator · project", with the request's buttons.

The Coordinator page opens on the project of the work item or agent you have open. Otherwise it opens on the project you last picked in Factory, in New work item, on the Projects page or in the side bar's project switcher. The project you last opened in Cowork mode comes last. New work item opens on that pick too, until you write in it (`src/renderer/cowork/factory/factoryProject.ts`). Use the project menu at the top of the Coordinator page to switch projects. A project with no coordinator says "No coordinator yet." and offers to start one.

Entering Factory, by its switch or by a launch straight into it, starts or resumes that project's coordinator with no click, and leaves the view on screen as it is. Picking a project in New work item, on the Projects page or in the project switcher does the same for the picked project. Opening another project's work item or agent, or a starter example, starts nothing. A new coordinator starts with no click only when the page's start card is on MindsHub; on your own sign-in, the page waits for your **Start the coordinator**. A stopped coordinator resumes on either. A coordinator you closed with **Leave it stopped** or **Leave it paused** stays that way, and a coordinator with an open Replace card waits for your answer there. A launch warning, such as an old `claude`, holds the start until you choose **Start anyway** on the Coordinator page.

## Factory Library

From **Page actions**, choose **Upload to Linear**, select a ticket or project, and review the page and its images before uploading. After that, edits sync both ways, including edits and images from agents. The line under the page’s title shows where the page is on Linear and one status: **Synced**, **Syncing**, **Outdated**, **Sync failed** or **Not synced**. Point at the status to see its time or its reason, and click **Sync failed** to try again. The **⋮** menu beside **Open in Linear** holds **Sync now** and **Stop syncing**, and **Turn sync on** once you have stopped it. The page’s row in the Library shows the same status. If both copies change between updates, compare them and choose whether to apply your local edit or keep the Linear version.

On a work item’s Findings card, open the shared page to review each stage’s findings, its decisions and the hand-offs. Wait for both versions to load before choosing which changes to keep. The choice covers all the differences shown. The card shows the same status as the page’s own line.

The Library tray can send selected notes to a page’s writer or the Project’s coordinator. Choose a recipient, add an optional summary, and choose **Discuss** or **New work item from these notes**. A coordinator discussion stays with that coordinator. **New work item** on an answered send opens New work item on a draft for you to review. The tray shows when the formatted notes exceed a Codex agent’s message limit. After you close a work item, you can still ask the writer about its finding. Send a note from the passage and choose **Reopen** in Sent. For Codex · MindsHub or Anton, click **Send** in the writer’s chat. For Claude Code, **Reopen** resumes the conversation with your note. The answer appears beside the passage, and the work item stays Done. When a writer cannot return, the tray explains why and offers **Send to the coordinator**.

Select a passage and choose **Comment** to save a private comment beside it. Choose **Reply** to send it to the agent shown in **To**. Later replies and answers stay in that thread. If the passage moves, the thread follows it. If its text changes, open the original version or choose **Select new text** to attach the thread to another passage. **Resolve** waits while any reply is queued or being typed. Once delivery finishes or you remove the queued reply, you can resolve the thread and reopen it later.

When you send notes to a page’s writer, the reader underlines the passages and opens a thread beside the first one. The writer’s reply appears there and in the tray’s Sent tab. Choose **Open the thread** to jump back to the passage. If the passage changes or disappears, look under **Text changed since** to open the version where you sent the notes. Resolving the thread also resolves the send in the tray.

The tray's Sent tab follows each send until it is answered. A send that stalls reads **Needs attention** with the reason, such as "typed, not sent" or "queued for 10 minutes", and offers **Retry**. A send whose writer ended its turn without an answer reads, for example, "Build finished without answering" and offers **Ask again**. Both keep their notes out of the tray, and the Sent tab and the tray button count them until you choose **Resolve** or **Back to tray**. While the writer works on your notes, its Agents row reads "Working on your notes, from the tray". The writer answers on its own findings page, under "Replies to your notes", and each passage keeps the number it had in the tray. When Cowork is in the background, an answer posts a notification such as "Build answered your notes", and clicking it opens the page at the send's thread. Messages you send from the coordinator's panel show the same states in the panel, with **Retry**, **Ask again** and **Resolve**.

In the Factory Library, choose **Remind me later** on a page or press **Z** on its row. The reminder filter shows its return time and offers **Remind now**. A due page returns unread, including after a restart. Select rows with their checkboxes, Cmd-click, or Shift-click to mark them read, remind later, or archive them together. One **Undo** reverses changes that still belong to that action. Pages keep any newer read marks, reminders, or archives.

Click text on a writable page or finding to edit it. Links still open with one click. Factory shortcuts work until you click into the text. Markdown marks such as a heading's `#` or the `**` around bold text appear at the caret. Diagrams, tables, images, **Needs your word** and front matter Properties draw as blocks, and a block opens as its Markdown source when the caret enters it. Type "/" on an empty line to pick a block, such as a table, a checklist or a diagram, from a menu that filters as you type. A caret that Cowork places, such as at the line you were reading or at a heading you pick in the outline, never opens a block. Front matter reads as Properties only when it closes and its lines read as YAML. Blocks inside a list or a quote, raw HTML, comments and math stay as source.

The page saves after a 1.5-second pause and when you leave. The title shows **Saving…** and then **Saved**. If a save fails, Cowork keeps the draft and shows why it couldn’t save. Choose **Retry** when it’s available. A newer version appears automatically while you read. If you have unsaved changes, choose **Show diff** or **Merge**. An explicit ⌘S (Ctrl+S elsewhere) makes your draft current even during a conflict. Both versions stay in history. **View Markdown** beside **Details** or in the **⋯** menu switches between the preview and source of the same draft, keeping your caret and undo history. Press ⌘⇧M on Mac or Ctrl+Shift+M elsewhere to switch. **Mark unread** is in the **⋯** menu. [The editor, its drafts and its saves](FACTORY-DEV.md#factory-library)

The Library list shows the Sources in a project's own Library folder as a group of their own, after the project's pages. The group's bar names the folder and counts the notes in it. Each subfolder shows as a folded row with its note count, and the folder's own files show under the bar. Click a subfolder to open it: the list loads its first 200 files, and loads more as you scroll to the end. Under **Show: unread only**, the group shows only the subfolders that hold an unread page, with their unread counts. A Source that belongs to a work item, waits for a reminder or sits in Archived shows with the other pages, not in the group.

Choose **Images** for PNG, JPEG, GIF, and WebP files. The list shows their names and dates without loading previews. Open one to zoom to actual size. Replacing the file refreshes the open picture even if its date stays the same. If watching stops, choose **Look for new files** to refresh dates. In search, matching notes come first, and the folder distinguishes images with the same name.

On a Factory work item, click the title or press F2 to rename it. Enter saves and Esc cancels. A rename always wins over a title that comes from a ticket, an issue or a pull request. Press P to change priority or D to change the due date. Click the text of the User story, on Overview or Details, to edit its Library page in place. It saves 1.5 seconds after you stop typing. Select text to format it or add a note, and type / on an empty line for a block. Notes, comments and sends show under the text while there are any. On Details, Versions opens its versions, including edits made outside Cowork.

To add a screenshot, paste it or drop it into New work item, a work item's User story, a Library page, an agent's **Terminal** or its **Chat**. Cowork saves it in the project's Library `images/` folder, which every agent of the project can read. New work item, the User story and a page get a Markdown link to the image, and the agent's start line names the image's path. On a Claude Code or Codex agent, **Terminal** and **Chat** put the image's path in the agent's input as a paste, and the agent attaches it as an image. Paste an image with ⌘V on macOS. On Windows and Linux, use Ctrl+V, or Ctrl+Shift+V or Shift+Insert in **Terminal**, where Ctrl+V goes to the agent. Images up to 10 MB, as PNG, JPEG, GIF or WebP, can be added. **Terminal** adds nothing while the agent isn't at its prompt, such as during a permission prompt, and says so.

A click on a link in a terminal opens it in your default browser. This works in an agent's **Terminal**, your own terminal, and a Code or Claude Code task's terminal. It covers a URL in the output and a link that a program prints as a terminal hyperlink (OSC 8), such as the links in Claude Code's answers. Only `http` and `https` links open, so a `file:` link or a link to another app opens nothing. The renderer checks the scheme, and desktop main checks it again before `shell.openExternal` (`src/renderer/cowork/terminal/terminalLinks.ts`).

Once you answer an ask, or it's withdrawn or expires, it leaves the work item page and the agent page. The agent's **History** tab lists each closed ask, newest first, with your answer and any note you sent back. **Details** opens the ask read-only.

## A project's working folder

In **New project**, **Use an existing folder** makes a folder you already have the project's **Working folder**, where its chats and agents work and edit files without asking. Factory's agents work in worktrees of the project's repositories, and in this folder only when the project has none. Cowork refuses a folder that is, holds or sits inside your agents' settings or keys (such as `~/.ssh`, `~/.claude` or `~/.config`, so your home folder too), Cowork's own data (such as `~/.anton`), or another project's folder or extra folder. This includes a settings folder that `CLAUDE_CONFIG_DIR` or `CODEX_HOME` moves in your login shell, which the desktop checks before it asks the sidecar. The message names the folder and says why. Pick another folder, such as a notes folder or a repository checkout.

## Shared projects

On deployments with selective project sharing, a recipient sees shared projects in Projects with a read-only file view. Files are addressed by project UUID, so an owned project with the same name stays separate. Received projects show the last eight characters of that UUID on their cards and file views, with the full project ID in a tooltip, to distinguish equal names without revealing owner identities. Shared projects are excluded from task, schedule and move pickers, and send handlers reject them. HTML is shown as text; downloads use authenticated requests. The view rechecks access on focus and every 15 seconds, clearing its contents if access is revoked or a recheck gets no answer within 10 seconds. The server enforces these restrictions and must support `/shared-projects/{id}/files`; older deployments keep their existing project behavior.

## Starting and reopening Code mode tasks

On Windows, select a single local folder and choose **Set up Local** to work without Git in the offline sandbox. Windows may ask for administrator approval. Local starts read-only in an unversioned folder. Allow writes only when you want direct edits without Git rollback.

Worktree mode requires [Git for Windows](https://git-scm.com/downloads/win) to prepare task worktrees. If Git is missing, the task composer offers **Install Git for Windows** and **Check again**. Install Git, then check again to continue with the same folder and prompt. Standard machine-wide and per-user installations are detected without restarting the app. For a custom installation, add Git to PATH and restart the app.

When the server advertises no local run limit (`max_concurrent_runs: null`), you can start or fork a local Code mode task regardless of how many are running on this computer. Older servers still enforce their advertised local limit. A connected worker advertises how many runs it can handle.

After a restart, reopen an interrupted local task and send a follow-up to continue in its saved workspace. If the app stopped before it created the workspace, a portable Git task in Build mode can reopen on a compatible worker. Choose **Reopen task**, then confirm **Start fresh copy**. Plan tasks stay on the local computer. If the server finds no destination, the composer prompts you to start a new task.

Factory agents load the skill their kind selects for the role and follow its requirements. Open **Settings › Factory › Kinds of work** and click a kind to see each of its stages: the skill the stage runs, the skills that load with it, and its steps. There you can run another skill in a stage, and add, edit or remove your own steps. Factory saves the change in your version of the kind’s skill, so only that kind changes, and in every project. While that version is switched off or limited to other projects, the page shows the steps that run without it and takes no change. Open an agent in **Agents** for its pinned skills. Claude Code lists its plugin skills under `/skills`. A Codex tab gets its skills in its own Git worktree. Start reports when a required resource cannot be copied. Factory uses the local single-user Skills library. Skills shared with a signed-in person are deferred. [Factory agent skills](FACTORY-DEV.md#factory-agent-skills)

A Plan, Build, or Review skill can add its own steps to that agent's stage. On the Skills page, adapt the skill or edit your own, and clear **Use inherited steps** to fill in the **Steps** field. For example, `design: Design (stop), risks: Risks` adds a stop that waits for your answer, followed by a work step. An empty field uses Factory's default steps, and **Use inherited steps** takes the steps of the skill that yours replaces. Only the skill that Plan, Build, or Review runs uses steps, so the form of a kind's own skill and of the Debug, PR review, and Answer skills has no **Steps** field. A skill that serves several stages opens its stops in each.

Start a new work item to see the labels in the stage row. At a stop, read the agent's summary and choose **Continue**, and the same agent goes on with the stage. Only you can answer a stop, in Auto as in Manual, and the next agent can't start before you do. Until you answer, a new summary from the agent replaces the one on the card. If Factory can't read a skill's steps, a stop uses the id of one of Factory's own steps, or a kind's own steps leave out a stop of the skill its stage runs, the start card says so and waits for **Start anyway**, in Auto too. **Start** and **Retry** on an ask's row then open that warning first, as they do for a launch warning that no click of yours has accepted for that ask. A stop you removed yourself in **Kinds of work** holds nothing. [Steps a skill declares](https://github.com/mindsdb/cowork-server/blob/factory-m0/FACTORY.md#steps-a-skill-declares)

If GitHub refuses a draft pull request because the connection’s fine-grained token lacks permission, Project settings shows a warning under that connection. Check the token’s Pull requests permission on GitHub, then replace the token in **Connect Apps and Data**.

In Factory project settings, open **Repositories → Add from a folder…** and pick the folder containing your checkouts. Select the repositories you want and click **Add**. Each uses its existing checkout and the remote’s default branch. A project can hold up to 64 repositories and folders combined.

To choose where Factory creates new worktrees on this computer, open **Settings › Factory › Work** and choose **Change folder…**. To use a different folder for one Project, open its **Project settings › Worktrees**. Existing worktrees keep their recorded folders when you change either setting.

A work item's agents get worktrees only in the work item's repositories. The Start card lists them under **Repositories**: the coordinator picks them from the ticket, the Start text or the project's Context, and you can remove one or choose **+ Add** before Start. Plan's sign-off adds the repositories its plan names. An agent that needs another repository mid-run asks for it in the work item's ask row, and **Allow** gives it a worktree there. Build, Debug, and Review share a worktree for each repository on the work item's branch. The next-agent ask shows the files that carry over, the current holder, and the new agent’s development ports. Start becomes available when the holder finishes its turn. To write again from the stopped agent, choose **Resume agent** when its successor is idle. [Factory worktrees](FACTORY-DEV.md#agent-worktrees)

In Factory Settings, open **Kinds of work** to set the harness, model, effort, and starting mode for any of the thirteen kinds. Choose a project in **For** to override your all-projects row there. **Remove project override** brings the all-projects row back into effect. **Reset to Factory’s** in a kind’s ⋯ menu brings back Factory’s picks for the kind in the selected scope. If you have your own version of the kind’s skill, it deletes that version in every project, with its steps, its skills and any text you wrote, and the confirm says so first. When you change the harness here or on a start, Factory keeps the model if the new harness offers it, and the effort if that model takes it there. Otherwise the new harness’s defaults apply.

On your Claude sign-in, choose **Fable**, **Opus**, **Sonnet** or **Haiku**. Claude Code selects the latest release in that family and the agent’s pill shows the version it reports. On MindsHub the menu lists the latest releases in its catalog. A model you pinned keeps its version. Changing only the effort leaves a family choice following new releases.

The next agent opens on the previous agent’s harness and sign-in. When the kind uses that harness, the card takes the kind’s model and effort. Otherwise it carries over the previous launch’s picks. A **Suggested** tag marks a change the agent proposes. You can edit those picks before Start.

On a work item in **Auto**, a held next-agent row explains when its kind selected a personal sign-in or Anton running outside MindsHub. Its settings action focuses the kind’s harness picker in **Settings › Factory › Kinds of work**. Edits apply to the work item’s project unless Auto skipped an unusable project override. In that case the action opens the kind for all projects, which supplied the pick. New hand-offs use the saved picks.

Open a Factory harness menu, or a hand-off’s picks panel, to see the sign-in state for each row. **Sign in** opens the selected service’s own sign-in and keeps your current harness selection. If a Claude or Codex sign-in is still open in Terminal, choosing **Sign in** again brings Terminal forward. Reopen the menu or the panel after signing in or out to refresh it. If a CLI does not answer or Anton uses a provider key whose sign-in cannot be verified, the row says so.

Under **Work → Your default picks**, set one preference per available harness for all your projects. Start uses these preferences when it finds no usable kind row. A harness with no saved preference shows the model and effort Factory recommends for it, marked **Recommended**, and Start opens on them. The line saves nothing until you change it. A line you clear to no model and the default effort stays saved that way, so Start opens on the harness’s own defaults for it. The coordinator’s start card opens on the same picks for the harness it shows. A model, effort or harness you change there stays for that project while the window stays open. Where a harness’s model menu doesn’t list the recommended model, New work item, the first agent’s card and the coordinator’s start card open on the harness’s own default. For the MindsHub Codex engine, the Code Project’s own default takes precedence over the personal Codex preference. Editing picks starts no agent.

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
| **Server logs** — `~/.cowork-<kind>/logs/` / `~/Library/Logs/anton` | `cowork-server.log`; desktop main's `desktop.log` (its [diagnostic lines](docs/structured-logging.md) from INFO up, with the previous launch's file kept as `desktop.log.1`) | Non-prod redirects to the data home |
| **Electron userData** — `~/Library/Application Support/<app name>` (prod = `anton`) | Renderer `localStorage` (terms consent, UI prefs); the MindsHub refresh token (`mindshub-refresh.bin`, encrypted with safeStorage on every platform); on macOS the `keychain-unavailable` marker | `app.setName` per kind |
| **MindsHub refresh token** — userData `mindshub-refresh.bin`; fallback `~/.cowork-<kind>/refresh-token.dat` / `~/.cowork/refresh-token.dat` only while safeStorage is unavailable | The Keycloak refresh token. On macOS a refused Keychain prompt writes userData `keychain-unavailable` and keeps that install on the fallback file without asking again; delete the marker to use the Keychain again | userData (secure file) / `COWORK_HOME` (fallback) — see [`token-store.ts`](src/main/token-store.ts) |
| **OTA UI cache** — non-prod: `~/.cowork-<kind>/ui-cache` / prod: userData `ui-cache/` | Hot-swapped renderer bundle | `COWORK_HOME` (non-prod) / userData (prod) — see [`ui-updater.ts`](src/main/ui-updater.ts) |
| **Shell-update downloads** — `~/Library/Caches/anton-updater-{prod,stable}` | electron-updater's pending shell installer (**prod + stable only**; other kinds have no shell auto-update) | Per-channel cache dir name, in the OS cache root — not userData |
| **OS keychain** — service `cowork-oauth-<kind>` / `cowork-oauth` | Connector OAuth refresh tokens | Per-kind service name |
| **Legacy `~/.anton`** | Pre-channel global config (`.env`, `state.json`); still read as a fallback and migrated into the prod home once | prod only |

#### Keeping a data home private

At launch, [Cowork checks each installed channel’s home and account roots](src/main/cowork-home.ts).
The active home must pass before the desktop uses its token store or migrates
data. A failed check on a different channel leaves that channel unavailable.
An unpackaged build with an absolute `COWORK_DEV_HOME` checks that home
instead. Its Electron data and single-instance lock live under `electron/`
unless the command line specifies `--user-data-dir`.

**macOS and Linux.** Cowork sets each owned data home and account root to
`0700`. On upgrade it also removes group and other permissions from existing
entries. It preserves the owner’s execute bits. When a file has another hard
link, Cowork makes a private copy before changing permissions so an outside
name keeps its original mode. It skips mounted trees. If a volume cannot
record owners or keep permissions, Cowork warns and uses the volume as it
is. Other accounts may retain access there.

**Windows.** Cowork relies on the user profile’s access list for homes inside
the profile. For a home moved outside the profile, it checks the owner and
sets a protected list granting full control to the user, SYSTEM and
Administrators. This replaces **all** other grants on the folder, including
grants added manually by an administrator. Plain explicit deny entries stay.
When replacing the list, Cowork drops conditional and object-specific denies.
Grant removal below the folder is limited to entries the desktop checks.
Windows can prevent removal of a grant on a SYSTEM or Administrators entry,
and an already open handle can retain its original access.

Cowork waits up to three minutes for the Windows check on the active home.
If it times out, check that the drive is available and restart Cowork.
A temporary error reading an owner or applying a list stops
the affected operation. On a drive confirmed to lack access lists, such as
FAT or exFAT, Cowork warns and continues. If a machine policy blocks owner
checks entirely, a relocated home may also be used with a warning. Keep the
home in the user profile on a volume with access lists for protection.

**Code mode.** The home check closes the `coding/` and
`projects/<project>/.claude-mindshub/tasks/` containers, including those under
accounts and organizations. It does not walk the checkouts inside them.
[Each task](src/main/coding-workspace.ts) checks the project’s
`.claude-mindshub`, requires real `config` and `tasks` directories and checks
the checkout’s Claude settings, hooks and MCP configuration before trusting
it, on first checkout and on reuse. On macOS and Linux, private config starts
at `0700`. The home check never changes the project’s shared parent.

**Repeat checks.** The home records a completed pass in `.private-modes`.
The config check and legacy `~/.anton` hard-link pass use `.hard-links-cut`.
Each accepts a `.done` alternate name. The desktop recognizes one JSON
field, `tightenedAt`, with a UTC timestamp including milliseconds in a file
of at most 256 bytes. Other shapes trigger a fresh check. Reopening the
directory to other users invalidates the previous completion on the next
pin. Windows records the applied root list in `.owner-only-list` after
dependent checks succeed. A failed pass can be retried on the next launch
or task. Do not create these markers manually.

#### What to do if a check fails

- **Linux reports another user’s FUSE mount.** The [start gate](src/main/start-gate.ts)
  reads `/proc/self/mountinfo` before looking up protected paths. It checks
  the homes, account and organization roots, and legacy `~/.anton`, including
  destinations reached through links. A mount at, above or inside those
  folders, or on an ambiguous path to one, can serve arbitrary data. Ask an
  administrator to unmount the exact reported mount and confirm it is
  detached. Deleting files or changing ownership cannot detach a mount.
  Cowork omits copyable commands for paths it cannot display exactly. If a
  missing directory makes the route ambiguous, create the intended private
  directory with mode `0700` after verifying its parent. If the table itself
  is unavailable, restore access to it and relaunch.
- **Another account owns an entry.** Cowork leaves it in place and reports
  up to five names and the total count. The sidecar, installer, server
  maintenance and cached UI cannot use the refused home. A refusal discovered
  after the sidecar starts stops it. Ask an administrator to inspect the
  named entry, any links and the intended owner before replacing it with a
  private copy. Avoid recursive ownership changes. Restart after repair.
- **A directory link cannot be verified.** A readable file or directly
  linked private library or vault that root or an administrator owns can
  still be used when its route and contents are safe. Cowork limits checks
  of external directories to 20,000 entries and five seconds per walk. It
  avoids enumerating ancestors or unrelated trees reached through further
  links. Ask an administrator to point the named link directly at a smaller
  private directory and retry.
- **A Windows access-list check failed.** Check that the user can read the
  owner and change permissions, then retry. If PowerShell policy prevents
  the volume check, use a local NTFS volume in the user profile or ask the
  administrator to review the policy.
- **The active account or its claim is unreadable.** Restore access to the
  account records. Cowork keeps a second account on its own root even when
  the first switch was interrupted before that root was created. It can
  temporarily isolate a session it cannot identify. Do not delete another
  account’s claim to make its data visible.

#### What an upgrade may remove

An older build may have left executable files writable by other accounts.
The [home pass](src/main/private-files.ts) checks for this **before**
tightening those files. Another owner, other-write permission, or group-write
permission for a group with other users counts as exposure. Root and
administrators are trusted. A private group is safe when its membership
can be verified. A group whose members cannot be enumerated counts as
exposed.

- The home’s `uv/` contains `uv/tools/`, `uv/bin/` and the sibling rollback
  cache `uv/.cowork-release-contracts/` for non-production channels. On
  exposure the pass removes that home’s `uv/` so installation can rebuild
  it. This pass leaves shared `~/.local/bin`, `~/.local/share/uv` and shared
  Python installations alone. If cleanup or verification fails, Cowork
  holds the affected executable until a successful check.
- The legacy `~/.anton` scratchpad migration may remove **both**
  `scratchpad-sessions/` and `scratchpad-venvs/` if either is exposed. This
  can discard saved sessions, including when a group lookup cannot
  establish who has write access. Back up valued sessions privately before
  upgrading and verify group-directory access.
- The first home pass discards the old `ui-cache/` even if no foreign
  owner is found. The window uses the bundled renderer until that cache is
  confirmed gone. The updater can download a fresh copy afterward.

#### Other platform-specific locations

The packaged bundle identity (`appId`, `productName`, icon, Linux package name) is also set per kind at build time (`scripts/channel-identity.mjs`), so non-prod builds install as distinct apps beside prod.

Everything under the `~/.cowork-<kind>` home — the data home, uv install, and non-prod server logs — is identical on every OS; only `~` resolves differently. The three OS-managed locations follow each platform's convention:

| Location | macOS | Windows | Linux |
|----------|-------|---------|-------|
| Electron userData | `~/Library/Application Support/<app name>` | `%APPDATA%\<app name>` | `~/.config/<app name>` |
| prod server and desktop logs (`getPath('logs')`) | `~/Library/Logs/anton` | `%APPDATA%\anton\logs` | `~/.config/anton/logs` |
| Shell-update cache (`anton-updater-<channel>`) | `~/Library/Caches` | `%LOCALAPPDATA%` | `~/.cache` |
| Keychain / secret store | Keychain | Credential Manager (DPAPI) | Secret Service (libsecret) |

The [fresh-install reset function](#fresh-install-reset-macos) below wipes all of these locations; use it as a checklist of everywhere state hides.

> **Caveat — standalone `cowork-server` defaults to prod.** The Electron shell enforces the home split by injecting `COWORK_HOME`. A `cowork-server` launched outside the desktop app — a bare `uv run cowork-server`, or an Alembic command — inherits no `COWORK_HOME` and silently targets the **prod** home `~/.cowork`. Set the target explicitly before any standalone DB or migration work: `COWORK_HOME=~/.cowork-dev` (or `DATABASE_URI=sqlite:///$HOME/.cowork-dev/cowork.db`). Back up the target `.db` first.

---

## Quick Start

### Local development

Both dev modes expect a sibling `cowork-server` directory, or, in the minds monorepo, `../backend/core_api` (override with `COWORK_SERVER_DIR`):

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

#### Lint and accessibility

`npm run lint` runs ESLint on the application, scripts, Playwright suites, test helpers, and release smoke tests. It also runs the recommended JSX accessibility rules on the renderer with Oxlint. The CI lint job compares the suppression count for each file and rule with the PR base. After fixing an existing violation, run `npm run lint:prune` and include the updated baselines in the same change.

The repository picker browser fixture scans the rendered controls with axe after loading the repository list and opening the URL field. Run `npx playwright test -c e2e/config/playwright.repository-picker.config.ts --grep accessibility` to check those states locally.

Axe also scans the artifact card with a disabled action and its reason, an open figure-source popover, the Scheduled page with Run and the menu at rest, the empty Live Artifacts page, and the artifact viewer with a live preview open. Each spec's case has `accessibility` in its name, so the same `--grep` runs it with that fixture's config. The Tasks, collection, compare, and modal fixtures measure layout or timing and run no scan. The Tasks, collection, and compare fixtures build on parts of the collection kit: its page header, search, sort, rows, and row actions. The Scheduled page renders each of those parts, so its scan covers them. The modal fixture's dialog closes as soon as it opens, so it has no open state to scan.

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
| `live` | Unpackaged runs only: load from the Vite dev server (`localhost:5173`), which needs `npm run dev:renderer` running separately. A packaged build ignores it, as it ignores `VITE_DEV`, and never loads its window from the dev server. A run with `COWORK_DEV_HOME` set, such as the [factory run](FACTORY-DEV.md#what-a-factory-run-is) that `make dev` starts or a [second development checkout](#loopback-authentication), also reads it as unset. `npm run dev` sets `VITE_DEV=1`, which still loads the dev server in such a run |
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

### Factory workspace

Factory opens each work item in its own tab. Choose an item from the side bar or search to return to where you left it. Its agents, Chat, findings and Library pages open inside that tab. The fixed first tab holds New work item, the Inbox, Agents, Library, the project coordinator, Projects, Connectors, and pages without a work item. A click on Factory in the switch opens New work item there, and the work items' tabs stay open behind it. A restart of the app or a notification opens its own place instead. The side bar marks every open work item and highlights the current one. Its project switcher selects the project for the lists. Each tab has its own Back and Forward history. Hold Back or right-click it to see earlier steps. On the Inbox, the breadcrumb's **Inbox options** menu offers New work item.

Factory's **Projects** and **Connectors** show Cowork's own pages inside Factory. A click on a project's card makes it Factory's project, and a project you create there becomes Factory's project too. A connector with a form connects over Factory's page. A connector that needs a chat opens the chat in Cowork, and Factory's Connectors page comes back when the connection is made or you close its form.

A work item's page opens on **Overview**: the current stage's terminal on the left, and the work item's document on the right. Before the work item has a session, the Start card takes the terminal's place. A start, from New work item, the Inbox or the page itself, opens or keeps the work item's page, on the tab you are on, and the new session shows in its window. Type into the document to change it. It saves 1.5 seconds after you stop typing, with no Edit click, and the Library shows the change. Under the document's end, the page goes on with the agents, Findings, Properties, Stages, Time and cost, and Activity. The tabs **Terminal** and **Chat** show the same session alone, as its terminal in a box or as a chat on the page, and **Details**, **Activity** and **Messages** follow. A work item runs one session at a time. Under the tabs, one stage row names the stage, its step and its state, and stays the same on every tab. While the stage works, the row offers Stop. When the agent asks a question, the row shows it with **Answer**, which opens the answers, so nothing of Cowork's covers the terminal. At a hand-off, the row shows the stage's steps and the sign-off. A stage with no terminal, such as Codex through MindsHub, shows its chat in the terminal's place. In a chat, the card that waits on you, such as a sign-off, comes after the agent's last message and scrolls with it, over the message box. The title row's More menu holds Rename, Remind me later, Combine, Versions of the page, the stage's End (such as End Build), Close and Drop. The visible session takes terminal input and sets its size.

While a Claude Code or Codex tab starts, the work item and the agent’s page show which agent is starting, for example “Starting Plan…”. This includes agents waiting their turn to restore. During Resume, you can keep reading the previous output until the new Terminal opens.

Cowork keeps raw Terminal output in memory only. **Open Terminal** shows a live session or any output Cowork still holds. If an ended or stopped agent has no output, its page opens on **Chat**. This includes an agent whose restore exited before printing anything. Chat shows the saved conversation, which may be incomplete. You can also read the last coordinator’s saved messages before starting a new coordinator.

The **Terminal** tab offers **Open Chat**. If the agent ran here before the last restart, the tab explains that Cowork doesn’t keep output across restarts. Otherwise it says the output is missing on this computer. When the page offers **Resume**, it explains that resuming opens a new Terminal.

On a work item, **Properties** lists the selected repositories under **Repositories** even before you open a pull request. The word **from** marks a base branch and **on** marks a branch created for the work item or one of its parts. Part branches appear under their repository. **Branch** shows the work item's branch name. Each pull request has its own line with a link, its state and its CI status. The link reads `api#42` when the project has a single repository named `api` and the pull request belongs to it. Otherwise the link includes the owner, as in `team/api#42`.

Open **Activity** on a work item to see its closed asks, newest first. Each row names the agent, the kind of ask, the question, and how it closed. An agent’s **History** lists its own answers. A question from a finding shows the finding’s full title on its card, in Details, and beside the answer after you submit it.

On Claude Code and Codex tabs, **Stop** leaves the sign-off open in the Inbox. **Pause all** lets the agent write a note first. While it writes, its row shows **Pausing** and offers **Stop**. Once the agent is **Paused** or **Stopped**, choose **Resume** to continue its conversation. You can sign off while the agent is stopped. It waits for Resume.

Plan puts its draft in a sign-off card on the work item's page. The Inbox lists that work item under Needs you, and a click on its row opens the page. The draft waits until you choose Sign off or Send back. Sign off offers the next agent. Send back takes a note and starts a new Plan attempt with that note, on the picks the sent-back attempt ran on, with no further click. The work item's row then says Plan is revising. When a launch check holds that start, the card says the draft is sent back, and its Start reads Start Plan again. A Send back on any other agent's sign-off starts that agent again the same way. When the sidecar says what a sign-off leads to, its buttons name it: the primary reads Start build, Open draft PR, Create ticket or Post review, and one click signs off and does it. The buttons read left to right as the hand-off board draws them. The way back comes first, as quiet text: Send back to Plan, then Stop here. A rule follows. The way forward comes last, as one control: the next agent's picks pill joined to the primary, such as "Claude · Opus 5.5 · High | Start build". The next agent starts on the picks the pill shows: the picks the sidecar says the next agent's ask would propose, which are the kind's picks with the signed-off agent's suggestion laid over them. The pill always names the harness, and it opens New work item's picks to change them. Where the Sign off starts no next agent, the primary stands alone. Send back names the stage it runs again, such as Send back to Build, which Review's sign-off offers too. On a row and on the work item's stage line, it opens a popover with what goes back: the draft or the report, and Open report, which opens the whole of it. The note goes under it, with a line that says what the new run keeps, and Run Build again sends it. On the card and in Details, the same button opens the note box and then reads Run Build again. After Plan, Build and Debug, Stop here closes the work item once you confirm, and its confirm names the stages that won't run. Stop here signs the agent off, keeps Plan's draft on the work item's page as a Sign off does, and starts nothing: no next agent opens, and the agent's own work, such as Build's draft PR, doesn't go on. Cowork then closes the work item at that hand-off. Stop here's confirm is the only one when Close finds nothing but the sign-off and its agent. Anything else Close finds, such as another running agent or unpushed changes, still shows Close's checks. When the work item doesn't close, the work item's page and the agent's page say so until you dismiss the line, and you close it from its page.

New work item shows its box in a centered column, under a heading (`src/renderer/cowork/factory/workspace/FactoryStartColumn.tsx`). **Create** makes the work item, opens its page and starts no agent: the first agent's card there waits for your **Start**. The work item takes the title of the first Linear ticket, GitHub issue or pull request its text links. When Cowork can't read that title, the work item shows a title made from its text, and the source's title replaces it once Cowork can read it, unless you renamed the work item first. Create's tooltip says why Create is off. The picks' tooltip names where the picks came from.

Above the box, **What kind of work?** offers Feature, Small fix, Debug, PR review, Security, and General. The default, **Plan decides**, lets Plan propose a kind. **More** lists the other kinds and their agents, with **Edit in Skills** at the bottom. When you pick a kind from that menu, its name replaces **More**. Click it to reopen the menu.

The chips share one Tab stop. Use the Left and Right Arrow keys to change the selection and Tab to leave the group. Moving to **More** keeps the current selection until you pick a kind.

The project and Mode sit below the text. The foot holds "Runs on", the agent, the model, and the effort, with Create at its right end. In a narrow pane, the chips and the picks wrap onto more lines. Create stays at the right of the last line, and a long project name wraps inside its pick (`src/renderer/cowork/factory/start/start-box.css`). `npm run test:e2e -- --config e2e/config/playwright.factory-start.config.ts` checks the box at 680, 480, and 404 px in a browser. **New** in the side bar, or ⌘N, opens the page with the caret in the box's text.

A bare ticket id of the project's Linear team, such as `ENG-1234`, links the ticket as a pasted link does. When Create can't link an id, it makes nothing, your text stays, and a message under the box names each id. It says that the id "wasn’t found in this project’s Linear team", or that Cowork "couldn’t check" it. Click **Create** again to make the work item without linking those ids, or edit the text first.

When you paste a Linear issue link, or Cowork couldn't check a bare ticket id, New work item offers **Connect Linear** if you need an account. If you already have one, **Open project connections** takes you to the selected project's Linear account and team key. The box offers it until the project selects one usable account and sets its team key. You can create the work item with the link or the id as text, or finish setup and return to the same draft.

On the desktop, the box carries a "Try it on a sample" card (`src/renderer/cowork/factory/start/TrySample.tsx`). Its "Try it" clones the public `mindsdb/factory-sample` repository into `~/factory-sample` and makes a `factory-sample` Project from the clone's row (`src/renderer/cowork/factory/start/sampleProject.ts`). It then fills the box with a Small fix on that Project. When the Project has no GitHub account and the user has exactly one usable account on github.com, the setup also adds that account to the Project, so the Project's agents and tasks reach GitHub with it. A name the Project holds that is gone from Connect Apps and Data counts as none. Before the click, the card says that the Project gets the user's only github.com account. After the setup, it names the account and says that Project settings changes it. Above the starter examples, a line keeps naming the account while the Project holds it, and a later setup that finds the Project without it drops the line. The setup gives up on the account after 10 seconds or on any failure, and the rest still finishes. A Project named for the sample that holds that repository is reused. When its checkout's folder is named `factory-sample`, the card clones again into that folder's parent: the sidecar answers a checkout still there as it is, and puts a removed one back in the same place. A failed clone makes no Project, and the card shows the sidecar's reason. Once the Project exists, the starter examples replace the card whatever Project the box has picked, and a line under their title names the sample Project while the box is on another one. Each starter example runs the same setup and fills the box on the sample Project, so it also adds the account when the Project has none. Start stays the user's click. An account with no saved Factory window opens on Cowork after sign-in, and Factory opens on New work item when the user switches to it.

Choose **Claude · MindsHub** in the Factory harness menu to use the active organization's credits. If you have a saved MindsHub key, the organization that owns that key pays. Factory records the catalog list price when it can match a request to the proxy response and find an applicable rate for the model that served it, including a fallback model. Otherwise the price is unknown. The first Claude · MindsHub agent on an account opens Claude Code's setup screens once, and its row reads **Waiting on setup** until you finish them in its terminal. Later projects ask only for folder trust. Choose **Claude · your sign-in** to use your personal plan. In Code mode, **Relaunch on MindsHub** uses the active organization's turn key or your saved MindsHub key. [Claude Code sessions](FACTORY-DEV.md#relaunching-a-saved-claude-code-task)

For Codex · MindsHub, New work item, the first agent's card, the next-agent card, and Settings offer Max and Ultra when the selected model advertises them. The engine uses the selected effort on the first turn. An approved proposal keeps its saved effort. If the model stops offering that level, the card explains why Start is unavailable.

The tabs sit in the window's title bar row, level with the macOS window controls. Drag the empty part of that row to move the window. Drag a work-item tab to reorder it. When the tabs reach their minimum width, open **N more** to select one that does not fit. Click × or press ⌘W to close a work-item tab. Its agents keep running. **Undo** in the toast or ⌘⇧T reopens the tab with its history. The fixed first tab always stays open. On relaunch, Factory restores the order, selection, and histories of open tabs for the active account and organization. A deleted work item stays closed. The first launch after upgrading from the old workspace layout starts fresh.

On macOS, ⌘1, ⌘2, and ⌘3 open Inbox, Agents, and Library. ⌘N opens New work item and ⌘B toggles the side bar. Use ⌘[ and ⌘] for the active tab's history. Use Control+Tab and Control+Shift+Tab to switch tabs, including from a terminal. On Windows and Linux, use Ctrl in place of ⌘.

While a terminal has focus on Windows and Linux, plain Ctrl chords go to its shell or agent, as Control chords do on macOS. Add Shift to use the window's chords there: Ctrl+Shift+K opens search and Ctrl+Shift+B toggles the side bar in Cowork, Code and Factory, and Ctrl+Shift+W closes the tab in Factory. On a keyboard without Latin letters, such as a Russian one, a chord's letter is the key at its place on a US keyboard.

| In a terminal | macOS | Windows and Linux |
|---|---|---|
| Show or hide the Terminal panel | ⌘J | Ctrl+` |
| New Terminal tab | ⌘T | Ctrl+Shift+` |
| Copy the selection | ⌘C | Ctrl+Shift+C |
| Paste | ⌘V | Ctrl+Shift+V |
| Leave the terminal | ⌘Esc | Ctrl+Shift+Esc |

The two Terminal panel keys also work outside a terminal and in the in-app browser. `src/shared/user-terminal-chords.ts` holds them for the window, the in-app browser and the app menu.

In a trusted Factory Codex tab, Codex reads the session’s Cowork memory alongside your own developer instructions at startup and after compaction. The session uses the global profile and rules, then the owning project’s rules and lessons, even when the agent works in a separate worktree. Only the `SessionStart` hook returns this text. Cowork accepts hook responses up to 4 MiB, including JSON framing. An oversized response leaves that hook silent.

### Search in Factory

Press **Cmd+K** from a Factory view, or click the magnifier in the side bar's header, to search your work items by title, short ID or full ID, agents by name or work item, Library pages by title or by their current text, and messages by subject. A work item's short ID is the first 8 characters of its ID, and Details on the work item's page shows the full ID. Search matches an ID only when you enter all 8 or all 36 characters. Work items stay searchable after they close or leave the Inbox.

When the side bar is folded to its rail, the magnifier sits right after New work item.

Select a result to open and focus its destination. Selecting an agent opens its page, including an ended agent's page in its work item's tab. A message opens its sender’s agent page. Press **Esc** to return to where you opened search. In a list with a search field, press **/** to focus that field. In the Library list, **/** opens Cmd+K search.

### Factory Inbox rows

Click a work item or to-do anywhere on its Inbox row to open it, including its chips, due date, or time. Each row says **Manual** or **Auto** after its kind, the mode that the switch on its page sets. In a narrow list the mode shows as an icon, a hand for Manual and a fast-forward mark for Auto, with its name on hover. A to-do opens on the same page as a work item, with the first agent’s card and its **Start**, which turns the to-do into a work item and starts the agent. **Mark done** is in the page’s More menu. To select rows, Command-click to toggle one or Shift-click to select a range. You can also drag to select text, use a row’s checkbox, or choose **Reopen** on a Done row while staying in the Inbox.

On a hosted Claude Code or Codex agent’s **Chat** tab, read the ticket draft or proposed Linear sub-issues after the agent’s message. On **Terminal**, select the **Sign-off** step to focus the matching row. **Details** opens the summary. When the sign-off carries a stage handoff, its primary button shows what signing off will do.

On a work item, a refused approval appears below the current stage’s steps. If an agent asks repeatedly, open **Answer** to see the representative ask. A permission that needs its Terminal says so in the row, and **Details** opens the full request.

Build and Debug can give a plan an estimate. Open the work item or the agent tab to read the estimate on a Claude Code or Anton plan approval. A plan submitted at handoff shows its estimate on the work item's page too. After approval, History › Details shows the estimate saved with that version of the plan. Review reports how many findings it raised, confirmed, and refuted at handoff. When you close the work item, its Done row shows the agents’ total working hours and the upper bound of the first estimate. A work item with no estimate shows its working hours alone.

Before you allow a draft PR, check the agent’s test report. The card shows whether tests passed, how many failed, whether the agent skipped them or whether it gave no report. Cowork checks a public PR’s branch, outgoing commit messages, title and body for names of private repositories on the work item.

**Deny** leaves the branch local. After Build or Debug signs off, choose **Review without a PR** to open Review’s start card or **Send back to Build** to tell the agent what to change in a note, which **Run Build again** sends. After Debug, both name Debug.

After Plan or Build signs off and finishes any required ticket or draft PR, choose **Close** beside the next agent’s Start on the work item. Close checks open asks, running agents, and local changes. The work item moves to Done and keeps its draft PR. Auto never chooses Close.

From the work items list, press E to close or X to drop the focused item. Either action also works on a selection. Close checks the open asks, running agents, and local work for the whole selection. Drop checks the agents and local work. When a work item's branches hold commits that GitHub doesn't have, a separate warning lists those branches first, with each one's count of such commits, or says that Cowork couldn't compare it with GitHub. Its default, Close and keep the branch (or Drop and keep the branch), closes the item and removes its worktree, and keeps the branch and its commits. Discard… opens a second confirm, and only its Delete removes the branches. When Cowork lists only uncommitted files, confirm the discard warning to remove them. Cancel at any warning keeps the work as it was.

Keep running leaves an agent and its asks accessible until it ends. When you choose graceful Stop during a Drop, answer any outstanding permission prompt on the agent so it can write its note. Anton defaults to Keep running. Close, Drop and Mark done move the items at once. The items go back while a confirm is open, and they go back with a toast when the save fails. When Cowork refuses the change, the toast says why, such as an item that is already done or an Undo that is no longer available. Use Undo on the Closed or Dropped toast to restore the selected items to their previous states. The toast offers Undo until a second before Cowork stops keeping the items' folders, 15 seconds after the close saves, and it closes then even while the pointer rests on it. Reopen on a Done row returns that item to In progress.

The dialog lists only what the close would leave behind: an open ask, an agent that still works, and one that needs you. An agent that sits idle with no ask of its own isn't listed, whatever it runs on, Anton and Codex · MindsHub included, and the close ends it with the work item. When nothing is left to list, the work item closes with no dialog. Once the toast is gone, Cowork ends those agents and each one you chose to stop, through End agent's path. On an item closed as Done, the row of each stage's newest agent reads **Done**, and an earlier attempt's reads **Stopped**. It waits for the agent's note for up to 45 seconds after the close, then ends it without one. An agent that can't stop at that stage, such as one still starting, ends when the toast goes. An agent you kept running ends once you stop it. Its process ends, and so do the commands it runs, including the ones Claude Code started in the background. When the app starts, it ends the agent processes a crash or a force quit left running, before it starts or restores any agent. It knows them from a record of the pid and start time of each CLI it starts, kept in its user data folder, so it never signals your own `claude` or `codex`.

For **Codex · your sign-in**, Agents shows **Needs you** while a launch waits for you at a trust prompt. Trust Cowork’s hooks in `/hooks` and choose **Start again** to send the task. An active tab that reports only telemetry says that Codex doesn’t trust Cowork’s hooks yet, and points you to `/hooks` in its terminal. A hook from the tab restores full coverage. After a finished turn or Esc the row reads **Stopped**, or **Done** once you signed off its stage. A request that Codex may retry stays Working, and **End agent** records that you ended the session. Its row then reads **Stopped**, or **Done** once you signed off its stage.

For Claude Code agents, Cowork asks once per Project whether Claude Code may work in each of its repositories, its extra folders and, while its Shared context is on, its Library folder. The question opens on the Project's Repositories card while a folder has no answer, and when Factory's Project settings closes with a repository or extra folder it didn't list when it opened. Once you close it, it opens by itself again in that window only for a folder the Project lists later. Cowork records a Trust in Claude Code's config file when the next Claude Code agent starts, and it stays there. To trust a folder you declined, use Trust on the Repositories card or the Extra folders row. The Library folder row in Project settings offers Trust for a declined Library folder. At each Claude Code launch and each relaunch, Cowork writes Claude Code's own lasting trust for each folder you trusted into the Claude Code config file the agent's terminal uses, so Claude Code doesn't ask about it. A folder you didn't trust stays off the agent's `--add-dir` list, at its first start and at each relaunch. The folder the agent works in always stays, and Claude Code asks about it in the terminal. On Windows, Cowork neither asks the question nor writes trust, and an agent's "Waiting to trust" line offers **Open Terminal** only (`src/main/factory/claude-trust.ts`).

While a Claude Code agent waits at Claude Code's folder-trust prompt, its Agents row, its Chat and its Inbox line read "Needs you to trust" with the folder. When the Project's question answers a folder the agent waits on, **Answer** beside the line opens the question with only those folders. Its Save, such as **Save and start Build again**, saves your answers and starts the agent again in its Terminal, with the folders you trusted and without the ones you didn't. Cowork records no trust for a folder inside a repository's checkout, since Claude Code trusts a whole repository or nothing. Claude Code asks about such a folder unless you trust its repository, and you answer it in the agent's terminal with **Open Terminal**.

When a hosted Codex Build, Debug or Review asks for plan approval, choose **Approve plan** in the Cowork window. Cowork then types a line into the agent's tab that tells the agent to go on, so it builds with no further step from you. A tab that started asking first, as a work item's agents do, first gets `/permissions` with the setting the agent takes after approval. Choose **Keep planning** with a note to have the agent revise its plan. The note stays with the plan, and the line that Cowork types tells the agent to read it. Cowork types either line only between the agent's turns, and never while the tab shows an approval, a question or a menu. While a line waits, the work item's page says why and names your step. If Cowork quits before it types the line, the work item's page and the agent's tab offer **Continue**. A restored tab that started asking first can write to the workspace after you approve its current plan. A revised plan needs its own approval. A hosted Codex Build, Debug or Review whose plan you had already approved starts read only again when you reopen it, until you approve a new plan. When the tab moves to another conversation, as after `/new`, Cowork withdraws the earlier conversation’s plan, and its Inbox card reads **Conversation changed**. Restoring a known conversation keeps the model and reasoning effort you selected in Codex.

When Claude Code reports that managed settings block Cowork’s hooks and Cowork receives no hooks from that agent, its Agents row points to its terminal. Use **Open Terminal** on the row or the work item’s Inbox ask to answer there. Cowork can still show costs from Claude Code’s telemetry. When hooks arrive, the agent returns to full watch.

When the user's last `managed_settings_resolved` shows `disableSideloadFlags`, Claude Code exits 1 on `--plugin-dir` and `--mcp-config`, so the launcher leaves both out and keeps every other argument (`src/main/factory/launch-args.ts`). The agent then gets Cowork's skills and MCP server from the folder the sidecar made for it: a repository's worktree, or the private folder an agent with no repository gets, as on the default Project or for a question work item (`src/main/factory/worktree-sideload.ts`):

- Each skill goes to `<folder>/.claude/skills/cowork-<4 hex of the session id>-<name>/`, beside a `.gitignore` holding `*`, so `git status` stays clean. A name the repository tracks gets a number after it, and Cowork never removes a tracked folder. The folders go when the agent ends. A folder holds only the skills of the agent that holds it: a writer that takes a branch's folder from another agent removes that agent's skills, and the agent gets them back with the folder.
- One local-scope MCP entry named `cowork` per repository or private folder runs `<cowork home>/bin/cowork-mcp` with no argument. Claude Code files it under the repository's main checkout, so all its worktrees share it, and under a private folder itself. Every hosted Claude Code tab's environment sets `COWORK_SESSION_FOLDER`, and the bridge reads that session's token from the folder it names. A `claude` that Cowork didn't start has no such variable and gets a `cowork` server with no tools.
- The entry stays while any agent on that repository may come back: a crash keeps it for Resume, and a quit keeps it for the restore. The repository's last agent to end removes it before its folders are released, and the first launch, End or release a quit saved after the app starts removes the entries no agent uses. A `cowork` entry whose command is anything else belongs to someone else, and Cowork never changes it. The agent then starts without Cowork's skills and tools.
- An agent in its Project's own folder, a plain folder outside Cowork's storage on a Project with no repository, starts without them, since that folder isn't Cowork's. The first agent's card and the next-agent ask warn that skills and Cowork's tools can't load, except for a writer, which the sidecar refuses such a Project, and the agent starts without them after **Start anyway**. Its Agents row says it started without Cowork's sideload flags. A start that never showed the warning fails with `sideload_unconfirmed`.
- A launch without the lock removes the Cowork skills its folder still holds, and the entry when no agent uses it.

A Claude Code agent's permission ask offers "Allow once" and "Deny" in the Inbox on Claude Code 2.1.337 and later, and the first answer, from the Inbox or the terminal, wins. The card also offers "Deny with a note" and each lasting choice of the agent's Terminal prompt that takes effect at once, such as "Don’t ask again for `npm test *`", access to a folder, or auto mode, and each lasts for the agent's session. The sidecar's `cowork/factory/claude_permission_choices.py` builds them from the prompt's own suggestions. While an agent plans, the card offers no "Don’t ask again" for an MCP tool, since Claude Code asks then whatever you allowed, and the choice comes back at the first ask after the plan. A plain Deny stops the agent, and a Deny with a note lets it go on. A Codex tab's card offers Allow once, Deny and Deny with a note, and its lasting choices stay in its Terminal. Below 2.1.337, Plan warns at launch, and the ask points to the agent's terminal. `CLAUDE_CODE_INBOX_ANSWERS_VERSION` in `src/shared/factory-contract.ts` holds that release, and the sidecar's `cowork/factory/contract.py` holds the same value.

New work item's **Mode** pill picks Manual or Auto for the new work item, and while **Mode for new work items** is Manual, the project's next work item starts in the same pick. When you picked no Mode in the box and the Mode changed after the box showed it, as after a pick or a change of **Mode for new work items** in another window, Create makes no work item. The box then shows the Mode the work item would start in and asks you to check it, then click Create.

In Manual, each Claude Code agent of a work item starts in Claude Code's default mode, so each of its permission asks comes to the Inbox. In Auto, it starts in Claude Code's auto mode, which decides the asks it can. Linear and GitHub writes, `git push` and `gh`'s writes still ask in the Inbox in both modes, and no "Don’t ask again" lifts that. A Linear or GitHub read asks only while the agent's mode asks, so one you allowed runs. While an agent plans, Claude Code also asks before a read its server doesn't mark read-only, as Linear's doesn't, whatever you allowed. A Linear or GitHub tool Cowork doesn't know asks every time, reads included. Cowork knows a claude.ai connector by "Linear" or "GitHub" in its name. One with neither in its name asks through Cowork only before a short list of writes named as those two services name them, such as `CreateIssue` and `push_files`, and Claude Code's own mode decides the rest. Where your settings may turn hooks off, or on Claude Code before 2.1.295, each Linear and GitHub tool asks, reads included. In Auto, a Claude Code agent's edits to `.git`, `.codex/`, `.agents/` and `.mcp.json` inside the worktrees or private folder Cowork made for it still ask in the Inbox, because those files change what runs later. A command that writes them still goes to Claude Code's auto mode classifier. In Auto, a Claude Code agent that works in place, in the Project's own folder, a folder the Project lists or a checkout with no remote, asks in the Inbox before each edit there. Auto mode still decides its commands, and the Project's extra folders stay writable with no ask. "Switch to auto mode" on a card in the Inbox adds the same edit asks to an agent that started in another mode, and a switch in the agent's Terminal, with Shift+Tab or with the auto mode choice of its own prompt, adds none. An agent that started in auto mode gets these asks for a repository added during its run at its next restart. Each agent starts in the mode its work item holds at its Start. An agent that started in auto mode goes back to it when its plan is approved, if its work item still holds Auto, and otherwise goes on as a Manual agent does. A coordinator has no work item, so an approved plan sends it back to auto mode whenever it started there. An Auto work item's Build part gets its worktree edit rules once its split plan is approved. A part whose settings turn auto mode off then edits its worktrees with no ask, as a Manual part does. An agent on a model that can't run auto mode, such as `claude-haiku-4-5`, or with a settings file that turns auto mode off, starts as Manual starts it. A Claude Code agent's Start card names the mode it starts in, as a Claude Code coordinator's start card does, since that mode outranks the one in your Claude Code settings. A Claude Code coordinator starts in the Mode its project's next work item would. That holds for a replacement, and for an ended coordinator you resume from its note, since that is a new start. A coordinator that restarts with its recorded conversation keeps the mode it last ran in. With **Mode for new work items** on Auto, in **Settings › Factory › Work**, every new work item and Claude Code coordinator starts in Auto, and picking Manual for one work item counts for that one only. With it on Manual, a project starts them in the Mode you last picked for a work item there. With no such pick, a work item starts in its kind of work's own Mode, else Manual, and a coordinator starts in Manual. A waiting to-do keeps the Mode it was added with, unless you change it on the to-do's page. A Codex agent of a work item, on your sign-in or on MindsHub, starts the same way in both modes: it asks before it runs anything outside its sandbox, and its asks come to the Inbox. On your sign-in, your own Codex settings can skip that ask: a command that an `allow` rule in your own or a trusted repository's Codex rules matches runs outside the sandbox with no ask, and so does a tool of an MCP server you set to `approve`, other than a Linear or GitHub server. In a worktree Cowork made, `git push` and `gh`'s writes still ask, whatever those rules allow. On MindsHub, Build, Debug and Review run read only until their plan is approved, and until then Codex refuses what would leave the sandbox, with no ask. You can pick another permission in the agent's Chat at any time, and it counts from the agent's next turn. While the agent plans, it still runs read only, and the pick counts once it builds, since the plan's approval keeps it. In Auto, a plan then waits for your click unless the pick is **Ask for approval**. The agent's Start card says how it starts in one line. That start outranks the approval policy and sandbox in your own `config.toml` and the Code Project's mode. Its sandbox keeps the network off, even with `network_access = true` in your `config.toml`, so a command reaches the network only when it runs outside the sandbox. For a Codex agent on your sign-in, an administrator's `/etc/codex/managed_config.toml` outranks it, and the card names three of its settings: `approval_policy`, where `"never"` keeps the agent from asking, and `sandbox_mode` and `default_permissions`, which can replace the sandbox Cowork passes. A managed file can also turn the sandbox's network on, which the card does not show. On a Read only Code Project, Build, Debug and Review on MindsHub stay read only after their plan is approved, unless you pick another permission in the agent's Chat. A Codex · MindsHub agent that changes no code, such as Plan, always runs read only. In both cases, Cowork refuses the agent's requests to run anything outside its sandbox, with no ask.

A Claude Code question that the Inbox can't answer, such as one whose multi-select option label holds ", ", still shows its question's text on its card, its rows and the macOS banner, and in End agent's and Done's lists, and you answer it only in its Terminal.

A question of more than one line, from any agent or the coordinator, names itself by its first line, as plain text, on its card's heading, its rows, the macOS banner and those lists. A `TLDR;` line with words names it instead. The card and its Details draw the rest as Markdown under the heading. Once it expires, its card keeps that one line, with a Details that opens the rest.

A stopped agent's **Resume** opens its note in a popover, drawn as Markdown, with any HTML in it shown as text. A long note shows its start, and **Details** under it shows the rest in place. **Edit** shows the note's Markdown as written, and **Save note** keeps it as you typed it.

Factory's side bar groups and its Work items list read one snapshot of `GET /api/v1/factory/state`, then reread it on each event-stream frame (`src/renderer/cowork/factory/inbox/useFactoryInbox.ts`). Each work item's row carries a progress line: one bar segment per agent of its kind of work, then the current agent and its step, as "Build · Plan". Three segments mean Plan, then Build (Debug for a Debug), then Review; General has Plan and Answer, a PR review has one, and a Fix my PR has one, Review (`src/renderer/cowork/factory/flow.ts`). Each segment reads done, waiting on the user, running, or plain for an idle or not-yet-started agent (`src/renderer/cowork/factory/inbox/progress.ts`). While Build runs parts, the label adds "N of M parts done", or "N failed" while a part has failed. A to-do and a draft show no bar: in Work items, their step column reads "To-do", their kind column their kind of work, and their state column the day each was added, as "added Mon". In the side bar, a to-do's row names the agent its Start starts, such as Plan. While the pointer or keyboard focus is on a list, rows keep their place and the "N updates · show them" line counts the changes that would move or rewrite one. Each held row's progress line still changes in place.

When a memory slot changes outside Cowork, open Memories or the project’s Rules filter to review the change. Every open work item in the project shows the same card. Keep records the edit. Revert restores the previous Cowork version, or the initial snapshot before the first save. A removed file opens the same card, and its Revert writes the file back. Managed slots offer Keep only.

An open User story refreshes when its Library page changes. The Factory Library refreshes an open page after an outside edit. Versions shows the suspected agent when one can be identified. [Library reader and watcher notices](FACTORY-DEV.md#factory-library)

Plan shows the Linear team, priority, and complete ticket draft before creating an issue. Edit the draft on the card, then click **Create the ticket** to publish the text shown. After **Not now**, Build waits for the ticket, and Plan shows the card again when you ask for it. When the ticket can't be created any more, such as after the project's Linear team is removed, Build can start without it. A later change to a linked issue shows only the status, the passage of the description, or the relations it would change. One card for a split's sub-issues opens once a split writes its parts, which no released version does yet. These writes wait for a click in Cowork in both Manual and Auto.

### When macOS notifications are off for Factory

When macOS has notifications turned off for Cowork, the Factory Inbox shows "Your computer shows no notifications from Cowork, so asks reach you only here." with an Open System Settings › Notifications button. Desktop main reads macOS's setting at launch and again each time the main window gains focus (`src/main/factory/notification-wiring.ts`). The read only checks the current setting: it never asks for permission and never posts a notification. A never-prompted install shows no notice, since macOS asks on the first post. A notification that fails later still shows the notice, and one that shows hides it.

The read runs inside desktop main through a small Node addon, `notification-settings.node`, because macOS ties the setting to the app's own bundle. `npm run build` builds the addon on macOS from `scripts/notification-settings.mm` as one universal file (`scripts/build-notification-settings.mjs`), and it ships in `app.asar.unpacked` with the other native modules. A dev run reads the setting of the npm Electron app, not Cowork's, so only a signed package shows Cowork's real setting.

### Factory contract checks

A PR into `factory-m0` runs [Cowork's paired Factory tests](src/shared/factory-contract.test.ts), every Cowork test file that reads `FACTORY_SIDECAR_CHECKOUT`, on what its merge would produce. The job's [script](scripts/factory_paired_contract.py), which cowork-server's job runs too, merges the PR's head with its repository's current `factory-m0`. On the other side, it merges the branch of the same name with that repository's current `factory-m0`, or takes that `factory-m0` alone when there is no such branch. Open both PRs of a paired API change from one branch name, so each tests against the other. Cowork-server's job takes the script from this repository's `factory-m0`, so a change to the script reaches that job only once it merges here. When the other side's branch doesn't merge cleanly with its `factory-m0`, the job tests both branches as pushed and warns, naming the branch and the conflicting files. A pass then doesn't show that the merge works. A case that fails on the merge fails the job. So does a case that skips, except one in `launcher.test.ts` that reads `FACTORY_HOSTED_EXIT_FIXTURE`: no CI job sets it, so that case runs only by hand. When a failing case also fails on the two `factory-m0` tips alone, another pair is half merged or `factory-m0` is already broken on it. The failure then names both tips, shows both messages, and says whether they differ, since a PR can add a difference of its own to the same case. A rerun or a label event merges with `factory-m0` as it is at that run. To run the job's steps locally at given commits, run `python3 scripts/factory_paired_contract.py run --workspace <empty folder> --pr-side cowork --cowork-head <branch or full commit id> --pair-branch <branch> --max-workers 2` from a Cowork checkout, with Node 22 and uv on the path. The script refuses a folder that holds files, unless an earlier run made it. `--cowork-base`, `--server-base` and `--server-head` pin the other commits, `--server-head none` pairs with no branch, and `--only <paired test file>` runs only that file, as a job from before the other paired files did. To run the paired tests on your own two checkouts instead, install Cowork's Node 22 dependencies with `npm ci --ignore-scripts`, run `UV_PROJECT_ENVIRONMENT=.venv-make-test uv sync --locked` in the server checkout with Python 3.12, then run `FACTORY_SIDECAR_CHECKOUT=/absolute/path/to/cowork-server npm test -- $(git grep -l FACTORY_SIDECAR_CHECKOUT -- 'src/*.test.*')` from Cowork. The tests use that environment, so a running `make dev` sidecar keeps its own.

### Loopback authentication

Desktop main passes the selected MindsHub API origin in the sidecar launch. Packaged builds use their baked API host or channel default. For an unpackaged development run, set `MINDS_API_HOST` in the launching shell to select a private gateway. A sidecar that supports this field uses it for account-authenticated inference and derives the publishing destination from it. Older sidecars need an update to enforce the selection.

Labeled desktop previews for PRs into `factory-m0` install cowork-server from `factory-m0` through git. Previews for PRs into `staging` use the staging PyPI release stream. Both use the staging MindsHub API. To package the current Cowork PR against its own deployed MindsHub API, a `pull_request` workflow can call [build-installers.yml](.github/workflows/build-installers.yml) with `build_kind: preview` and `minds_api_url: https://api-pr-cowork-${{ github.event.pull_request.number }}.dev.mindshub.ai`. The build verifies that exact origin against the PR ref before baking it into main and the renderer.

Desktop main makes three values fresh for every launch of the sidecar, each 32 random bytes in hex: the bearer token, the window proof and the app secret. It sets `COWORK_APP_SECRET_STDIN=2` in the sidecar's environment and writes the three as one JSON line to its stdin, `{"app_secret": …, "auth_token": …, "window_proof": …, "stdin_held_open": true, "minds_api_origin": …}`, and keeps stdin open until it stops the sidecar. A sidecar that reads `stdin_held_open` moves the pipe off its stdin before it starts any process and exits when the pipe closes, so it outlives a crashed or force-quit app by seconds at most. Such a sidecar lists `stdin-watch` in its `/health` capabilities. An older sidecar ignores the key and keeps the pipe on its stdin, so main closes the pipe once it answers, and its children never inherit a stdin that does not end. The values live only in desktop main's memory (`src/main/server-auth.ts`, `src/main/app-secret.ts`) and in the sidecar's: nothing writes them to disk or into a process environment, which the agent's code would inherit. cowork-server takes its bearer token from this line alone and removes any `COWORK_AUTH_TOKEN` line from `~/.cowork/.env`. A sidecar whose `/api/v1/health/` does not report `app_secret_protocol: 2` is incompatible, and the start fails, with no legacy fallback. A sidecar that refuses the hand-off exits with one line, `cowork-server: <problem>`, which the start error in the backend help panel repeats. Desktop main never adopts a running sidecar, since only one it spawned in this launch holds this launch's values:

- **Its own sidecar only.** Main records each sidecar it spawns, its process id, command and start time, in `.server_process.<key>.json` in the Cowork home, keyed on the app's userData folder (`src/main/server-record.ts`). Each record is a new `0600` file renamed over its name, a record another account wrote, or a link to one, reads as none, and none is read, written or removed at or below the top of another account's FUSE mount. At the next launch it stops that process and its children (its process group on macOS and Linux, its process tree on Windows), then spawns a fresh one. It stops it only while the record names this build's server command and the process is still the one it spawned: the pid and its recorded start time name one process, also after a version manager's shim `exec`s into the real program, and a record without a start time needs the process to still run the recorded command. A process whose start time or command line can't be read is left running, and its record is kept beside the new one, so the next launch checks it again. The sidecar gets SIGTERM first, and the pipe closes with it, so it drains for 1 s and ends its own children and tasks; what is left of its group goes after it. Main never stops a process it did not start: when anything else holds the sidecar's port at any address, another account's sidecar or a `cowork-server` started from a terminal included, a packaged build leaves it running and starts its own on a free port. A development build fails the start and names the holder instead, since Vite's proxy targets a fixed port. Later starts in the same app process keep the window's port and fail, naming the holder, while another process holds it.
- **Before either secret goes out**, the start checks that the `/health` answer proves this launch's app secret over a fresh challenge, and that the sidecar it spawned is the only process listening on the port (`src/main/server-os.ts`). A sidecar that binds its process id into the proof (`server_pid` and `app_secret_pid_proof`) must be the only listener; an older sidecar's listeners must belong to the process tree main spawned. A lookup that can't answer gets two retries, and the start error names the tool. On macOS, `lsof` run as this user lists no other user's socket, so the start also opens a fresh connection for every request to the port and drops every pooled one before the credentials go out. A start whose spawned process exits fails, whatever still answers the port. The sidecar's `/health` names no owner: the app stamps none, and the empty `OWNER` in the spawn environment outranks an `OWNER` line in a `.env` file.
- **One Cowork per build kind.** A second launch focuses the first window and exits (`app.requestSingleInstanceLock()` in `app.ts`), so it never starts a second sidecar or stops the first one's. A launch while the first one quits relaunches the app once the quit ends. A lock refused because the userData folder isn't writable shows an error naming the folder instead of exiting as if Cowork were open. The lock follows the userData folder, which each build kind has its own of, so a release build and a development build run side by side. Two development checkouts share the userData folder, the Cowork home (`~/.cowork-dev`) and port 26866, so a second one needs its own `COWORK_DEV_HOME`, `COWORK_SERVER_PORT` and `VITE_RENDERER_PORT`. An unpackaged run with `COWORK_DEV_HOME` keeps its userData folder, and so its lock, in `<COWORK_DEV_HOME>/electron` unless `--user-data-dir` names another (`devUserDataDir` in `src/main/cowork-home.ts`). A run with `COWORK_DEV_HOME` set reads `DEV_MODE=live` as unset (see [DEV_MODE](#dev_mode-packaged-app-testing)), so the second checkout loads its dev server with `VITE_DEV=1`, which `npm run dev` sets.

`src/shared/server-launch.ts` holds the flag, the protocol number and the header name, which cowork-server's `cowork/app_secret.py` mirrors.

- **Bearer token**: the session's one `onBeforeSendHeaders` listener (`src/main/server-token-listener.ts`) adds it to every renderer request to the sidecar, except from the document preview frame, a frame inside it, or a request with no frame.
- **Window proof** (`X-Cowork-Window-Proof`): the same listener adds it only to a fetch or XMLHttpRequest from the main window's own top-level frame, and removes it from every other request to the sidecar. A frame inside the window, an image, a navigation, a download, another window and a request with no frame go without it. Desktop main's own requests carry both values through `authHeader()`.
- **App secret** (`X-Cowork-App-Secret`): only desktop main's requests on the routes that hold MCP access tokens carry it, once the sidecar has proved over `/health` that it holds the secret.

The listener and `authHeader()` get the bearer token and the window proof only once the sidecar has proved over `/health` that it holds the app secret, and lose both when it stops or exits on its own. While a start is pending, the listener holds every renderer request to `127.0.0.1:<port>` and lets it go when the start publishes both values, or ends without them (`untilServerStartSettles` in `src/main/server-process.ts`). So no renderer request reaches whatever holds the port during a start, and one the sidecar would refuse for want of a token waits for the token instead. Desktop main's own requests are not held.

When a sidecar that was healthy exits unasked, whatever its exit code, desktop main starts it again. It waits 1, 2, 4, 8, 16, and 30 seconds before restarts 1 to 6. Each restart is a new launch with three new values, and it runs the port-holder checks, the secret proof, and the listener check above. On macOS and Linux the first restart after a crash ends the dead sidecar's process group first. On Windows it can't end the dead launcher's python, which holds the port until it reads its closed stdin, so it waits up to 5 seconds for the port to free. The count runs from the last stop, or from the last time a sidecar stayed up for 2 minutes, and a restart that comes up keeps it. So after six restarts in that span, whether they failed or came up and died again, main starts nothing more until a person starts or restarts the sidecar from Settings > Backend or the offline help. Every stop cancels a pending restart and resets the count. A person's Stop from Settings > Backend or the sidebar also holds the sidecar down against a window's own start, such as the Code view's before its requests, until a person starts it or another start brings it up. The Code view then says that the person stopped the backend. A quit and the end of a Windows session end the restarts, and a later start that comes up arms them again. Windows can't cancel a session end once Electron reports it. A shutdown, restart or sign-out on macOS or Linux, and the quit before an update installs, hold the restarts back for 60 seconds instead, since each can fail to follow: another app can cancel the logout, or the installer can fail. A sidecar that exits unasked during the hold restarts when the hold ends, unless the app's own quit ends the restarts first, and a restart already waiting waits for the hold's end too. When the quit or the shutdown does go ahead, the app's quit ends the restarts inside the hold, so nothing restarts. When an update install fails after its quit began, the app starts the sidecar again if it was running. It also resumes the token refresh, and the record that lets a later crash count as an unexpected close, which the install paused. The app then stops counting itself as quitting, so closing the window hides it again and the next quit asks about running agents. A server update and a MindsHub sign-out count a sidecar waiting for its restart as running: each stops it, which cancels the restart, and starts the sidecar itself. A child that dies during its own start arms no restart, because that start reports its own failure. A restart's started hook registers the hosted agents' tokens again and restores the stopped agents, so Factory agents come back with the sidecar (`scheduleServerRestart` in `src/main/server-process.ts`). Settings > Backend and the offline help show a crashed sidecar's output under its own time while the current log is empty, until a person's next Start.

cowork-server reads its settings from its environment first and from `.env` files second, and the agent's code can write those files. So desktop main and `scripts/start-server.mjs` set four settings in the sidecar's launch environment, after every inherited variable: `COWORK_REQUIRE_AUTH=true`, `COWORK_TENANCY_MODE=local`, `COWORK_TRUST_IDENTITY_HEADERS=false`, and `COWORK_ALLOWED_ORIGINS` as localhost and `127.0.0.1` on the sidecar's port and on the renderer port. `serverSecuritySwitches` in `src/shared/server-launch.ts` builds them, and the script keeps a copy that a test holds equal. A line in `.env` can't change them for a sidecar the app starts. A server started any other way reads them as before, from its environment and then `.env`.

The Claude Code terminal runs with this app's environment minus `COWORK_*` and `MINDSHUB_*`. It also drops what a parent Claude Code session sets on the processes it starts, so a dev who runs this app from inside one doesn't make the terminal a child session: `CLAUDECODE`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_CHILD_SESSION`, `CLAUDE_CODE_SESSION_ATTENDED`, `CLAUDE_PID`, `CLAUDE_EFFORT`, `AI_AGENT` and `TRACEPARENT`, which it sets on its tools and hooks, and `CLAUDE_CODE_CHROME_MCP_ORG_DENIED`, which it sets on its MCP servers. It drops `CLAUDE_CODE_ENTRYPOINT`, which an IDE extension, the desktop app or the Agent SDK sets on the `claude` it starts, and `CLAUDE_CODE_SSE_PORT`, which an IDE's terminal sets. It drops every `*_FILE_DESCRIPTOR` name, such as `CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR`, since the relaunched `claude` inherits no such descriptor. It drops `CLAUDE_CODE_SANDBOXED`, `CLAUDE_CODE_SESSION_KIND` and `CLAUDE_BG_WORKSPACE_TRUSTED`, which skip the trust prompt. Every other `CLAUDE_CODE_*` name is the user's own setting and reaches the terminal, such as `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS` or `CLAUDE_CODE_MAX_OUTPUT_TOKENS`. A user's own `CLAUDE_CODE_SKIP_PROMPT_HISTORY` reaches it too, so transcript saving stays off for that user, and each relaunch then starts a new conversation. The git calls in a task's repository run with this app's environment minus `COWORK_*` and `MINDSHUB_*` only. Desktop main sets no `OPENAI_*` or `ANTHROPIC_*` variable, so the user's own values, such as a provider key or a gateway URL, reach both. On Windows, where variable names ignore case, these names match in any case (`src/main/agent-env.ts`).

### Saved Claude Code tasks

New tasks can't pick Claude Code. A task saved with the `claude-code` harness opens to an embedded terminal that starts nothing until the user picks "Relaunch on your own sign-in" (`src/renderer/cowork/components/CodingTerminal.jsx`). The relaunch runs the user's own `claude` on their own sign-in and config folder (`src/main/coding-terminal.ts`):

- Cowork sets no credential, base URL or model alias for it, and accepts no trust prompt. It keeps the user's own `CLAUDE_CONFIG_DIR`, except one that points inside the project, such as the `<project>/.claude-mindshub/config` folder earlier builds used, whose `.claude.json` already trusts every saved task.
- A resume of a transcript that MindsHub's models wrote needs Claude Code 2.1.282 or later. Before 2.1.119, interactive `--resume` reads a transcript's path as a session name. Up to 2.1.281, Claude Code sends the search results and citations MindsHub made up as saved, and some older versions, such as 2.1.119, also send thinking blocks whose signatures Anthropic can't verify: an empty one, another provider's or an altered one. Anthropic then refuses the whole request. 2.1.282 and later leave such blocks out, or send the request again without them after the refusal. An older `claude` still resumes a transcript in the user's own config folder, with `claude --resume <session id>`, since it looks a session id up in that folder. When the relaunch would resume any other transcript on an older `claude`, it starts, records and copies nothing, and the task view names the installed version and the one to update to. A new session starts on any version. Cowork reads the version on the same `PATH` it finds and launches `claude` on (`src/main/coding-mode.ts`).
- It runs in the task's worktree under `<project>/.claude-mindshub/tasks/<taskId>/` when an earlier build made one, and in the project folder otherwise. It never creates a worktree, a branch, a repository or a `.gitignore` entry, and it refuses a path under `.claude-mindshub` that goes through a link (`src/main/coding-workspace.ts`).
- The first relaunch resumes the newest transcript in the task's own folder of `<project>/.claude-mindshub/config/projects/`, with `claude --resume <path> --model <model>`. A transcript in that legacy folder or in `<cowork home>/claude-mindshub-config` names a MindsHub model, so its resume passes the model the user's own Claude Code would pick in the task's folder: `ANTHROPIC_MODEL` in the `env` of the highest settings scope that sets it, then `ANTHROPIC_MODEL` in the environment, then `model` from the highest scope that sets it, or `default`, the account's default, when none names one. The scopes, highest first, are the managed settings with their `managed-settings.d` drop-ins, then `.claude/settings.local.json` and `.claude/settings.json` in the task's folder, then the user's own `settings.json`. The repository writes the task folder's two files, so a value there counts only when it looks like a model id. Cowork only reads these files. A resume from the user's own config folder passes no `--model`. A new session gets an id Cowork picks, through `--session-id`. Cowork records each task's last five session ids, newest first, in `claude-code-sessions.json` in the account's data folder. Every later relaunch resumes the newest transcript of those sessions from any of three config folders: the legacy folder, `<cowork home>/claude-mindshub-config`, or the user's own (`src/main/coding-resume.ts`). A session with a repaired copy, described below, resumes the copy instead, on the first relaunch as on every later one. A notice in the task view says whether the relaunch resumed the saved conversation or started a new one.
- MindsHub saved each tool call's id as the provider sent it, and two kinds break a resume on Anthropic's API. An id outside `^[a-zA-Z0-9_-]+$`, such as a Gemini model's `gsig.<hex>.<signature>` or Kimi's `functions.Bash:0`, makes Anthropic refuse the whole request, on every turn and every relaunch. An id that an earlier call already holds makes Claude Code drop the later call and its result without an error. So before it resumes a transcript from the legacy folder or the MindsHub-backed mode's folder, Cowork reads it, and when it holds either kind, writes a repaired copy to `claude-code/projects/<folder>/<session id>.jsonl` in the account's data folder and resumes the copy (`src/main/coding-transcript-repair.ts`). The copy gives each such call a new, unique, valid id and gives each result the id of the call it answers. Only the conversation's own lines count: Claude Code 2.1.322 and later also save the requests they sent, as `api-request-blob` lines that repeat a request's calls and results, and leave those lines out of every later request. The copy keeps every other line as written, along with the session id, so Claude Code writes the new turns into it. Cowork never changes the transcript itself, the project or the user's Claude config. A transcript in the user's own config folder holds only Anthropic's ids, so Cowork never reads or copies it. A copy whose session the record drops is removed at once, since no relaunch looks that session up again.
- Deleting the task asks first. The prompt names the worktree folder and its `claude/<taskId>` branch, the worktree's uncommitted changes and ignored files, and the commits that no other local or remote-tracking branch holds. When one delete takes several tasks, the other tasks' branches don't count as holding a commit, so each prompt names the commits that only the selection holds. The worktree and branch go only after the server deletes the conversation. Then desktop main stops the task's `claude` and waits for `claude` itself to exit, since Claude Code runs its SessionEnd hooks as it exits and they can still write into the worktree. A SessionEnd hook's own timeout can raise Claude Code's budget for those hooks to 60 seconds, and Claude Code forces its own exit 5 seconds after the budget, so desktop main waits 65 seconds, or the launch's `CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS` plus 5 seconds when that is longer. When `claude` still runs after that, Cowork keeps the worktree and branch. When the prompt's own check worked, desktop main checks the worktree again. When that second check fails, or finds work the prompt didn't name, Cowork keeps the worktree and branch and says why. When the user deleted under a failed check, which named no commit, the worktree goes and the branch stays if it holds a commit that no other branch holds. Removals in one repository run one at a time, including those of two projects in one repository, such as a nested folder or a linked worktree, since their tasks' branches are the same branches (`removeCodingTask` in `src/main/coding-terminal.ts`). The removal also deletes the folder of repaired copies named for the task's worktree, the copies of the sessions Cowork's record names for the task, and that record. When the record can't be read, the record stays, and so do the copies of a task that ran in the project folder; the log says so. A relaunch that a delete stops while it writes a copy stops within one read block and removes what it wrote.

---

## IPC Reference

The main channels, most of them defined in `src/shared/ipc-channels.ts`:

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
| `server:get-info`                                   | invoke    | The sidecar's state (`running`, `starting`, `restarting`, `stopping`), port, and origin |
| `server:start`                                      | invoke    | Start the sidecar (`startServerForWindow` in `src/main/server-process.ts`). A person's Start passes `{ byPerson: true }`, which resets the restart count and ends the person's Stop. Without it, as from the Code view, main starts nothing while a person's Stop holds the sidecar down and answers `stoppedByPerson: true`, waits for a pending restart, and starts nothing once the restarts gave up or a stop ended the restart it waited for |
| `server:stop`                                       | invoke    | A person's Stop (`stopServerForPerson`): stops the sidecar and holds it down against a window's own start until a person starts it, or another start brings it up |
| `server:state`                                      | send      | The same four state fields, sent to every window on each change, a crash and a restart included |
| `server:update-status`                              | send      | Server OTA update progress (PyPI check)   |
| `server:data-store-start-fresh`                     | invoke    | After the sidecar would not open its local data store: rename the store's files aside, then start the sidecar. Answers `{ ok: true, setAside }` or `{ ok: false, reason }` |
| `server:data-store-upgrade`                         | invoke    | After the sidecar stopped on a data store with no version record: start it once so that it upgrades the store in place. Answers like `server:start` |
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
| `app:quit`                                          | invoke    | Quit the app, as its menu does            |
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
  over-the-air update and its rollback, the sidebar's stop/start, the automatic
  restart after it exits unasked, and the installer's first start on a fresh
  machine. Wiring the push into each of those is how one gets missed, so it
  hangs off the single function they all call. `src/main/app.ts` registers
  `handOffMindsCredentialToStartedSidecar` with `setServerStartedHook`, and
  `startServer` awaits it after every successful start
  (`src/main/server-process.ts`). An automatic restart is an ordinary start, so
  it runs the hook too, which also hands over the in-app browser's key, the MCP
  connections, and the Factory tokens. It also resumes the refresh loops of the
  OAuth connections on the store the sidecar serves, once per sidecar run
  (`src/main/oauth-refresh-resume.ts`). Each loop hands its tokens only to the
  store it started on, and stops once the sidecar serves another store, since
  that store may hold another account's connection under the same name. The renderer reads the sidecar as
  running only once the hook has run, and shows a start until then. That hook
  also releases the wake barrier below, because a sidecar restarting
  mid-hand-over is exactly when a turn is parked waiting for one. It is awaited
  rather than fired off, because callers read `/health` as soon as `startServer` resolves. Sign-in and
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

- **Who may pick Everyone at ‹org›:** `canShareSkillsOrg` (`skills.share_org`) for a skill, `canShareArtifactsOrg` (`artifacts.share_org`) for an artifact. Without it the card is grayed with "Only admins can share with everyone in the organization" for a skill. Every built-in MindsHub role holds `artifacts.share_org`, so for an artifact only a custom role that withholds it grays the card, with "Your role can't share with everyone in the organization". MindsHub refuses an artifact save that newly sets everyone without `artifacts.share_org`, whichever client sends it. cowork-server answers that refusal with 403 `{"detail": "<the reason>", "code": "share_org_required"}` on `PUT .../access`, `POST /publish`, and `POST /publish/update`, and `PUT .../access` answers its own check of the same that way, before anything publishes. The app shows the reason once, as it is, with no "Sharing failed:" or "Update failed:" in front and no Try again, since asking again gets the same answer: under the Share panel's choices, and in a toast on the Artifacts page, whose card keeps its state (`publishRefusalMessage` in `components/artifact/publish/publishErrors.js`; the code is `SHARE_ORG_REQUIRED_CODE` in `lib/sharingContract.ts`).
- **When MindsHub couldn't be asked:** `permissionsKnown: false` means the `can…` flags say nothing, so a locked control reads "Couldn't reach MindsHub" instead of a permission lock, and the artifact Share panel and the Skills page offer Retry. `teamsKnown: false` means skills shared with the caller's teams are left out of the list; the Skills page says so, with Retry. Such an answer is never cached.
- **Always on:** a skill shared with everyone or with a team can be part of every task for everyone it reaches. The switch on a skill shared with everyone needs `canShareSkillsOrg`; on a team skill it needs edit rights (its owner, a member of one of its teams, or an admin). People named one by one always use a skill on demand.
- **Waiting on reads:** the artifact Share panel waits for the capabilities read and, in MindsHub mode, for the access route. An artifact card there doesn't say who a restricted artifact reaches: cowork-server answers its `orgAllowed`, `ownerOnly`, `allowedTeamIds`, and `allowedUserIds` as null, and `lib/sharingContract.ts`'s `readArtifactAudience` reads a null as unknown, never as an empty audience or "Only me". A failed read, or an access answer with nulls, offers Retry and saves nothing. Until the access route answers, the Share button and the panel title read "Share", never "Shared", a draft seeded from the card picks nothing and can't be saved, and the Artifacts list says "Restricted. Open Share to see who can open the link." The Skills page waits for the capabilities read too, and a failed read shows "Couldn't load the sharing settings." with Retry instead of the list.
- **The people directory:** `GET /api/v1/hub/people/` lists the org's members, the caller left out, up to MindsHub's cap; `truncated: true` says there are more. `?ids=` names stored people and `?emails=` finds members past the cap. Typing filters the loaded list and asks nothing. An address the list has is that person. One a list over a minute old, or a capped one, doesn't have reads "Add …", with no claim about the org. Adding it (Enter, Tab, a comma, or a click) holds it as "Checking…" while the app reads the whole list again (`GET /hub/people/`, for a list over a minute old) or asks MindsHub about the address (`?emails=`, past a capped list's end, also once a list read again comes back capped). Then it is added as that member, added as an outside email ("Outside ‹org›"), or reported "Not added: … (not in ‹org›)" where only people in the org may be named; a check that gets no answer leaves it in the input with its reason, and Enter checks again. Only an address a list under a minute old answers for (the list is complete, or MindsHub has answered for that address) reads "Invite … (outside ‹org›)" or "Only people in ‹org›" while it is typed. Addresses are checked with `lib/emailAddress.js`, the rule MindsHub's lookup applies; one cowork-server still refuses (400 `invalid_email`) is reported as not an email, and the rest of its batch is asked again. A stored id cowork-server refuses as no UUID (400 `invalid_id`) reads as an Unknown person and is never asked about again; the rest of its batch is asked again.
- **When MindsHub says no:** a people or teams read that MindsHub refused (403 or 400 `mindshub_refused`) or throttled (429 `mindshub_throttled`) says so in its own words, never as an outage. A refusal reads "MindsHub refused to list your organization's people" (the directory), "MindsHub refused to name some people." (stored people) or "MindsHub refused to list your teams.", with no Retry, since asking again gets the same answer; the next open asks again. A throttle reads "MindsHub is limiting requests. Try again in a minute.", with Retry where the field has one, and nothing asks again on a timer. An outage keeps its "Couldn't load …" line, and Retry where the field has one. `lib/sharingContract.ts`'s `readMindsHubFailure` reads the code, and `lib/orgSharing.js`'s `mindsHubFailureText` picks the line.
- **The organization's name:** "Everyone at ‹org›" reads the organization's name from the same two places as the account menu (`useSharingOrgName`, `sharingOrgName` in `lib/orgSharing.js`). The app's own organization list (`useMindsOrgs`' active organization) gives its display name. The browser reads that list only where `GET /api/v1/capabilities/organization-switch` answers enabled (`COWORK_ORGANIZATION_SWITCH_ENABLED`). Without the list, the access token's `activate_organization` claim gives the organization's Keycloak name, which can differ from its display name: it can be a slug, and for an organization MindsHub's staff created it is an id, `staff-org-<uuid>`. With no name known, it reads "Everyone in the organization": MindsHub UI off, the token not read yet, a personal organization (one named `personal_<the viewer's id>`), or a claim that names the organization only by an id: `staff-org-<uuid>`, or `personal_<uuid>` for someone else's personal organization. So where switching is off, the label of such an organization stays generic.

Which file owns what, under `src/renderer/cowork/`:

| File | Owns |
|---|---|
| `lib/sharingContract.ts` | The wire field names, one reader per answer field and one builder per request body, `LOAD_STATUS`, the bounds the app mirrors, and the refusal and lookup codes |
| `lib/orgSharing.js` | What the capabilities allow (`isOrgSharingOn`, `orgShareLockReason`, `skillAlwaysOnLock`), the audience choices and their copy (`AUDIENCE_CHOICE`, "Only me", "Specific teams and people"), the default team, and the Share or Shared state |
| `hooks/useOrgSharing.js` | The reads, once per organization: `useSharingCapabilities`, `useMindsHubTeams`, `useKnownPeople`, `useOrgDirectory`, and the organization's name (`useSharingOrgName`) |
| `api.js` | `fetchSkillSharingCapabilities`, `setSkillAccess`, `fetchMindsHubTeams`, `fetchMindsHubDirectory`, `fetchMindsHubPeopleByIds`, `fetchMindsHubPeopleByEmails` |
| `components/AudiencePanel.jsx`, `AudienceOption.jsx` | The cards both panels use (`onlyMeOption`, `everyoneOption`, `specificOption`) |
| `components/RecipientField.jsx`, `hooks/useRecipientTokens.js` | The teams, people and emails picker, and how a typed or pasted address resolves |
| `components/RecipientRows.jsx` | The read-only rows of who something is shared with |
| `components/LoadStatus.tsx` | Loading, a failed read, and the Retry notices |
| `components/SkillAudienceFields.jsx`, `SkillShareMenu.jsx`, `SkillModal.jsx`, `SkillDetail.jsx`, `views/SkillsView.jsx`, `views/useSkillSharing.js` | Skills |
| `components/artifact/publish/AccessChooser.jsx`, `PublishMenu.jsx`, `useArtifactShareState.js`, `usePublish.js`, `publishErrors.js`, `components/artifacts/ArtifactStatus.jsx` | Artifacts |

### Sharing wire names

Requests take snake_case and answers come back camelCase only; `lib/sharingContract.ts` reads no other spelling.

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
`isModelLocked` (`lib/modelCatalog.ts`) is the single definition both pickers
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
"Add credits" button. `unavailableModelFields` in `lib/modelCatalog.ts` builds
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

`deriveComposerWarning` in `lib/usageWarnings.ts` turns that read into at most one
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
row. Factory's side bar draws neither, since the gauge reads the Cowork chat's
usage, not what Factory's agents spend. Each shows a share left and, once a limit
is at 20% or less, when more is available. The limits refresh continuously (usage
stops counting 5 hours or 7 days after it happens), so the time is when room
starts to come back, never a full refill. While the balance pays for the next task
(a model the allowance does not cover, a used-up limit the balance carries on
past, or an account with no allowance), the ring carries a "$" badge, or shows a
coin alone when there are no limits to draw. Colour means the next task is likely
to stop, as the banners do: amber at 20% or less and red at 10% or less only when
nothing would take over. Either gauge opens a panel with what pays, the limits,
the balance, the plan offer for a personal organization's owner, and Manage usage,
which opens Settings > Usage. The pick the gauge reads is App's
`currentTaskModel`, passed through `HubUsageContext` as `model` and
`coveredByTier`. Free's two windows come from auth's `plan.windows`; an older auth
sends none and the gauge shows Free's one figure. `usage_panel_opened` and
`usage_panel_action` count opens and actions. Open `/usage-gauge-fixture.html`
under `npm run dev:renderer` for every state, with `?theme=dark` for the dark
pass.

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

A task that stops on a billing limit gets a card in its timeline, and the card names the limit that fired. The drained-wallet card (`token_limit`) reads the same usage view through `freeAllowanceState` in `lib/usageWarnings.ts`, and stops speaking from it once that view shows a wallet that can pay (a balance `isBalanceEmpty` does not flag): the card stays in the task, and the view describes the account as it is now. A view with no balance, which cowork-server sends when its wallet read fails, leaves the stop standing. With free allowance left, it says the priced model is what stopped and offers Switch to MindsHub Air. On Plus or Pro, the view's allowance figure is the plan's windows rather than a free allowance, so the card reads the windows instead (`airRoom`): while none is used up, it offers the same switch and says the plan's allowance still covers MindsHub Air. With the allowance spent, it names both resources and the reset time, in the sentence the spent-allowance card uses for the same state (`allowanceStopCopy`). It keeps the fixed balance copy, with Add funds only, when the view gives it nothing to go on (usage unreachable, no grant, an uncapped grant, no usable time, or a Plus or Pro plan with a window used up), when there is no Switch to offer (the task already runs on MindsHub Air, Air is not offered or is locked, or there is no message to resend), and when the wallet can pay again, as it can after a top up. The spent-allowance card (`included_allowance_exhausted`) names the reset time the gate sent on the failure, on a desktop or a hosted turn. When the failure carries none, as a hosted turn from an older cowork-server does, the card takes the reset time from the usage view. With no usable time from either, it offers funds alone and promises no reset. For an org with no free grant (the usage view's `freeTokens.limit` is 0, which cowork-server sends when MindsHub reports `free_grant_eligible: false`), `freeAllowanceState` answers `no_grant` and the card shows the console's no-grant sentence (`NO_FREE_GRANT_SENTENCE`) with no reset time, whatever time the gate sent. `free_serving_paused` has its own card: MindsHub's daily spend fuse has paused free serving for every org that cannot pay, which is not the user's allowance, so the card says so and names when it lifts, from the reset time on the failure. Without one, as on a hosted turn from an older cowork-server, it says the pause lasts until the daily budget resets. `model_restricted` is not a billing stop but shares the page: an org admin's model rule refused the model, so the card names the model and an admin, and offers Open Settings only. `budget_exceeded` has its own card: a hard-capped spending budget is used up, which credits do not lift, so the card never asks for funds. Its title names the budget's scope (organization, workspace or API key) from the failure's `budget_scope`, and is neutral when that is missing or unknown. It offers View budgets (the console's Budgets tab, recorded as `billing_opened` with trigger `budget_exceeded`), and Switch to MindsHub Air while the usage view shows the free allowance has room or, on Plus or Pro, no plan window used up. While it offers that switch, its sentence names the allowance Air runs on.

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

To see every mark without running such a turn, open `/figure-sources-fixture.html` under the same dev server; `?theme=dark` and the per-case `id`s work the same way. `npx playwright test --config e2e/config/playwright.figure-sources.config.ts` checks on that page that a figure's popover stays on screen on 375x667 and 320x568 phones and at 200% zoom.

---

## The shared browser

The agent and the person share one browser beside the chat. On the web, the browser router serves it under `/browser` on the app's own origin.

- Settings > Agent shows a "Shared browser" group when `GET /browse/status` answers `available: true`. On the web that means a browser router is configured and the person's account may use it. On the desktop it means the app's own browser has registered with the local server. An answered `unavailable` shows no group. Settings and the + menu read the status the same way (`lib/browseStatus.js`): a server with no such route (a 404) predates the browser and counts as an answered `unavailable`, and a read with no answer in 20 s has failed. The renderer sends this call no MindsHub credential header. Settings asks again when the window gets focus, when the tab shows again, and on the desktop when main sends `browser:registered`. As in the + menu, a focus or a visible tab while a read is still out waits for that read, so its 20 s limit still passes.
- An account the browser isn't enabled for gets `available: false` with `status: "not_entitled"`, and the group shows one line: "Not available for your account." An organization whose admin turned the browser off gets `status: "organization_off"`, and the line reads "Your organization turned off the browser." Either way the group still offers Sign out of all sites. When the status call fails before any answer came, on the web or a desktop that hosts the in-app browser, the group says "Couldn't confirm the browser right now. Try again in a moment." with a Retry button, and keeps the switch and Sign out of all sites, which need no answer. A call that fails after an answer keeps that answer.
- The group holds one switch, off by default until the person turns it on. Each task can still switch the browser off from the composer's + menu, whose tooltip names the agent the person set. The + menu shows that switch while `/browse/status` last answered `available: true` (`hooks/useBrowseAvailable.js`, joined in `lib/browserSwitch.ts`), so a self-hosted stack, which offers no browser, shows none. The hook reads the status as Settings does (`lib/browseStatus.js`), so a 404 counts as an answered `unavailable` and a read with no answer in 20 s has failed. The hook asks again on focus, when the tab shows again, on the desktop when main sends `browser:registered`, and after a failed read, at 5 s, 15 s and then every 60 s. A failed read keeps the last answer. If a read fails before any answer has come, the switch shows while Settings has the browser on. A task's pane and the web warm-up follow the same answer. A switch that hides keeps the person's Off, so a task started from Home still starts with its browser off. Switching a task's browser off mid-turn leaves the running turn's pane open until that turn ends.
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
- The pane takes a grid column from 1160 px up and floats over the chat below that width. `BROWSER_PANE_INLINE_MIN` in `src/renderer/cowork/lib/breakpoints.ts` holds the edge for both `useBreakpoint` and `browser-panel.css`.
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
- **The pane** (`LocalBrowserStage.jsx`) mounts no frame. It shows the task once when it opens, reports its stage's bounds as they change, and main places the task's tab there. The native view draws above the page, so the pane parks it off screen while anything draws over it (`lib/nativeOverlay.ts`, raised by `Modal`, `OutsidePressLayer`, `Select` and `Combobox` while open, a shown toast, the floating rail drawer, the narrow sidebar popout and the update curtain) or the sign-in form shows. Main also parks it for any stage under 200 px in either direction after the UI zoom, Code mode's hidden panel included, so the page never draws outside its stage. Only main knows the UI zoom, so main answers each show and each new set of bounds with whether it draws there. A stage too small to draw in, in a short window or a zoomed UI, says "Make the window bigger to see the page", during a take over too. Only the answer to the latest bounds counts, so a task that opens again, or the next task, waits for main's answer to its own show. The line never shows while an overlay is open or the sign-in form shows, since those are why nothing draws then. Parked or not, the task stays the one the pane shows until the pane closes or the task changes, so idle close and the live-task cap still spare it. Its header has back, forward, reload, Take over and Done. While the person holds the browser, the hint names where the page is before the agent's reason: an http(s) page's host ("Your turn on example.com: …"), else its scheme and path with no query or fragment ("about:blank"), and never the page's title, so a lookalike page can't pass its words off as the app's. A download waiting for Save gets its own wrapping row, so Save and Don't save stay in the narrowest pane. Every IPC handler answers only the app's own main frame.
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
  │   (DEV_MODE=live loads the Vite dev server in an unpackaged run only, and
  │   a run with COWORK_DEV_HOME set reads it as unset; VITE_DEV=1, as
  │   npm run dev sets it, still loads the dev server there)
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

A PR that changes anything under [`.github/`](.github/) needs an approval from `@mindsdb/infrastructure`. An organization ruleset requires it on `staging` and `main`.

For hotfixes or out-of-band releases, coordinate with `@mindsdb/infrastructure` to bypass the tag ruleset. The prod upload job still verifies `package.json` version matches the release tag.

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
- **Launch switches.** A packaged build exits at start, before any window exists, when its command line carries a switch that hands it or its traffic to whoever started it. The list is `DENIED_LAUNCH_SWITCHES` in `src/main/launch-guard.ts`. It holds `--remote-debugging-port` and `--remote-debugging-pipe`, the switches that start a caller-chosen program in place of a child process, and the switches that expose the app's HTTPS traffic. It also holds `--host-rules` and `--host-resolver-rules`, which redirect the app's requests, `--disable-web-security`, which turns off the same-origin policy, and `--js-flags`, which passes the caller's flags to V8. The tracing switches `--trace-startup`, `--trace-config-file`, `--trace-perfetto-config`, `--trace-perfetto-config-file`, `--enable-tracing`, `--trace-to-console` and `--enable-background-tracing` are on the list too: with the `netlog` category, a trace writes the app's request headers, tokens included, to a file or the console the caller names. For the same reason, the build refuses an `--enable-features` value that names `EnablePerfettoSystemTracing` (`DENIED_LAUNCH_FEATURES`), which hands a trace to a system tracing service; other features stay allowed. The build also refuses a `--proxy-bypass-list` that removes Chromium's loopback exemption (`<-loopback>`): the local server speaks plain HTTP on loopback, so a proxy would read its traffic. Other proxy switches and bypass lists stay allowed. It also refuses `NODE_USE_ENV_PROXY=1`: Node reads it before the main script runs, and with `HTTP_PROXY` it would send main's own requests to the local server through that proxy. A refused launch writes its reason line and a diagnostic line to stderr, appends the diagnostic to `launch-guard.log` in Electron's logs folder (`app.getPath('logs')`, read before the app sets its name: `~/Library/Logs/<package name>` on macOS), and exits with status 1. For a prod build, that is the folder Help → "Reveal Logs in Finder" opens ("Show Logs in Explorer" on Windows, "Show Logs in File Manager" on Linux). A staging or preview build's Help item opens the `logs` folder under its own Cowork home instead, so look for `launch-guard.log` in Electron's logs folder. The same `<-loopback>` rule can also arrive through an operating system proxy setting or a proxy environment variable, and either can change while the app runs. So the main window's token listener asks the session how it routes each request to the local server, as its last check before it adds the bearer token and the window proof, after any wait for a server start (`src/main/loopback-proxy.ts`). When the route is anything but `DIRECT`, the listener cancels the request and logs the `ERROR` diagnostic `launch_guard_refused_loopback_proxied`, once per session. An ordinary manual or PAC proxy keeps loopback `DIRECT`, and the window's own `file://` load never waits on a proxy lookup. At start, the build also deletes `SSLKEYLOGFILE` and `NODE_TLS_REJECT_UNAUTHORIZED` from its environment. It removes `PYTHONPATH`, `PYTHONHOME`, and `PYTHONPLATLIBDIR` before Python can use them to locate modules. It deletes the development overrides that choose the local server, what gets installed and where tokens go as well (`UV_TOOL_DIR`, `UV_TOOL_BIN_DIR`, `COWORK_SERVER_DIR`, `COWORK_SERVER_PACKAGE`, `ANTON_PACKAGE`, `COWORK_SERVER_REF`, `ANTON_REF`, `COWORK_SERVER_CHANNEL`, `COWORK_SERVER_MIN_VERSION`, `MINDS_API_HOST`, `AUTH_SERVICE_BASE_URL`, `COWORK_TURN_AUTH_INTERNAL_BASE_URL`, `ENV`, `POD_NAMESPACE`, `NAMESPACE` and `ANTON_DEVTOOLS`), so it uses the values baked in at build time or the local server's own defaults. `AUTH_SERVICE_BASE_URL`, `COWORK_TURN_AUTH_INTERNAL_BASE_URL`, `ENV`, `POD_NAMESPACE` and `NAMESPACE` choose the host that receives the user's MindsHub credential from the local server. The local server's settings read the two auth-base names in any letter case, because they fold names with Python's `str.lower()`. On Windows Python's `os.environ` also upper-cases every name it stores, so there `ENV`, the namespace names and every other listed name match any spelling that upper-cases to them, such as one with a dotless i, a long s, `ß` or a ligature. So the build deletes every spelling whose upper-cased, then lower-cased form is a listed name, such as `auth_service_base_url` or `AUTH_SERVıCE_BASE_URL`. Without an inherited `ENV`, the server gets the `ENV` of the build's own channel. The processes the server starts, the agent's commands included, inherit its environment, so they never get an inherited value of these names, only the ones the build sets, such as its channel's `ENV`. The build deletes them from the app's own environment, so every process the app starts goes without them too: Code mode terminals, git and the other tools the app runs never see an `ENV` or a namespace the app inherited. The build also deletes the names that decide what the local server's TLS trusts and checks: the CA names (`SSL_CERT_FILE`, `SSL_CERT_DIR`, `REQUESTS_CA_BUNDLE` and `CURL_CA_BUNDLE`), `ANTON_MINDS_SSL_VERIFY`, which turns off the check on the server's calls to the MindsHub publisher, and `OPENSSL_CONF` and `OPENSSL_MODULES`, which make the server's OpenSSL load a config and modules of the caller's choosing. It deletes `ANTON_PUBLISH_URL` too, which picks the host that receives the saved MindsHub key when the server publishes without the app's sign-in. Agent code runs as the person and can set the environment the app's next launch inherits, with `launchctl setenv` on macOS or `setx` on Windows, so with a root of its own and a proxy it would read every call that carries the user's credential. The local server trusts the operating system's root store instead, and the build tells uv to use that store too: on a network that inspects TLS, the network's root goes in the system store, where IT usually installs it. The proxy names (`HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` and `NO_PROXY`) stay, because a network can need a proxy to reach MindsHub at all, and without a root of the caller's a proxy carries only encrypted traffic. Code mode terminals and the agent's commands go without an inherited CA name too: pip, uv and the Node programs the server starts trust the system store, and a tool that trusts only its own bundle, such as Python's `requests`, no longer gets one from the app. A developer sets these overrides only for `npm run dev`, which keeps them. `SCRUBBED_LAUNCH_ENV` in `src/main/launch-guard.ts` holds the list. The only exception to the refusals and to the route check is a run whose Node inspector is active, which only a copy with the inspector fuse turned back on can reach. To debug, use `npm run dev` or `npm run dev:debug`.
- **HTML lint mode.** anton checks generated pages by running this binary with `ANTON_HTML_LINT_TARGET`. The app runs its own lint runner (`src/main/html-lint-runner.ts`) and ignores `ANTON_HTML_LINT_RUNNER`. The lint window serves a file target from its own folder through a lint-only scheme, so module scripts and `fetch` of sibling files work as they do in the app's viewer. The folder sits under `cowork-lint://artifact/page/`, not at the origin root, so a root-absolute reference such as `/app.js` fails the lint as it fails in the viewer. An unpackaged run is a bare Electron, so the app names its own entry point to the server in `ANTON_HTML_LINT_APP`. A packaged build sets that name empty, so an inherited value never reaches the signed binary's command line.
- **Certificates.** With the `nodeOptions` fuse off, Electron removes `NODE_EXTRA_CA_CERTS` from the environment. Desktop main's own Node HTTPS clients trust the operating system's root store, and the Node programs the server starts get `NODE_USE_SYSTEM_CA=1`, so a corporate root installed in the system store keeps working for them. The Python server trusts the system store too (`truststore`, at `cowork-server`'s start), and a packaged build sets `UV_TLS_CA_STORE=system` for uv. It also sets `UV_SYSTEM_CERTS=1` and `UV_NATIVE_TLS=1` for older uv installations. This allows uv to verify server and package downloads using the organization's roots. The separate Python installer downloads release metadata and wheels before the server starts. On packaged macOS builds, the app supplies that installer with the system roots and the public roots bundled with Electron. A packaged build deletes `SSL_CERT_FILE`, `SSL_CERT_DIR`, `REQUESTS_CA_BUNDLE` and `CURL_CA_BUNDLE` at start (see Launch switches), so a root reaches it only through the system store. An unpackaged run keeps them, and the server honors them as well as the store; on Linux, `SSL_CERT_FILE` and `SSL_CERT_DIR` also replace the paths Node reads the system store from there. The server sends its HTTPS through an `HTTPS_PROXY` the app inherits, in either kind of run.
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

### Unit tests

`npm test` runs the Vitest suite in one run, and `npm run test:coverage` adds coverage. CI splits the same suite into five shards. Each `unit-shard` job runs `npm run test:shard -- --shard=<n>/5` with one worker fewer than its runner's cores, Vitest's default, and writes a blob report that holds the shard's results and its raw V8 coverage. The `test` job then checks that every test file `vitest list` names ran in exactly one shard, once per project. It runs `npm run test:merge`, which merges the shards' results into one JUnit report and converts their coverage as a single run would, so the thresholds in `vitest.config.ts` judge the whole suite. The `typecheck` job runs the typecheck and the script checks once for all shards. Each shard restores Vitest's results cache, so the files that took longest last time start first.

[`tests/shard-sequencer.mjs`](tests/shard-sequencer.mjs) splits the files by the seconds in [`tests/unit-durations.json`](tests/unit-durations.json), longest first, onto the shard with the least time so far. A file with no recorded time counts as a median file, so a new test file runs without a refresh. Refresh the times when one shard runs much longer than the others, for example after a long test file lands. Download the `unit-test-results` artifact, the merged JUnit report, from a few recent green runs, and pass the reports to the refresher:

```sh
gh run download <run-id> -R mindsdb/cowork -n unit-test-results -D unit-times/<run-id>
npm run test:durations -- unit-times/*/vitest-results.xml
```

It keeps the median time of each file that still exists. Commit the rewritten `tests/unit-durations.json`.

A shard hands on raw V8 counts rather than an Istanbul map, because merging the shards' maps loses covered places that one run reports. [`tests/shard-coverage.mjs`](tests/shard-coverage.mjs) explains why. To check a merged result against one run at the same commit, compare the two `coverage/coverage-final.json` files place by place, and the two JUnit reports case by case:

```sh
node scripts/coverage-parity.mjs <one-run>/coverage-final.json <merged>/coverage-final.json
node scripts/unit-shards.mjs compare-junit <one-run>/vitest-results.xml <merged>/vitest-results.xml
```

A few tests cover slightly different code from one run to the next, so two single runs can differ by a handful of places too. To run shards locally:

```sh
npm run test:shard -- --shard=1/2 --reporter=blob --outputFile.blob=unit-shard/blob/blob-1.json
npm run test:shard -- --shard=2/2 --reporter=blob --outputFile.blob=unit-shard/blob/blob-2.json
npm run test:merge
```

### Test runners

The macOS job runs the quarantine attribute and case-insensitive path tests, checks the native preview sandbox, and builds a fixed CalVer shell for the ten OTA lifecycle tests. The job checks the reported case outcomes so a skipped native assertion fails the job. Linux runs the real Electron quit test with `xvfb-run --auto-servernum -- npx playwright test e2e/quit-signals.spec.ts` after `npm ci` and `npx install-electron --no`.

The inline artifact browser fixtures load the HTML injector from a pinned public cowork-server checkout. Locally, set `COWORK_SERVER_SOURCE` to that checkout before running `npm run test:fixtures`, or put it at `../cowork-server`. The injector uses Python 3 and the server's own preview shim and PDF helpers. All three fixture variants require it. The pin is the `ref` of the `browser-fixtures` job's server checkout in `.github/workflows/tests-unit.yml`. Bump it whenever a path in that checkout's sparse list changes on cowork-server's `staging` branch, such as `cowork/services/preview_shim.*`, `cowork/services/comments_layer.py`, or `cowork/services/pdf_viewer/`.

PRs that change mobile files run the session tests on a fresh Android emulator with networking disabled. Mobile smoke builds the staging shell and verifies both APK package IDs before installing the isolated `.sessiontest` app. The restart test saves its session in one process and restores it after a force-stop. To run the same checks on a disposable offline emulator, point `ANDROID_HOME` to your SDK, sync Android with `COWORK_ENV=staging npx cap sync android` in `mobile`, then run these commands from `mobile/android`.

```sh
./gradlew -PcoworkTestApplicationId :app:assembleDebug :app:assembleDebugAndroidTest
bash run-device-tests.sh
```

### What the PR test result covers

Open **PR tests** for the result on the PR's merge revision. On an ordinary PR, a label change reuses the newest test result for the same merge revision: an earlier revision run, or an earlier label run that ran its tests fresh. A newer failed or canceled result blocks reuse, and a failed or canceled deploy or installer job does not void a passing test result. If the newest result is still running, CI waits up to 25 minutes for it before running fresh tests. The check for label events runs the verifier from the base branch, so a change to the verifier applies after it merges. New commits cancel superseded revision tests, including a label run's fresh tests while the PR still has a label. A label run on a revision that a newer commit already replaced skips its fresh tests, and its **PR tests** stays red. Forks run their own tests.

On a `staging` to `main` PR in this repository, CI can use matching staging results for the unit jobs (`typecheck`, the five `unit-shard` jobs and `test`), the Windows signing contracts, and the locked-server installer. The `typecheck` job covers the reuse-decision tests, typecheck, both setup-smoke contracts, the page signer, the inspectable-copy check, the purity guard, the translation checks, and the shard bookkeeping tests. The shards and `test` cover Vitest with coverage. The evidence step links the source run attempt and checks each expected job and runner. A later staging job that fails or is canceled, such as installer signing, does not void those results. Missing or incomplete evidence starts fresh tests immediately, and so does a staging result more than seven days old. The check runs once, when the PR event arrives. A push to `staging` usually reaches the release PR while the staging tests still run, so the release PR then runs fresh tests. Reuse applies when the release PR opens, reopens, or gets a label after the staging tests pass. PR lint compares against the merge commit's first parent. The release-server installation matrix checks live downloads, and the nginx check installs the current distribution package. The SPA wrapper resolves its transitive Python dependencies at install time. These jobs run fresh alongside the renderer build, browser fixtures, and document preview. [PR test suite](.github/workflows/pr-test-suite.yml)

On a PR into any branch but `main`, the server installers (`release-server-install`, `locked-server-install`), the nginx check, the SPA wrapper and the Windows signing contracts each run only when the tested merge changes a file they read. The `contract-changes` job in [the unit workflow](.github/workflows/tests-unit.yml) lists those files, and all five run when it can't read the change. They also run in each `staging` and `main` pipeline run and count toward a PR into `main`, so a break that no PR causes, such as a new certificate chain on PyPI, shows there first. Changing a PR's base starts no run, so push, or close and reopen the PR, to run the checks for its new base.

A push, or a change to the macOS or Linux installer label, rebuilds every macOS or Linux platform whose label the PR carries and leaves a Windows build alone. Adding `signed-windows-ev` builds only Windows, and removing it or adding it again cancels a Windows build that is running or waits for its reviewer. Other labels leave installer builds running. GitHub starts no run while the PR has a merge conflict, so resolve the conflict before you change a label. One comment on the PR lists the newest installer of each labeled platform with the commit it was built from. A push builds and scans the image on every PR from a feature branch in this repository, because another PR's preview can use it through a `Deploys:` line. On a PR into `factory-m0`, a push builds it only while `deploy` is on, so a PR there that a `Deploys:` line names needs its own `deploy` label. A push that builds cancels the image build and scan that an earlier commit started. A re-run of an earlier commit's run waits for the current image build and scan instead of canceling them. A new commit does not cancel a label run's build. That build finishes, and its deploy then skips because the head moved. PR environment deploys run one at a time per PR. A deploy that has started can finish, and each queued deploy checks the live PR head, the `deploy` label, and the pin labels before it updates the environment. Adding `redeploy` to a PR that carries `deploy` rebuilds the current revision and redeploys its PR environment. Removing `redeploy` starts no build or deploy, so remove it before adding it again. [PR pipeline](.github/workflows/dev-build-deploy.yml)

### Installer build flow

> Relevant for maintainers shipping desktop releases.

Installers are built on GitHub-hosted runners (required for Apple notarization and SSL.com signing) and uploaded to S3 from a GitHub-hosted runner too.

| Flavor | Trigger | S3 destination |
| --- | --- | --- |
| **preview** | PR with `signed-macos-pkg`, or a fresh `signed-windows-ev` label applied by a maintainer with write access to the current revision | `s3://anton-installer/mindshub-cowork/{mac,windows}/previews/` |
| **stable** | Push to `staging` | `s3://anton-installer/mindshub-cowork/{mac,windows}/snapshots/` + `mindshub-cowork-staging.{pkg,exe}` + `staging.json` |
| **prod** | Push to `main` (via the CalVer release) | `s3://anton-installer/mindshub-cowork/{mac,windows}/mindshub-cowork-{version}.{pkg,exe}` + `mindshub-cowork-latest.{pkg,exe}` + `latest.json` |

### S3 layout

The bucket is **`anton-installer`** in `us-east-1`. It is **private** — no public reads, no public ACLs. Everything is served through CloudFront. AWS credentials come from one of two IAM roles, which the upload job assumes over GitHub OIDC (not GitHub secrets), both from `templates/eks-oidc-roles/github-cowork-installer.tf` in the `mindsdb/terraform` repo. `github-cowork-installer` has `s3:ListBucket` and `s3:GetBucketLocation` on `arn:aws:s3:::anton-installer`, and `s3:GetObject` and `s3:PutObject` on `arn:aws:s3:::anton-installer/*`; only jobs on `staging` or `main` of this repository may assume it. `github-cowork-installer-preview` has `s3:GetBucketLocation` on the bucket, and `s3:GetObject` and `s3:PutObject` on `arn:aws:s3:::anton-installer/mindshub-cowork/*/previews/*`; only pull request jobs of this repository may assume it.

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

After the launch checks and the copy, and before Playwright opens the copy, the check trims the runner's root store to what a fresh Windows trusts. Windows ships part of its root list and downloads the rest the first time a program verifies a chain through Windows, but Python's own TLS never asks it to. The hosted image instead holds over 500 roots, 14 of them in `LocalMachine\AuthRoot`, and turns those downloads off with the `DisableRootAutoUpdate` policy. `ON_DEMAND_ROOTS` in [`scripts/windows-setup-contract.mjs`](scripts/windows-setup-contract.mjs) names the roots that PyPI's and GitHub's downloads verify at: GlobalSign Root CA - R3 and GlobalSign Root R46 (pypi.org, files.pythonhosted.org), and ISRG Root X1 and ISRG Root YR (raw.githubusercontent.com and GitHub's release assets). Each host sends its newer root cross-signed by the older one, so a store that holds either root verifies the chain. The check empties `LocalMachine\AuthRoot`, removes the named roots wherever they remain, and confirms `LocalMachine\AuthRoot` is empty while the downloads are still off. It then turns the downloads back on, lists each root it removed, and fails at "Trim root store" if Python's view still holds a named root. From then on, any program on the runner can download the roots it needs, as on a fresh machine, setup's own Windows downloads such as the uv installer included; `roots-trimmed.json` and `roots-after-setup.json` record which. The other preinstalled roots stay, so a new dependency on one of them would still pass here.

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
- `windows-signing-preview` signs PR previews after its required reviewer approves the run. The job signs the pull request as it was when `signed-windows-ev` was applied, merged into its base branch. A later push doesn't change or cancel that run, so the Files tab can show newer code than the run signs. Approve only when the base is `staging` and you accept the commit that the run's summary names. The build's files expire after 7 days, and a later approval fails. To sign a later push, remove `signed-windows-ev` from the pull request and apply it again. Removing the label cancels a run that still waits, and takes the Windows link out of the installers comment until the new build is signed. If the label is back within seconds, the old link stays until then.

Move `WINDOWS_SIGNER_REVISION` in both environments to a reviewed commit when a change alters what the signer runs or enforces. That covers the signing and naming scripts and what they import, and the update feed and publisher policy in `src/shared/shell-update-feed.ts` and `src/shared/windows-publisher.json`. It also covers the channel identities and Windows icons, the installer settings in `electron-builder.yml`, and the package name and the Electron and electron-builder versions in `package.json` and `package-lock.json`. Until the pin moves, the signer keeps using the tools and settings at the pinned commit.

To replay the unsigned-app regression, run the Windows setup smoke manually with the Stable channel, the historical installer URL, its recorded SHA-256, and `expect-unsigned-app` selected. The run requires the smoke to accept the installer and reject the registered app with `NotSigned`.

OTA UI publishing: `RELEASES_TOKEN` (fine-grained PAT scoped to `mindsdb/antontron-releases`), and `UI_SIGNING_KEY`, an environment secret of `ui-signing` only (the PKCS#8 PEM of the Ed25519 key whose public half is in `src/main/ui-release-public-key.ts`)

> **No AWS secrets.** A release upload job assumes the `github-cowork-installer` role over GitHub OIDC (a preview assumes `github-cowork-installer-preview`, held to `previews/`). The release role needs `s3:GetObject` and `s3:PutObject` on `arn:aws:s3:::anton-installer/*` — `GetObject` as well as `PutObject`, because the publish path reads a key back to check whether it already holds these bytes, and copies the versioned key onto the alias server-side.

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

On Windows the app also hands the consumer the public root certificates bundled with Electron's Node (`tls.rootCertificates`), and the consumer trusts them beside the Windows certificate stores. Python on Windows sees only the roots Windows has already downloaded, and Windows downloads a missing root only when a program verifies through Windows, so a fresh machine couldn't verify PyPI or GitHub. Certificate checks stay on, and roots an organization installs in the Windows store keep working. macOS and Linux keep their platform roots alone. The `release-server-install` Windows jobs remove the same `ON_DEMAND_ROOTS` from the runner and make real downloads with and without the bundle. A download that verifies without the bundle fails the job and names the root that verified it, which then joins `ON_DEMAND_ROOTS`.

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
| `DEV_MODE` | Manual | Renderer source override (`full` = bundled only, `live` = Vite dev server in an unpackaged run without `COWORK_DEV_HOME`, since a packaged build and a run with `COWORK_DEV_HOME` set read it as unset, unset = production with OTA). `npm run dev` sets `VITE_DEV=1`, which loads the dev server in any unpackaged run |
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

### Cowork couldn't open your local data

The backend keeps its local data in one SQLite file, `cowork.db`, under the [data home](#where-each-channel-saves-its-data); the window shows its full path. When it will not open that file it changes nothing, prints one line on stderr and exits with code 3. The line starts with `cowork-server: `, then a code in square brackets, then a sentence. The desktop app reads the code (`dataStoreRefusalOf` in [src/shared/server-launch.ts](src/shared/server-launch.ts)), reports the start as `data-store`, and shows the reason at sign-in, in the backend status dialog and in Settings → Backend.

| Code | What it means | Buttons |
|---|---|---|
| `data_store_unstamped` | The file has tables and no version record, so the backend cannot tell which updates it needs. | Back up and start fresh, Upgrade this data, Quit |
| `data_store_newer` | A newer version of the app wrote the file. Updating the app opens it. | Back up and start fresh, Quit |
| `data_store_migration_failed` | An update of the file failed, and the file is back as it was. | Back up and start fresh, Quit |

What each button does:

- **Back up and start fresh** renames the data file and starts the backend, which creates a new, empty one. Nothing is deleted. `cowork.db` becomes `cowork.db.set-aside-<time>`, where `<time>` is the UTC time as `yyyymmddThhmmssZ`, for example `cowork.db.set-aside-20261217T101509Z`. The files that belong to it move to the same new name and keep their own endings: `-wal`, `-shm`, `-journal`, `.pre-migration`, `.pre-migration.tmp` and `.pre-migration.restoring`. To go back, quit the app, move the new `cowork.db` out of the way and give the set-aside files their old names.
- **Upgrade this data** starts the backend once with `COWORK_UPGRADE_UNSTAMPED_STORE=true`, which tells it to update the file in place. The app sets that variable for this one start only and never saves it. If the update fails, the backend undoes it and exits with `data_store_migration_failed`, and the app puts the file back from the copy the backend took before the update.
- **Quit** quits the app and changes nothing.

The main process does the work and decides whether it may run (`startFreshDataStore` and `upgradeDataStoreAndStart` in [src/main/server-process.ts](src/main/server-process.ts)). It renames files only when its own record says the last start failed on one of these codes and no backend is running or starting. It refuses when a file already has one of the new names, and when the data file or a file beside it is a link, a folder or another user's file ([src/main/data-store-set-aside.ts](src/main/data-store-set-aside.ts)).

The window updates more often than the desktop app around it. An older desktop app has no such actions, so the window shows the reason and where the data file is, with no buttons. Installing the latest desktop app adds them.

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

The desktop app logs uncaught main-process exceptions without opening a modal. Network failures that prevent saving project settings still appear in the settings window.

See [structured logging](docs/structured-logging.md) for defaults, troubleshooting
overrides, retained evidence streams and rollout requirements.
