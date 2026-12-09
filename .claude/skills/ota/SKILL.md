---
name: ota
description: manage the Cowork UI update system. use when asked to check UI publish status, switch dev mode (live/bundled/production), or trigger a UI publish.
---

# Cowork UI Updates

Cowork's renderer UI can be updated independently from the Electron app itself. Every push to `main` runs the prod pipeline (`prod-build-deploy.yml`), which tags a CalVer release and calls `publish-ui.yml` to build, sign and publish the renderer bundle. Users' apps pick up new bundles on launch.

This skill helps you answer: **"Are users seeing what's in our code?"** and manage how your local app loads the renderer.

## Key locations

| What | Path |
|------|------|
| Config file | The Cowork home's `.env` (`coworkEnvPath()` in `src/main/cowork-home.ts`; `~/.cowork/.env` on prod) |
| OTA cache | `~/Library/Application Support/anton/ui-cache/` (prod build) |
| Published manifest | `https://mindsdb.github.io/antontron-releases/latest.json` |
| Publish workflow | `.github/workflows/publish-ui.yml` (repo: `mindsdb/cowork`) |
| Releases repo | `mindsdb/antontron-releases` |

## Actions

When the user invokes `/ota`, determine which action they want. **If unclear, default to Status.**

---

### 1. Status

**Default action.** Answers: "Is the published UI in sync with what's in main?"

Steps:

1. Read only the `DEV_MODE` line of the config file (`grep -E '^DEV_MODE=' <config file>`) and report its value. Explain what it means using the friendly names from the dev mode table below.
2. Fetch `https://mindsdb.github.io/antontron-releases/latest.json` and extract the published version, the release CalVer (e.g. `2.26.12.7.3` for tag `v2.26.12.7.3`). Check that it also carries `signed` and `signature`. A shell that verifies page updates ([cowork#1560](https://github.com/mindsdb/cowork/pull/1560) and later) takes no update from a manifest without them, so report a missing pair as "Unsigned: shells that verify page updates won't take it; older shells still will". A shell from before cowork#1560 checks no signature: it reads the unsigned `url` and `sha256`, which `publish-ui` keeps in `latest.json` for those shells, and takes the update whether or not the pair is there.
3. Run `git describe --tags --abbrev=0 --match 'v[0-9]*' origin/main` to get the latest release tag on main.
4. Compare the published version against that tag without its `v`. Report whether they match.
5. If they don't match, check whether the prod pipeline is still running: `gh run list --workflow=prod-build-deploy.yml --repo mindsdb/cowork --limit 3` (manual re-publishes show under `publish-ui.yml`) and report its status.
6. Check for local uncommitted or unpushed renderer changes: `git diff --stat HEAD -- src/renderer/` and `git log --oneline origin/main..HEAD -- src/renderer/`. If there are local changes, note that these won't be published until pushed to main.

Present the output as a markdown table with two columns. Use bold for the labels. Example:

```markdown
## UI Update Status

| | |
|---|---|
| **Dev mode** | Production (default) -- app loads the published OTA bundle |
| **Published version** | `2.26.12.7.3` |
| **Latest on main** | `v2.26.12.7.3` |
| **In sync?** | Yes |
| **Local changes** | 2 uncommitted files in `src/renderer/` *(won't reach users until pushed to main)* |

If there are CI failures, add a row:

| **Publish CI** | Last 3 runs failed -- run `/ota publish` to retry or investigate |
```

Rules for the status table:
- Always include Dev mode, Published version, Latest on main, and In sync rows.
- Only include Local changes row if there are actual local changes.
- Only include Publish CI row if runs have failed or are in progress.
- For "In sync?", use "Yes" or "No -- published version is N commits behind main".
- If out of sync, add a brief suggestion after the table: either wait for CI or run `/ota publish`.

---

### 2. Dev Mode

Switch how the local app loads the renderer. There are three modes:

| Friendly name | DEV_MODE value | What it does |
|---|---|---|
| **Live** | `DEV_MODE=live` | Loads renderer from Vite dev server at `localhost:5173`. Use when actively editing renderer code -- gives you hot reload. You must have `npm run dev` running. Works only in an unpackaged run: a packaged build ignores it. |
| **Bundled** | `DEV_MODE=full` | Uses the renderer built into the .app package. Ignores any OTA updates. |
| **Production** | `DEV_MODE=ota` | Uses the OTA update system -- downloads published bundles on launch, just like a real user would see. Use to verify that a publish worked correctly. This is the default when DEV_MODE is not set. |

Steps:

1. If the user didn't specify a mode, show the current mode (the `DEV_MODE` line only) and present the three options with their descriptions. Ask which they'd like.
2. Look up the `DEV_MODE` line only, as in the status check.
3. If a `DEV_MODE=...` line exists, change that line in place (`sed -i '' 's/^DEV_MODE=.*/DEV_MODE=<mode>/' <config file>`). If switching to Production and no `DEV_MODE` line exists, no change is needed (it's the default).
4. If no `DEV_MODE` line exists, append it (`printf '\nDEV_MODE=<mode>\n' >> <config file>`).
5. Leave every other line of the file untouched.
6. Confirm the change and remind the user to **restart the app** for it to take effect.
7. If setting to **Live**, remind them to run `npm run dev` first.
8. If setting to **Production**, also clear the OTA cache (`rm -rf ~/Library/Application\ Support/anton/ui-cache/` on a prod build; other build kinds keep it in the Cowork home, e.g. `~/.cowork-dev/ui-cache/`) so the app downloads a fresh bundle on next launch.

---

### 3. Publish

Manually trigger a UI publish. This is rarely needed since publishing happens automatically on push to main, but useful when:
- CI didn't trigger for some reason
- You want to force a re-publish of the current version

Steps:

1. First, check if there's already a recent successful publish that matches main: run `gh run list --workflow=publish-ui.yml --repo mindsdb/cowork --limit 3` and show the results.
2. If the latest run succeeded and matches the current main HEAD, tell the user it's already published -- no action needed.
3. Otherwise, trigger the workflow: `gh workflow run publish-ui.yml --repo mindsdb/cowork`. It runs from `main`. The signing job runs in the `ui-signing` environment, which admits only `main`, so a run with `--ref` set to another branch stops before it signs or publishes.
4. Confirm it was triggered and show how to monitor: `gh run list --workflow=publish-ui.yml --repo mindsdb/cowork --limit 1`
5. Note that it typically takes 1-2 minutes to complete, and users' apps will pick up the new version on their next launch.

---

## Safety

- Never modify source files (`src/main/ui-updater.ts`, etc.) through this skill -- operational management only.
- The config file holds provider API keys. Never print, read whole, or rewrite it: read and change only the `DEV_MODE` line.
- When modifying env vars, preserve all other lines including comments and blank lines.
- The OTA cache (`ui-cache/`) only contains downloaded bundles that will be re-fetched -- safe to delete.
