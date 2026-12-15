#!/usr/bin/env bash
# Builds this cowork checkout and starts it as the factory's dev run. The run
# is build kind dev with its home at ~/.cowork-factory, it signs in to
# production MindsHub (https://api.mindshub.ai), and it runs its sidecar from
# the cowork-server checkout it is given, with the sidecar's updater off.
# `make dev` runs it.
#
# Keep one factory run per Mac, and no other dev run of Cowork (`npm run dev`
# or `npm start` in a checkout) beside it. Both are build kind dev, so they
# share the dev Electron data folder, the cowork-oauth-dev Keychain service and
# port 26866.
#
# The build and the app see only the shell variables macOS gives an app opened
# from Finder, plus SSH_AUTH_SOCK. Nothing else in the shell, such as a staging
# API URL, a provider key or a server ref, bakes into the build or reaches the
# app. The script checks only that the .env files it refuses over exist, and
# their mode; it never reads one.
#
# Usage: scripts/factory-dev.sh <cowork-server checkout> [<Anton checkout>]
set -euo pipefail

die() {
  printf 'make dev: refused: %s\n' "$*" >&2
  exit 1
}

warn() {
  printf 'make dev: warning: %s\n' "$*" >&2
}

(($# >= 1 && $# <= 2)) || die "usage: scripts/factory-dev.sh <cowork-server checkout> [<Anton checkout>]"
server_arg="$1"
anton_arg="${2:-$(dirname "$server_arg")/anton}"

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
repo_root="$(cd "$script_dir/.." && pwd -P)"
cd "$repo_root"

# The shell variables the build and the app keep, when the shell sets them:
# what macOS gives an app opened from Finder, plus SSH_AUTH_SOCK so git over SSH
# in a Code mode task reaches the developer's keys.
PASSED_THROUGH=(HOME USER LOGNAME SHELL TMPDIR PATH LANG SSH_AUTH_SOCK)

# The connector credentials file an installer stages system-wide when it finds no
# console user. The variable exists for the tests, which point it into a temp folder.
system_credentials="${FACTORY_SYSTEM_CREDENTIALS_FILE:-/Library/Application Support/MindsHub Cowork/.provision/server-credentials.json}"

# The developer-owned GitHub and Linear OAuth clients, which the sidecar of an
# unpackaged run reads (DEV_OAUTH_ENV_FILE in src/main/server-process.ts).
oauth_env="$HOME/.cowork-dev/.env"

if [[ -n "${COWORK_BUILD_KIND+x}" ]]; then
  die "the shell sets COWORK_BUILD_KIND, and a factory run is always build kind dev; unset COWORK_BUILD_KIND, then run make dev again"
fi
if [[ -n "${COWORK_SERVER_PORT+x}" ]]; then
  die "the shell sets COWORK_SERVER_PORT, and a factory run's sidecar always takes the dev port; unset COWORK_SERVER_PORT, then run make dev again"
fi
if [[ ! -f "$server_arg/pyproject.toml" ]]; then
  die "$server_arg/pyproject.toml is missing, so $server_arg is no cowork-server checkout; clone cowork-server there or set SERVER_CHECKOUT=<path>, then run make dev again"
fi
server_dir="$(cd "$server_arg" && pwd -P)"
[[ -f "$anton_arg/pyproject.toml" && -d "$anton_arg/anton" ]] || die "Anton checkout missing at $anton_arg; set ANTON_CHECKOUT to its path"
anton_dir="$(cd "$anton_arg" && pwd -P)"

for staged in "$HOME/.cowork-provision/server-credentials.json" "$system_credentials"; do
  if [[ -e "$staged" ]]; then
    die "a Cowork installer staged connector credentials at $staged. Open the Cowork app that staged it: it takes the file into its own Keychain and deletes it. Then run make dev again"
  fi
done

if [[ ! -f "$oauth_env" ]]; then
  die "$oauth_env is missing. Put the GitHub and Linear OAuth client values there (GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, LINEAR_CLIENT_ID, LINEAR_CLIENT_SECRET), run chmod 600 $oauth_env, then run make dev again"
fi
# -L reads the mode of the file a symlink points to, not the link's own.
oauth_env_mode="$(stat -L -f %Lp "$oauth_env" 2>/dev/null)" || oauth_env_mode="$(stat -L -c %a "$oauth_env")"
if [[ "$oauth_env_mode" != 600 ]]; then
  die "$oauth_env has mode $oauth_env_mode, and it holds the GitHub and Linear OAuth client secrets; run chmod 600 $oauth_env, then run make dev again"
fi

# Vite's envDir is this checkout's root, so the build would bake these into the page.
for name in .env .env.local .env.production .env.production.local; do
  if [[ -e "$repo_root/$name" ]]; then
    die "$repo_root/$name exists, and the build would bake it into the page; move it out of the checkout, then run make dev again"
  fi
done

if [[ -e "$server_dir/.env" ]]; then
  warn "$server_dir/.env exists; the sidecar may read settings from it"
fi

kept=()
for name in "${PASSED_THROUGH[@]}"; do
  if [[ -n "${!name+x}" ]]; then
    kept+=("$name=${!name}")
  fi
done

# The factory run's own settings, which no shell variable overrides.
FACTORY_ENV=(
  "COWORK_DEV_HOME=$HOME/.cowork-factory"
  "MINDS_API_HOST=https://api.mindshub.ai"
  "COWORK_SERVER_DIR=$server_dir"
  "COWORK_SERVER_DISABLE_AUTOUPDATE=1"
  "UV_NO_SYNC=1"
  # Confine agent cells with Seatbelt, as every other non-prod macOS build does.
  # The paired Anton has the Seatbelt backend, and the walkthrough's Project is
  # the repository's checkout, so the sidecar's check that a confined Anton
  # writer's Git storage sits inside the Project lets Build and Review start.
  # Electron starts through env -i, so a shell variable can't turn it off.
  "COWORK_DESKTOP_SANDBOX=on"
)

# Runs a build step with the kept shell variables and nothing else.
build_step() {
  env -i ${kept[@]+"${kept[@]}"} "$@"
}

(cd "$server_dir" && build_step uv sync --locked)
# Hatch reads the release tags when building the editable package. Fetch
# tags without updating any local branch, including the checkout in use. A
# failed fetch, offline or over a moved tag, leaves the tags the checkout has,
# and uv pip check below still refuses an Anton under the sidecar's floor.
build_step git -C "$anton_dir" fetch --tags --no-recurse-submodules origin ||
  warn "couldn't fetch Anton's tags from origin, so its version comes from the tags $anton_dir already has"
build_step uv pip install --python "$server_dir/.venv" --no-deps --editable "$anton_dir"
build_step uv pip check --python "$server_dir/.venv"

# npm rewrites node_modules/.package-lock.json on every install, so a newer one
# means another install changed node_modules after the last npm ci here.
lock_stamp=node_modules/.factory-dev-lock.sha256
lock_sum="$(shasum -a 256 package-lock.json | cut -d' ' -f1)"
if [[ ! -f "$lock_stamp" || "$(cat "$lock_stamp")" != "$lock_sum" || node_modules/.package-lock.json -nt "$lock_stamp" ]]; then
  build_step npm ci
  printf '%s\n' "$lock_sum" >"$lock_stamp"
fi

# Electron's binary is present when path.txt names a file under dist/. The
# electron package's index.js makes the same check before it downloads one.
electron_binary="$(cat node_modules/electron/path.txt 2>/dev/null || true)"
if [[ -z "$electron_binary" || ! -f "node_modules/electron/dist/$electron_binary" ]]; then
  build_step npx install-electron --no
fi

build_step npm run build
if [[ "$OSTYPE" == darwin* ]]; then
  build_step npm run build:factory-hook-client
fi

exec env -i ${kept[@]+"${kept[@]}"} "${FACTORY_ENV[@]}" node_modules/.bin/electron dist/main/main/index.js
