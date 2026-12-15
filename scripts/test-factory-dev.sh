#!/usr/bin/env bash
# Tests for scripts/factory-dev.sh, run against throwaway copies in a temp
# folder: a fake cowork checkout holding a copy of the script, a fake
# cowork-server checkout, and a temp HOME. Stub `npm`, `npx`, `uv` and `git` log
# what they were asked and which of a few shell variables reached them, and a
# stub Electron writes the environment and arguments it started with. Nothing
# here builds, installs or reaches the network.
#
# Usage: scripts/test-factory-dev.sh
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
# The physical path, so it matches the absolute paths the script resolves.
tmp="$(cd "$tmp" && pwd -P)"

checkout="$tmp/root/cowork"
server="$tmp/root/cowork-server"
anton="$tmp/root/anton"
home="$tmp/home"
stubs="$tmp/stubs"
calls="$tmp/calls"
fails="$tmp/fails"
electron_env="$tmp/electron-env"
electron_args="$tmp/electron-args"
system_credentials="$tmp/system/server-credentials.json"
mkdir -p "$checkout/scripts" "$checkout/node_modules/.bin" "$server" "$home/.cowork-dev" "$stubs" "$fails" "$tmp/system" "$tmp/tmpdir"

cp "$script_dir/factory-dev.sh" "$checkout/scripts/factory-dev.sh"
chmod +x "$checkout/scripts/factory-dev.sh"
echo '{"lockfileVersion": 3}' >"$checkout/package-lock.json"
touch "$server/pyproject.toml"
mkdir -p "$anton/anton"
touch "$anton/pyproject.toml"
echo "DUMMY=1" >"$home/.cowork-dev/.env"
chmod 600 "$home/.cowork-dev/.env"

# Electron's binary counts as present when node_modules/electron/path.txt names
# a file under node_modules/electron/dist, as in the electron package.
mark_electron_present() {
  mkdir -p "$checkout/node_modules/electron/dist/Electron.app/Contents/MacOS"
  printf 'Electron.app/Contents/MacOS/Electron' >"$checkout/node_modules/electron/path.txt"
  touch "$checkout/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
}
mark_electron_present

