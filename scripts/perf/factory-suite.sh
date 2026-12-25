#!/bin/bash
# factory-suite.sh <debug port> <label> <project> [electron main pid]
# The whole Factory lag measurement on a running Cowork with a debugging port:
# the action table (factory-lag.mjs), and on a project with agents whose work
# items are named "Run 1:" to "Run 6:" and a work item "Long description
# sample", the renderer's idle profile and clicks while those agents' kept
# terminals are hidden (idle-renderer.mjs, click-probe.mjs). With the main
# pid, also 60 s of idle CPU per process (idle-cpu.py). Results go to
# perf-results/<label>-*. PERF_PARTS=idle runs only the idle parts, and
# PERF_PARTS=actions only the action table: take every project's idle part
# first, since each Start leaves the sidecar removing its folders for a while.
# LAG_SKIP names actions to leave out (factory-lag.mjs).
set -euo pipefail
PORT=$1; LABEL=$2; PROJECT=$3; PID=${4:-}; PARTS=${PERF_PARTS:-all}
HERE="$(cd "$(dirname "$0")" && pwd -P)"
export LAG_PROJECT="$PROJECT"
mkdir -p perf-results
node "$HERE/drive.mjs" "$PORT" eval 'location.reload()' >/dev/null
sleep 8
node "$HERE/select-project.mjs" "$PORT" "$PROJECT"
agents=$(node "$HERE/drive.mjs" "$PORT" eval "[...document.querySelectorAll('*')].some(e => e.checkVisibility() && /^Run 1:/.test(e.textContent))" | tr -d '"')
idle=false; actions=false
[[ "$PARTS" != "actions" ]] && idle=true
[[ "$PARTS" != "idle" ]] && actions=true
if [[ "$agents" == "true" ]]; then
  if $idle; then
    node "$HERE/open-agents.mjs" "$PORT" 6 >/dev/null
    node "$HERE/drive.mjs" "$PORT" eval "(() => { [...document.querySelectorAll('button, a, [role=button], [data-index]')].find(e => e.checkVisibility() && e.textContent.includes('Long description sample'))?.click(); return 1; })()" >/dev/null
    sleep 2
    # The renderer's profile holds the window over the debugging port for the
    # whole CPU sample: a window that nothing holds and that other windows
    # cover draws nothing, while the window a person watches draws.
    if [[ -n "$PID" ]]; then python3 "$HERE/idle-cpu.py" "$PID" 60 > "perf-results/$LABEL-idle-cpu.txt" & fi
    node "$HERE/idle-renderer.mjs" "$PORT" 62 | tee "perf-results/$LABEL-idle-renderer.txt"
    wait
    if [[ -n "$PID" ]]; then cat "perf-results/$LABEL-idle-cpu.txt"; fi
    node "$HERE/click-probe.mjs" "$PORT" "$LABEL-click-probe" 60
  fi
  if $actions; then
    node "$HERE/open-agents.mjs" "$PORT" 6 >/dev/null
    node "$HERE/factory-lag.mjs" "$PORT" "$LABEL" 5
  fi
else
  if $idle && [[ -n "$PID" ]]; then python3 "$HERE/idle-cpu.py" "$PID" 60 | tee "perf-results/$LABEL-idle-cpu.txt"; fi
  if $actions; then
    node "$HERE/factory-lag.mjs" "$PORT" "$LABEL" 5 "kind menu: open,kind menu: pick Small fix,kind menu: pick Feature,mode menu: open,model menu: open,effort menu: open,paste a Linear URL,press Start,go to Inbox,go to Agents,go to Library,back to New work item"
  fi
fi
