# Local development

## Setup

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

### Lint and accessibility

`npm run lint` runs ESLint on the application, scripts, Playwright suites, test helpers, and release smoke tests. It also runs the recommended JSX accessibility rules on the renderer with Oxlint. The CI lint job compares the suppression count for each file and rule with the PR base. After fixing an existing violation, run `npm run lint:prune` and include the updated baselines in the same change.

The repository picker browser fixture scans the rendered controls with axe after loading the repository list and opening the URL field. Run `npx playwright test -c playwright.repository-picker.config.ts --grep accessibility` to check those states locally.

Axe also scans the artifact card with a disabled action and its reason, an open figure-source popover, the Scheduled page with Run and the menu at rest, the empty Live Artifacts page, and the artifact viewer with a live preview open. Each spec's case has `accessibility` in its name, so the same `--grep` runs it with that fixture's config. The Tasks, collection, compare, and modal fixtures measure layout or timing and run no scan. The Tasks, collection, and compare fixtures build on parts of the collection kit: its page header, search, sort, rows, and row actions. The Scheduled page renders each of those parts, so its scan covers them. The modal fixture's dialog closes as soon as it opens, so it has no open state to scan.

### Optional settings

Copy `.env.example` to `.env` and fill in any optional tokens (e.g. `VITE_POSTHOG_MINDSHUB_MAIN_PROJECT_TOKEN` for analytics). Vite auto-loads `.env` at build/dev time. The `.env` file is gitignored.

## Dev Mode With Inspector

```bash
npm run dev:debug
```

This opens the Electron app against the Vite dev server and auto-opens Chromium DevTools in a detached window. It runs three processes concurrently:

1. `tsc --watch` for main process
2. `vite dev` for renderer (port 5173)
3. Electron with `VITE_DEV=1` flag

## DEV_MODE (packaged app testing)

The `DEV_MODE` variable in the app's `.env` controls which renderer the app loads. A local `npm run pack` build is prod-kind and reads `~/.cowork/.env`. An unpackaged run is dev-kind and reads `~/.cowork-dev/.env`.

| Value | Behavior |
|-------|----------|
| `full` | Load the bundled renderer only, and skip the OTA cache and the OTA update check |
| `live` | Unpackaged runs only: load from the Vite dev server (`localhost:5173`), which needs `npm run dev:renderer` running separately. A packaged build ignores it, as it ignores `VITE_DEV`, and never loads its window from the dev server |
| _(unset)_ | Production mode — loads OTA-cached UI if available (`prod` builds only — see [Over-the-Air Updates](ota.md#over-the-air-updates)), otherwise bundled |

To test a packaged build against the bundled renderer, add `DEV_MODE=full` to `~/.cowork/.env`. Remove the line to return to production behavior.

> **Tip**: If you build the app and it looks outdated, the OTA cache may be serving an older published bundle. Either set `DEV_MODE=full` to bypass it, or clear the cache: `rm -rf ~/Library/Application\ Support/anton/ui-cache/current`

## Fresh-install reset (macOS)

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
