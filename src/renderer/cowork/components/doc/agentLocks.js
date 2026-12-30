// Blocks the person asked the agent to edit ("Edit with agent"): read-only,
// with a spinner, until the agent's write lands on them or the request's turn
// is over. Kept per doc outside any pane, so the lock taken in the library's
// preview shows on the same doc docked beside its chat. In a doc edited
// together the others see it too, and theirs are here (coedit/docSession); it
// goes with the tab that took it. The server's stale guard (if_rev) still
// keeps the agent's write and a person's apart.
import { useSyncExternalStore } from 'react';

const NONE = new Set();
// The longest a lock is held, whatever happens to its request: past the
// 30 minutes the app waits on a request's turn (sendUntilTurnEnd).
export const LOCK_MAX_MS = 31 * 60_000;
const locks = new Map(); // artifactId -> [{ blockIds: Set, at }]
const elsewhere = new Map(); // artifactId -> ids others' agents have in hand
const snapshots = new Map(); // artifactId -> Set of locked ids, one object per change
const listeners = new Set();

function changed(artifactId) {
  const held = (locks.get(artifactId) || []).filter((l) => l.blockIds.size);
  if (held.length) locks.set(artifactId, held);
  else locks.delete(artifactId);
  const ids = [...ownLocked(artifactId), ...(elsewhere.get(artifactId) || [])];
  snapshots.set(artifactId, ids.length ? new Set(ids) : NONE);
  listeners.forEach((fn) => fn());
}

/** The blocks this tab's requests hold. */
export const ownLocked = (artifactId) => [...new Set((locks.get(artifactId) || []).flatMap((l) => [...l.blockIds]))];

/** The blocks others' requests hold, all of them. */
export function setLockedElsewhere(artifactId, blockIds) {
  if (String(blockIds) === String(elsewhere.get(artifactId) || [])) return;
  if (blockIds.length) elsewhere.set(artifactId, blockIds);
  else elsewhere.delete(artifactId);
  changed(artifactId);
}

/** Lock `blockIds` of the doc; returns the release, safe to call more than once. */
export function lockBlocks(artifactId, blockIds) {
  const lock = { blockIds: new Set(blockIds), at: Date.now() };
  if (!artifactId || !lock.blockIds.size) return () => {};
  locks.set(artifactId, [...(locks.get(artifactId) || []), lock]);
  changed(artifactId);
  const release = () => {
    clearTimeout(timer);
    const list = locks.get(artifactId);
    if (!list?.includes(lock)) return;
    locks.set(artifactId, list.filter((l) => l !== lock));
    changed(artifactId);
  };
  const timer = setTimeout(release, LOCK_MAX_MS);
  return release;
}

/** Release each locked id `gone(id, lock)` names. */
function releaseWhere(artifactId, gone) {
  let any = false;
  for (const lock of locks.get(artifactId) || []) {
    for (const id of lock.blockIds) {
      if (gone(id, lock)) { lock.blockIds.delete(id); any = true; }
    }
  }
  if (any) changed(artifactId);
}

/**
 * Release what the agent wrote: `written` is `{ blockId: when }` (useDoc's
 * flash). A write from before a lock was taken (the agent busy with an earlier
 * request) does not release it.
 */
export function releaseWritten(artifactId, written) {
  releaseWhere(artifactId, (id, lock) => written[id] >= lock.at);
}

/** Release blocks no longer in `doc` (the agent replaced or deleted them, their tab went). */
export function releaseMissing(artifactId, doc) {
  if (!doc) return;
  releaseWhere(artifactId, (id) => !doc.tabs.some((t) => t.blocks.some((b) => b.id === id)));
}

export function lockedBlocks(artifactId) {
  return snapshots.get(artifactId) || NONE;
}

/** Ids of the ops' blocks: those an edit changes, moves or deletes. */
export function opsBlockIds(ops) {
  return (ops || []).flatMap((op) => {
    switch (op.op) {
      case 'update':
      case 'text':
      case 'split': return [op.id];
      case 'merge': return [op.from, op.to];
      case 'delete': return op.target;
      case 'replace': return [op.target];
      case 'move': return op.ids;
      default: return op.table ? [op.table] : [];
    }
  });
}

/** Whether `ops` would change a block in `locked`. */
export function touchesLocked(ops, locked) {
  return locked.size > 0 && opsBlockIds(ops).some((id) => locked.has(id));
}

export function subscribeLocks(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The doc's locked block ids, re-rendering as they change. */
export function useLockedBlocks(artifactId) {
  return useSyncExternalStore(subscribeLocks, () => lockedBlocks(artifactId));
}
