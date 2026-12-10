/* The sideload lock's both-ways table: every start the sidecar can make, at
   this commit, with the outcome each cell must have. The same cells ran at
   the commit before the lock (captureSideload in
   tests/helpers/permissionBothWays.ts); that commit passes the flags to every
   start. */
import { describe, expect, it } from 'vitest';
import { captureSideload, type SideloadCell, type SideloadOutcome } from '../../../tests/helpers/permissionBothWays';

/* What the cell must do here: the agent's tools, and the warning first where
   it starts without them. */
function expected(cell: SideloadCell): Partial<SideloadOutcome> {
  const { locked, folder, agent, start } = cell;
  if (folder === 'private_question' && agent !== 'start_work') return { refused: 'never: the sidecar gives this agent no such folder' };
  if (agent === 'build' && folder !== 'repository_worktree') {
    return start === 'first' ? { refused: 'agent_writes_code', warned: false } : { refused: 'never: the sidecar refused the first start' };
  }
  if (!locked) return { refused: null, tools: 'flags', exitsAtStart: false, warned: false };
  if (folder === 'project_folder') return { refused: null, tools: 'none', exitsAtStart: false, warned: start === 'first' };
  return { refused: null, tools: 'local_entry', exitsAtStart: false, toolsOnDisk: true, warned: false };
}

describe('the sideload lock, both ways', () => {
  it('gives every agent the sidecar starts its tools, or warns first where it starts without them', async () => {
    const rows = await captureSideload();
    if (process.env.SIDELOAD_BOTH_WAYS_OUT) {
      const { writeFileSync } = await import('node:fs');
      writeFileSync(process.env.SIDELOAD_BOTH_WAYS_OUT, JSON.stringify(rows, null, 1));
    }
    for (const { cell, outcome } of rows) {
      expect({ cell, outcome }).toEqual({ cell, outcome: expect.objectContaining(expected(cell)) });
    }
  }, 120_000);
});
