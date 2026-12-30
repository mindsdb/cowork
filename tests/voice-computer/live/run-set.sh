#!/bin/zsh
# The live voice computer evals (ENG-5836): one set of cases on this checkout, start to finish.
#   tests/voice-computer/live/run-set.sh --label baseline --cases S1,S7,H1,A1 [--reps 2]
#   tests/voice-computer/live/run-set.sh --label x1 --dataset x1-commands [--reps 2]
#
# Needs: macOS, an EMPTY desktop to run on (the harness checks that its own windows are in front
# and stops otherwise), Accessibility and Screen Recording for the terminal that runs it, Chrome,
# and a cowork-server checkout (COWORK_SERVER_DIR). It drives the screen: never run it while
# someone uses the Mac.
#
# What it touches: only windows it opens (a Terminal window, Chrome tabs on file:// pages in its
# run folder, TextEdit on run-folder files). The clipboard is saved before each run and put back
# after; it is never logged. It stops only the processes it started (by their recorded pids).
#
# Env: COWORK_SERVER_DIR (required), COWORK_DEV_HOME (default ~/.cowork-dev-voice-evals),
#      MINDS_API_HOST / VITE_MINDS_API_URL (the cloud the app signs in to), CDP_PORT (9341),
#      VITE_RENDERER_PORT (5193), COWORK_SERVER_PORT (26910), HARNESS_RUN_ROOT,
#      HARNESS_SPACE (the empty desktop's Space id: the set runs only there).
set -e
HERE=${0:A:h}
REPO=${HERE:h:h:h}
LABEL=set; CASES=; DATASET=; REPS=2
while (( $# )); do
  case $1 in
    --label) LABEL=$2; shift 2;; --cases) CASES=$2; shift 2;; --dataset) DATASET=$2; shift 2;; --reps) REPS=$2; shift 2;;
    *) echo "unknown arg $1"; exit 2;;
  esac
done
[[ -n $CASES || -n $DATASET ]] || { echo "need --cases or --dataset"; exit 2; }
: ${COWORK_SERVER_DIR:?set COWORK_SERVER_DIR to a cowork-server checkout}
export COWORK_DEV_HOME=${COWORK_DEV_HOME:-$HOME/.cowork-dev-voice-evals}
export CDP_PORT=${CDP_PORT:-9341} VITE_RENDERER_PORT=${VITE_RENDERER_PORT:-5193} COWORK_SERVER_PORT=${COWORK_SERVER_PORT:-26910}
ROOT=${HARNESS_RUN_ROOT:-${TMPDIR:-/tmp}/cowork-voice-runs}
export HARNESS_RUN_ROOT=$ROOT
RUN_DIR=$ROOT/run-$(openssl rand -hex 4)
mkdir -p $RUN_DIR/rec $RUN_DIR/web $ROOT/bin
cp $HERE/web/*.html $HERE/web/notes-fixture.txt $RUN_DIR/web/
cp $HERE/web/person.txt $RUN_DIR/person.txt

# Refuse when the screen is locked, or the ports are someone else's.
if ioreg -n Root -d1 | grep -q '"CGSSessionScreenIsLocked"=Yes'; then echo "the screen is locked"; exit 3; fi
for p in $VITE_RENDERER_PORT $COWORK_SERVER_PORT $CDP_PORT; do
  if lsof -nP -iTCP:$p -sTCP:LISTEN >/dev/null 2>&1; then echo "port $p is in use by something else; not touching it"; exit 3; fi
done

# The harness's tools (pointer, clipboard save and restore, the Space id).
[[ $ROOT/bin/hands -nt $HERE/tools/hands.swift ]] || swiftc -O -o $ROOT/bin/hands $HERE/tools/hands.swift
[[ $ROOT/bin/space -nt $HERE/tools/space.swift ]] || swiftc -O -o $ROOT/bin/space $HERE/tools/space.swift
# HARNESS_SPACE: the empty desktop's Space id to run on. The set starts only there (checked after the app is up).
on_space() { [[ -z $HARNESS_SPACE ]] && return 0; [[ $($ROOT/bin/space go $HARNESS_SPACE) == $HARNESS_SPACE ]]; }

# The dev app, with CDP for the driver and the recording folder on.
(
  cd $REPO
  (cd native/computer-helper && swift build)
  export VITE_RENDERER_URL=http://localhost:$VITE_RENDERER_PORT COWORK_SERVER_DIR PYTHONPATH=$COWORK_SERVER_DIR UV_NO_SYNC=1
  export COWORK_COMPUTER_DRY_RUN=0 COWORK_VOICE_RECORD_DIR=$RUN_DIR/rec COWORK_VOICE_RECORD_TEXT=1
  npx tsc -p tsconfig.main.json
  exec npx concurrently -k "npx tsc -p tsconfig.main.json --watch --preserveWatchOutput" \
    "npx vite dev src/renderer --port $VITE_RENDERER_PORT --strictPort" \
    "sleep 4 && VITE_DEV=1 npx electron dist/main/main/index.js --user-data-dir=$COWORK_DEV_HOME/electron --remote-debugging-port=$CDP_PORT --autoplay-policy=no-user-gesture-required"
) > $RUN_DIR/app.log 2>&1 &
APP=$!
echo $APP > $RUN_DIR/app.pid
tree() { local p=$1; echo $p; for c in $(pgrep -P $p 2>/dev/null); do tree $c; done; }
stop_app() {
  # Only the tree this script started, by pid.
  local pids=($(tree $APP))
  kill -TERM ${pids[@]} 2>/dev/null || true
}
trap stop_app EXIT

node $HERE/wait-ready.mjs $CDP_PORT 240000
on_space || { echo "not on the harness desktop $HARNESS_SPACE: stopping"; exit 4; }
if [[ -n $DATASET ]]; then
  node $HERE/run-cases.mjs --run-dir $RUN_DIR --dataset $DATASET --reps $REPS --label $LABEL --port $CDP_PORT | tee $RUN_DIR/$LABEL.log
else
  node $HERE/run.mjs --run-dir $RUN_DIR --scenarios $CASES --reps $REPS --label $LABEL --port $CDP_PORT | tee $RUN_DIR/$LABEL.log
fi
echo "run folder: $RUN_DIR"
