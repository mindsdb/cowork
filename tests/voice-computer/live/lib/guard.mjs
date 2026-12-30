// The case guard (ENG-5836, after a live run's TextEdit window went full screen in a Space of its own
// and unhid one of the person's windows). A world is `space world`'s JSON: Space ids and every normal
// window's id, pid, Spaces and whether it is on screen (no titles). The person's windows are those of
// processes that were running when the set began, other than the app under test: any change to one of
// them, a new window of theirs, or a new Space fails the case and stops the set.
import { execFileSync } from 'node:child_process';
import { SPACE_BIN } from './paths.mjs';

export function readWorld(bin = SPACE_BIN) {
  return JSON.parse(execFileSync(bin, ['world'], { encoding: 'utf8', timeout: 10_000 }));
}

/** What changed for the person between two worlds; [] when nothing. `ownerPids`: their processes. */
export function worldChanges(before, after, ownerPids) {
  const out = [];
  const had = new Set(before.spaces);
  for (const s of after.spaces) if (!had.has(s)) out.push(`a new Space appeared (${s})`);
  const was = new Map(before.windows.map((w) => [w.id, w]));
  for (const w of after.windows) {
    if (!ownerPids.has(w.pid)) continue;
    const b = was.get(w.id);
    if (!b) { out.push(`a new window of pid ${w.pid}`); continue; }
    if (b.on !== w.on) out.push(`window ${w.id} of pid ${w.pid} ${w.on ? 'appeared' : 'disappeared'}`);
    else if ([...b.spaces].sort().join() !== [...w.spaces].sort().join()) out.push(`window ${w.id} of pid ${w.pid} changed Space`);
  }
  return out;
}

/** The person's processes: those with windows when the set began, other than the app under test. */
export function ownerPidsOf(world, appPids) {
  return new Set(world.windows.map((w) => w.pid).filter((p) => !appPids.has(p)));
}

/** The app under test's processes: every one whose command line is in this worktree. */
export function appPidsNow(root) {
  return new Set(execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n')
    .filter((l) => l.includes(root)).map((l) => Number(l.trim().split(/\s+/)[0])).filter(Boolean));
}
