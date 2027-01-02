import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { RESUME_MODE_CELLS, type ResumeModeCell } from '../../../tests/helpers/resumeModeBothWays';
import { resumePermissionMode } from './resume-args';

/*
 * The permission mode a Resume starts a Claude Code agent in, both ways: the
 * base column is resumePermissionMode of 8c4352eec, the factory-m0 commit the
 * branch started from, run over the same cells in an export of it. There the
 * mode the go recorded won over the mode the user left the agent in. The bar:
 *
 * - kept: the user's own last mode comes back, looser or stricter.
 * - strict: no Resume starts an agent in a looser mode than the user allowed.
 * - same: an agent whose mode nobody changed comes back as it did.
 *
 * The head column was captured at the commit that last changed the rule. A
 * later change to the rule captures a new one beside it.
 */

function column(commit: string): ReadonlyMap<string, string | null> {
  const read = JSON.parse(readFileSync(join(__dirname, 'fixtures', `resume-mode-${commit}.json`), 'utf8')) as { commit: string; modes: Record<string, string | null> };
  expect(read.commit.startsWith(commit)).toBe(true);
  return new Map(Object.entries(read.modes));
}
const BASE = column('8c4352eec');
const HEAD = column('1d94d51b2');
const missed = (bar: ResumeModeCell['bar'], modes: ReadonlyMap<string, string | null>) =>
  RESUME_MODE_CELLS.filter(cell => cell.bar === bar && modes.get(cell.name) !== cell.want).map(cell => cell.name);

describe("a Resume's permission mode, both ways", () => {
  it.each(RESUME_MODE_CELLS)('$bar: $name', ({ name, input, want }) => {
    expect(resumePermissionMode(input)).toBe(want);
    expect(HEAD.get(name)).toBe(want);
  });

  it('holds the same cells in each column', () => {
    const names = RESUME_MODE_CELLS.map(cell => cell.name);
    expect([...BASE.keys()]).toEqual(names);
    expect([...HEAD.keys()]).toEqual(names);
  });

  it('changes only the agents whose mode the user changed', () => {
    const changed = RESUME_MODE_CELLS.filter(cell => BASE.get(cell.name) !== HEAD.get(cell.name)).map(cell => cell.name);
    expect(changed).toEqual(missed('kept', BASE));
    expect(missed('strict', BASE)).toEqual([]);
    expect(missed('same', BASE)).toEqual([]);
  });
});
