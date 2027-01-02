import { expect, it } from 'vitest';
import type { PageVersion, PageVersionRun } from './pages';
import { versionEntries } from './versionEntries';

/* Versions `head` down to 1, as the sidecar lists them. */
const versionsFrom = (head: number): PageVersion[] => Array.from({ length: head }, (_, index) => ({
  page_id: 'p1', version: head - index, sha256: 'sha', base_version: head - index - 1 || null,
  actor: { kind: 'user', id: 'owner' }, summary: null, restored_from: null, created_at: '2026-12-04T22:41:00Z',
}));

const run = (first: number, last: number, base = first - 1): PageVersionRun => (
  { first_version: first, last_version: last, base_version: base });

const shown = (head: number, runs: PageVersionRun[]) => versionEntries(versionsFrom(head), runs)
  .map(entry => [entry.first, entry.version.version, entry.run?.base_version ?? null]);

it('shows each run as its latest version, and every version outside a run as itself', () => {
  expect(shown(8, [run(7, 8), run(2, 5, 1)])).toEqual([[7, 8, 6], [6, 6, null], [2, 5, 1], [1, 1, null]]);
});

it('keeps two runs side by side, as a wait between them leaves them, and a run of one', () => {
  expect(shown(5, [run(5, 5), run(2, 4)])).toEqual([[5, 5, 4], [2, 4, 1], [1, 1, null]]);
});

it('lists every version of a page with no runs, and nothing for a page with no version', () => {
  expect(shown(2, [])).toEqual([[2, 2, null], [1, 1, null]]);
  expect(shown(0, [])).toEqual([]);
});