# The script runs every stub under `env -i`, so a stub can't read a test
# variable: each one has its log's and its failures' paths written into it. A
# stub exits 1 when $fails/<its name> holds text its arguments contain.
stub() {
  {
    printf '#!/usr/bin/env bash\ncalls=%q\nfails=%q\n' "$calls" "$fails"
    cat <<'EOF'
printf '%s %s @ %s\n' "${0##*/}" "$*" "$(pwd -P)" >>"$calls"
for name in VITE_MINDS_API_URL OPENAI_API_KEY COWORK_SERVER_REF; do
  if [[ -n "${!name+x}" ]]; then printf '%s saw %s\n' "${0##*/}" "$name" >>"$calls"; fi
done
if [[ -f "$fails/${0##*/}" && "$*" == *"$(cat "$fails/${0##*/}")"* ]]; then
  echo "${0##*/}: failed as the test asked" >&2
  exit 1
fi
EOF
  } >"$stubs/$1"
  chmod +x "$stubs/$1"
}
stub npm
stub npx
stub uv
stub git

{
  printf '#!/usr/bin/env bash\nelectron_env=%q\nelectron_args=%q\n' "$electron_env" "$electron_args"
  cat <<'EOF'
env >"$electron_env"
printf '%s\n' "$*" >"$electron_args"
EOF
} >"$checkout/node_modules/.bin/electron"
chmod +x "$checkout/node_modules/.bin/electron"

# The shell each run starts from. LOGNAME and SHELL stay unset, so the run must
# leave them out rather than pass them empty.
base_env=(
  "HOME=$home"
  "PATH=$stubs:/usr/bin:/bin"
  "USER=factory-test"
  "SHELL=/bin/zsh"
  "LANG=en_US.UTF-8"
  "TMPDIR=$tmp/tmpdir"
  "SSH_AUTH_SOCK=$tmp/agent.sock"
  "FACTORY_SYSTEM_CREDENTIALS_FILE=$system_credentials"
)

failures=0
rc=0

# run_dev [NAME=value ...]: runs the script from a clean shell plus the given variables.
run_dev() {
  : >"$calls"
  rm -f "$electron_env" "$electron_args"
  set +e
  (cd "$tmp" && env -i "${base_env[@]}" "$@" "$checkout/scripts/factory-dev.sh" "$server" >"$tmp/stdout" 2>"$tmp/stderr")
  rc=$?
  set -e
}

# run_named <name> [NAME=value ...]: runs the script with --run <name>.
run_named() {
  local name="$1"
  shift
  : >"$calls"
  rm -f "$electron_env" "$electron_args"
  set +e
  (cd "$tmp" && env -i "${base_env[@]}" "$@" "$checkout/scripts/factory-dev.sh" --run "$name" "$server" >"$tmp/stdout" 2>"$tmp/stderr")
  rc=$?
  set -e
}

# started_port: the COWORK_SERVER_PORT the last run started Electron with.
started_port() { sed -n 's/^COWORK_SERVER_PORT=//p' "$electron_env"; }
in_named_band() { [[ "$1" =~ ^[0-9]+$ ]] && (($1 >= 26867 && $1 <= 26899)); }

expect() {
  local what="$1"
  shift
  if "$@"; then
    printf '  ok   %s\n' "$what"
  else
    printf '  FAIL %s\n' "$what"
    sed 's/^/       | /' "$tmp/stderr"
    failures=$((failures + 1))
  fi
}

said() { grep -qF -- "$1" "$tmp/stderr"; }
ran() { grep -qxF -- "$1" "$calls"; }
not_ran() { ! grep -q "^$1 " "$calls"; }
nothing_ran() { [[ ! -s "$calls" ]]; }
no_stub_saw_shell_variables() { ! grep -q " saw " "$calls"; }
started() { [[ -f "$electron_env" ]]; }
not_started() { [[ ! -e "$electron_env" ]]; }
started_with() { grep -qxF -- "$1" "$electron_env"; }
not_started_with() { ! grep -qxF -- "$1" "$electron_env"; }
# bash itself exports PWD, SHLVL and _ when the stub starts, so they don't count.
started_names() {
  [[ "$(cut -d= -f1 "$electron_env" | grep -vxE 'PWD|SHLVL|_|OLDPWD' | LC_ALL=C sort | tr '\n' ' ')" == "$1" ]]
}

# refused <cause>: the run failed, named the cause, and neither built nor started anything.
refused() {
  expect "fails" test "$rc" -ne 0
  expect "says make dev: refused: $1" said "make dev: refused: $1"
  expect "runs no build step" nothing_ran
  expect "starts no Electron" not_started
}

echo "a shell COWORK_BUILD_KIND, even empty, is refused"
run_dev COWORK_BUILD_KIND=
refused "the shell sets COWORK_BUILD_KIND"

echo "a shell COWORK_SERVER_PORT is refused"
run_dev COWORK_SERVER_PORT=26866
refused "the shell sets COWORK_SERVER_PORT"

echo "a server checkout without pyproject.toml is refused"
rm "$server/pyproject.toml"
run_dev
refused "$server/pyproject.toml is missing"
touch "$server/pyproject.toml"

echo "staged connector credentials in HOME are refused"
mkdir -p "$home/.cowork-provision"
touch "$home/.cowork-provision/server-credentials.json"
run_dev
refused "a Cowork installer staged connector credentials at $home/.cowork-provision/server-credentials.json"
expect "says to open the Cowork app that staged it" said "Open the Cowork app that staged it"
rm -rf "$home/.cowork-provision"

echo "staged system-wide connector credentials are refused"
touch "$system_credentials"
run_dev
refused "a Cowork installer staged connector credentials at $system_credentials"
rm "$system_credentials"

echo "a missing ~/.cowork-dev/.env is refused"
mv "$home/.cowork-dev/.env" "$home/.cowork-dev/env.aside"
run_dev
refused "$home/.cowork-dev/.env is missing"
expect "says what goes there" said "GitHub and Linear OAuth client values"
expect "says to chmod 600" said "chmod 600 $home/.cowork-dev/.env"
mv "$home/.cowork-dev/env.aside" "$home/.cowork-dev/.env"

echo "a ~/.cowork-dev/.env at mode 644 is refused"
chmod 644 "$home/.cowork-dev/.env"
run_dev
refused "$home/.cowork-dev/.env has mode 644"
expect "says to chmod 600" said "chmod 600 $home/.cowork-dev/.env"
chmod 600 "$home/.cowork-dev/.env"

# A symlink's own mode is 755 on macOS and 777 on Linux, so these fail when the
# check reads the link rather than the file it points to.
mv "$home/.cowork-dev/.env" "$home/.cowork-dev/env.target"
ln -s "$home/.cowork-dev/env.target" "$home/.cowork-dev/.env"

echo "a ~/.cowork-dev/.env that links to a file at mode 600 passes"
run_dev
expect "exits 0" test "$rc" -eq 0
expect "starts Electron" started

echo "a ~/.cowork-dev/.env that links to a file at mode 644 is refused"
chmod 644 "$home/.cowork-dev/env.target"
run_dev
refused "$home/.cowork-dev/.env has mode 644"

rm "$home/.cowork-dev/.env"
mv "$home/.cowork-dev/env.target" "$home/.cowork-dev/.env"
chmod 600 "$home/.cowork-dev/.env"

for name in .env .env.local .env.production .env.production.local; do
  echo "a $name in the cowork checkout is refused"
  touch "$checkout/$name"
  run_dev
  refused "$checkout/$name exists"
  expect "says to move it out" said "move it out of the checkout"
  rm "$checkout/$name"
done

echo "a server .env warns and still starts"
touch "$server/.env"
run_dev
expect "exits 0" test "$rc" -eq 0
expect "warns about it" said "make dev: warning: $server/.env exists"
expect "starts Electron" started
rm "$server/.env"

echo "a run builds in a clean environment and starts with only the factory's settings"
rm -f "$checkout/node_modules/.factory-dev-lock.sha256"
run_dev VITE_MINDS_API_URL=https://api.staging.mindshub.ai OPENAI_API_KEY=sk-test-not-real COWORK_SERVER_REF=x
expect "exits 0" test "$rc" -eq 0
expect "runs uv sync --locked in the server checkout" ran "uv sync --locked @ $server"
expect "fetches Anton tags in its checkout" ran "git -C $anton fetch --tags --no-recurse-submodules origin @ $checkout"
expect "installs the selected Anton into the sidecar environment" ran "uv pip install --python $server/.venv --no-deps --editable $anton @ $checkout"
expect "checks installed dependency bounds" ran "uv pip check --python $server/.venv @ $checkout"
expect "runs npm ci in the cowork checkout" ran "npm ci @ $checkout"
expect "runs npm run build in the cowork checkout" ran "npm run build @ $checkout"
if [[ "$(uname -s)" == "Darwin" ]]; then
  expect "builds the macOS hook client in the cowork checkout" ran "npm run build:factory-hook-client @ $checkout"
fi
expect "skips install-electron while the binary is there" not_ran npx
expect "no build step sees a shell variable outside the allowlist" no_stub_saw_shell_variables
expect "starts Electron on the built main" grep -qxF "dist/main/main/index.js" "$electron_args"
expect "starts Electron with exactly the allowlisted and Factory settings" started_names \
  "COWORK_DESKTOP_SANDBOX COWORK_DEV_HOME COWORK_SERVER_DIR COWORK_SERVER_DISABLE_AUTOUPDATE HOME LANG MINDS_API_HOST PATH SHELL SSH_AUTH_SOCK TMPDIR USER UV_NO_SYNC "
expect "keeps the editable Anton when the sidecar starts" started_with "UV_NO_SYNC=1"
expect "sets the factory home" started_with "COWORK_DEV_HOME=$home/.cowork-factory"
expect "points at production MindsHub" started_with "MINDS_API_HOST=https://api.mindshub.ai"
expect "runs the sidecar from the absolute server path" started_with "COWORK_SERVER_DIR=$server"
expect "turns the server updater off" started_with "COWORK_SERVER_DISABLE_AUTOUPDATE=1"
expect "turns the agent sandbox on" started_with "COWORK_DESKTOP_SANDBOX=on"
expect "keeps the shell's PATH" started_with "PATH=$stubs:/usr/bin:/bin"
expect "keeps the shell's SSH_AUTH_SOCK" started_with "SSH_AUTH_SOCK=$tmp/agent.sock"
expect "keeps the shell's SHELL" started_with "SHELL=/bin/zsh"

echo "a second run skips npm ci until package-lock.json changes"
run_dev
expect "exits 0" test "$rc" -eq 0
expect "skips npm ci" not_ran "npm ci"
expect "still builds" ran "npm run build @ $checkout"
echo '{"lockfileVersion": 3, "changed": true}' >"$checkout/package-lock.json"
run_dev
expect "runs npm ci after the lock changes" ran "npm ci @ $checkout"

echo "a run after another install rewrote node_modules runs npm ci again"
# npm writes node_modules/.package-lock.json on every install. The stamp goes
# back to a fixed date rather than the test sleeping, since older bash compares
# whole seconds.
touch -t 200001010000 "$checkout/node_modules/.factory-dev-lock.sha256"
touch "$checkout/node_modules/.package-lock.json"
run_dev
expect "exits 0" test "$rc" -eq 0
expect "runs npm ci when .package-lock.json is newer than the stamp" ran "npm ci @ $checkout"
run_dev
expect "skips npm ci on the next run" not_ran "npm ci"

echo "a missing Electron binary is fetched"
rm -rf "$checkout/node_modules/electron"
run_dev
expect "exits 0" test "$rc" -eq 0
expect "runs npx install-electron --no" ran "npx install-electron --no @ $checkout"
mark_electron_present

echo "a failed fetch of Anton's tags warns and still starts"
printf 'fetch' >"$fails/git"
run_dev
expect "exits 0" test "$rc" -eq 0
expect "warns about it" said "make dev: warning: couldn't fetch Anton's tags from origin"
expect "still installs the selected Anton" ran "uv pip install --python $server/.venv --no-deps --editable $anton @ $checkout"
expect "still checks installed dependency bounds" ran "uv pip check --python $server/.venv @ $checkout"
expect "starts Electron" started
rm "$fails/git"

echo "a failed dependency check stops the run"
printf 'pip check' >"$fails/uv"
run_dev
expect "fails" test "$rc" -ne 0
expect "builds nothing after it" not_ran npm
expect "starts no Electron" not_started
rm "$fails/uv"

echo "a shell COWORK_DEV_HOME doesn't move the factory home"
run_dev COWORK_DEV_HOME=/tmp/elsewhere
expect "exits 0" test "$rc" -eq 0
expect "starts with the factory home" started_with "COWORK_DEV_HOME=$home/.cowork-factory"
expect "drops the shell's home" not_started_with "COWORK_DEV_HOME=/tmp/elsewhere"

echo "a named run starts with its own home, port and run name"
run_named devruns
expect "exits 0" test "$rc" -eq 0
expect "starts Electron with exactly the plain settings plus the run's name and port" started_names \
  "COWORK_DESKTOP_SANDBOX COWORK_DEV_HOME COWORK_DEV_RUN COWORK_SERVER_DIR COWORK_SERVER_DISABLE_AUTOUPDATE COWORK_SERVER_PORT HOME LANG MINDS_API_HOST PATH SHELL SSH_AUTH_SOCK TMPDIR USER UV_NO_SYNC "
expect "sets the run's own home" started_with "COWORK_DEV_HOME=$home/.cowork-factory-devruns"
expect "names the run" started_with "COWORK_DEV_RUN=devruns"
devruns_port="$(started_port)"
expect "takes a port from 26867 to 26899" in_named_band "$devruns_port"
expect "records the port in the run's home" grep -qxF "$devruns_port" "$home/.cowork-factory-devruns/dev-run-port"
expect "says the run's home, port and app name" said "make dev: run devruns: home $home/.cowork-factory-devruns, sidecar port $devruns_port, app \"MindsHub Cowork (Dev devruns)\""
expect "still points at production MindsHub" started_with "MINDS_API_HOST=https://api.mindshub.ai"
expect "leaves the plain home alone" test ! -e "$home/.cowork-factory"

echo "a named run takes its recorded port again"
run_named devruns
expect "exits 0" test "$rc" -eq 0
expect "takes the same port" test "$(started_port)" = "$devruns_port"

echo "two named runs share no home and no port, and the plain run takes neither"
run_named eng5500
expect "exits 0" test "$rc" -eq 0
eng5500_port="$(started_port)"
expect "sets its own home" started_with "COWORK_DEV_HOME=$home/.cowork-factory-eng5500"
expect "names its own run" started_with "COWORK_DEV_RUN=eng5500"
expect "takes a port from 26867 to 26899" in_named_band "$eng5500_port"
expect "takes another port than the first named run" test "$eng5500_port" != "$devruns_port"
run_dev
expect "the plain run exits 0" test "$rc" -eq 0
expect "the plain run keeps its home" started_with "COWORK_DEV_HOME=$home/.cowork-factory"
expect "the plain run sets no run name" not_started_with "COWORK_DEV_RUN=devruns"
expect "the plain run sets no port of its own" test -z "$(started_port)"

echo "a named run skips a port something listens on"
rm -rf "$home/.cowork-factory-eng5500"
# The lowest free port in the band is the next one taken; hold it first.
held=""
for ((port = 26867; port <= 26899; port++)); do
  if [[ "$port" != "$devruns_port" ]] && ! (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then held="$port"; break; fi
done
python3 -c 'import socket, sys, time; s = socket.socket(); s.bind(("127.0.0.1", int(sys.argv[1]))); s.listen(); time.sleep(30)' "$held" &
listener=$!
for _ in 1 2 3 4 5 6 7 8 9 10; do (exec 3<>"/dev/tcp/127.0.0.1/$held") 2>/dev/null && break; sleep 0.2; done
run_named eng5500
kill "$listener" 2>/dev/null || true
wait "$listener" 2>/dev/null || true
expect "exits 0" test "$rc" -eq 0
expect "takes a port other than the held $held" test "$(started_port)" != "$held"
expect "takes a port from 26867 to 26899" in_named_band "$(started_port)"

for name in Devruns dev_runs -devruns devruns- "dev runs" ../x aaaaaaaaaaaaaaaaaaaaa ""; do
  echo "the run name '$name' is refused"
  # A listing, not a test -e: macOS folders ignore case, so Devruns finds devruns.
  homes_before="$(ls -A "$home")"
  run_named "$name"
  refused "RUN=$name is not a run name"
  expect "makes no home for it" test "$(ls -A "$home")" = "$homes_before"
done

echo "--run with no name is refused"
set +e
(cd "$tmp" && env -i "${base_env[@]}" "$checkout/scripts/factory-dev.sh" --run >"$tmp/stdout" 2>"$tmp/stderr")
rc=$?
set -e
expect "fails" test "$rc" -ne 0
expect "says the usage" said "make dev: refused: usage: scripts/factory-dev.sh [--run <name>]"

echo "a shell COWORK_DEV_RUN is refused, on a plain run and a named one"
: >"$calls"
run_dev COWORK_DEV_RUN=devruns
refused "the shell sets COWORK_DEV_RUN"
run_named devruns COWORK_DEV_RUN=other
refused "the shell sets COWORK_DEV_RUN"

echo "a shell COWORK_SERVER_PORT is refused on a named run"
run_named devruns COWORK_SERVER_PORT=26870
refused "the shell sets COWORK_SERVER_PORT"

echo "a shell COWORK_DEV_HOME doesn't move a named run's home"
run_named devruns COWORK_DEV_HOME=/tmp/elsewhere
expect "exits 0" test "$rc" -eq 0
expect "starts with the run's home" started_with "COWORK_DEV_HOME=$home/.cowork-factory-devruns"

echo "a recorded port outside 26867 to 26899 is refused"
printf '26866\n' >"$home/.cowork-factory-devruns/dev-run-port"
run_named devruns
refused "$home/.cowork-factory-devruns/dev-run-port holds \"26866\", not a port from 26867 to 26899"
printf 'x\n' >"$home/.cowork-factory-devruns/dev-run-port"
run_named devruns
refused "$home/.cowork-factory-devruns/dev-run-port holds \"x\""

echo "a recorded port that another named run's home also records is refused"
cp "$home/.cowork-factory-eng5500/dev-run-port" "$home/.cowork-factory-devruns/dev-run-port"
run_named devruns
refused "$home/.cowork-factory-devruns/dev-run-port names port $(cat "$home/.cowork-factory-eng5500/dev-run-port"), which another named run's home also records"
printf '%s\n' "$devruns_port" >"$home/.cowork-factory-devruns/dev-run-port"

echo "a named run with every port recorded by others is refused"
for ((port = 26867; port <= 26899; port++)); do
  mkdir -p "$home/.cowork-factory-full$port"
  printf '%s\n' "$port" >"$home/.cowork-factory-full$port/dev-run-port"
done
run_named latecomer
refused "every port from 26867 to 26899 is recorded by another named run or in use"
expect "makes no home for it" test ! -e "$home/.cowork-factory-latecomer"
rm -rf "$home"/.cowork-factory-full*

echo
if ((failures)); then
  printf '%s check(s) failed\n' "$failures"
  exit 1
fi
echo "all checks passed"
