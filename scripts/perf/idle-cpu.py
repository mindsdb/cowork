#!/usr/bin/env python3
"""Idle CPU of a running Cowork, by process group, while nothing changes on screen.

    python3 scripts/perf/idle-cpu.py <electron main pid> [seconds]

Reads each process's cumulative CPU time from `ps` at the start and the end,
so a short spike between two samples still counts, and prints the average CPU
per group in percent of one core: Electron's main, renderer, GPU, pty hosts and
other helpers, the sidecar (the Python process tree under Electron) with its
Library watcher apart, the
agents (stand-in or real `claude` and their children), and everything else in
the tree. Exits 2 when the pid is gone.
"""

import subprocess
import sys
import time
from collections import defaultdict


def snapshot() -> dict[int, tuple[int, float, str]]:
    out = subprocess.run(["ps", "-Ao", "pid=,ppid=,time=,command="], capture_output=True, text=True, check=True).stdout
    rows: dict[int, tuple[int, float, str]] = {}
    for line in out.splitlines():
        parts = line.split(None, 3)
        if len(parts) < 4:
            continue
        pid, ppid, cpu, command = int(parts[0]), int(parts[1]), parts[2], parts[3]
        rows[pid] = (ppid, seconds(cpu), command)
    return rows


def seconds(text: str) -> float:
    days, _, clock = text.rpartition("-")
    total = 0.0
    for part in clock.split(":"):
        total = total * 60 + float(part)
    return total + (int(days) * 86400 if days else 0)


def tree(rows: dict[int, tuple[int, float, str]], root: int) -> set[int]:
    children: dict[int, list[int]] = defaultdict(list)
    for pid, (ppid, _, _) in rows.items():
        children[ppid].append(pid)
    found, stack = set(), [root]
    while stack:
        pid = stack.pop()
        if pid in found:
            continue
        found.add(pid)
        stack.extend(children[pid])
    return found


def group(pid: int, root: int, rows: dict[int, tuple[int, float, str]]) -> str:
    command = rows[pid][2]
    if pid == root:
        return "electron main"
    if "--type=renderer" in command:
        return "electron renderer"
    if "--type=gpu-process" in command:
        return "electron gpu"
    if "--type=utility" in command and "node.mojom.NodeService" in command:
        return "electron utility (pty hosts and helpers)"
    if "--type=" in command:
        return "electron other"
    lineage, current = [], pid
    while current in rows and current != root:
        lineage.append(rows[current][2])
        current = rows[current][0]
    if any("standin-claude" in text or text.rstrip().endswith("/claude") or "/claude " in text for text in lineage):
        return "agents"
    if "library_watch_child" in command:
        return "sidecar: Library watcher"
    if any("cowork-server" in text or "uvicorn" in text or "python" in text.lower() for text in lineage):
        return "sidecar"
    return "other"


def main() -> int:
    root = int(sys.argv[1])
    span = float(sys.argv[2]) if len(sys.argv) > 2 else 60.0
    first = snapshot()
    if root not in first:
        print(f"pid {root} is not running", file=sys.stderr)
        return 2
    start = time.monotonic()
    time.sleep(span)
    elapsed = time.monotonic() - start
    last = snapshot()
    totals: dict[str, float] = defaultdict(float)
    counts: dict[str, int] = defaultdict(int)
    for pid in tree(last, root):
        used = last[pid][1] - (first[pid][1] if pid in first and first[pid][2] == last[pid][2] else 0.0)
        name = group(pid, root, last)
        totals[name] += used
        counts[name] += 1
    for name in sorted(totals, key=totals.get, reverse=True):
        print(f"{name:45s} {100 * totals[name] / elapsed:6.1f}%  ({counts[name]} processes)")
    print(f"{'total':45s} {100 * sum(totals.values()) / elapsed:6.1f}%  over {elapsed:.0f} s")
    return 0


if __name__ == "__main__":
    sys.exit(main())
