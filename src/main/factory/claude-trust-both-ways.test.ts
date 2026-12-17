import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

import {
  ANSWER_SETS, EXTRA_FOLDERS, REPOSITORIES, TRUST_SHAPES, WORKING_REPOSITORY, answersFor, captureTrustLaunches,
  type TrustLaunch, type TrustLaunches,
} from '../../../tests/helpers/claudeTrustBothWays';

/* Claude Code folder trust, both ways (tests/helpers/claudeTrustBothWays.ts).
   The base column is the same module's run at 683d702c5, the commit this
   feature branched from, in the fixture below. */
const base = JSON.parse(readFileSync(join(__dirname, '__fixtures__', 'claude-trust-launches-683d702c5.json'), 'utf8')) as TrustLaunches;

const worktree = (repository: string) => `<root>/worktrees/${repository}`;
const checkout = (repository: string) => `<root>/checkouts/${repository}`;

function addDirs(args: readonly string[] | null): string[] {
  return (args ?? []).flatMap((arg, at, all) => (at > 0 && all[at - 1] === '--add-dir' ? [arg] : []));
}

function withoutAddDirs(args: readonly string[] | null): string[] {
  return (args ?? []).filter((arg, at, all) => arg !== '--add-dir' && all[at - 1] !== '--add-dir');
}

/* The folders a Claude Code tab goes without: on a go, each declined
   repository's worktree but the one it works in, and each declined extra
   folder; on a restore, each declined extra folder, since its worktrees are
   the row's, which the go already wrote without a declined repository's. */
function leftOff(launch: TrustLaunch): string[] {
  if (launch.shape.startsWith('codex_')) return [];
  const answers = answersFor(launch.answers);
  const repositories = launch.shape === 'claude_go'
    ? answers.declined_resources.filter((repository) => repository !== WORKING_REPOSITORY).map(worktree)
    : [];
  return [...repositories, ...answers.declined_folders];
}

/* The roots a launch records trust for: on a Claude Code go, each trusted
   repository's main checkout and each trusted extra folder; on a restore,
   each trusted extra folder. */
function trustedRoots(launch: TrustLaunch): string[] {
  if (launch.shape.startsWith('codex_')) return [];
  const answers = answersFor(launch.answers);
  const repositories = launch.shape === 'claude_go' ? answers.trusted_resources.map(checkout) : [];
  return [...repositories, ...answers.trusted_folders];
}

describe('Claude Code folder trust, both ways', () => {
  let head: TrustLaunches;
  beforeAll(async () => { head = await captureTrustLaunches('head'); }, 120_000);
  const pairs = () => base.launches.map((before, at) => ({ before, after: head.launches[at] }));

  it('holds every launch at the base, each with all seventeen repositories and both extra folders, and no trust written', () => {
    expect(base.commit).toBe('683d702c5');
    expect(base.launches.map((launch) => [launch.shape, launch.answers]))
      .toEqual(ANSWER_SETS.flatMap((set) => TRUST_SHAPES.map((shape) => [shape, set])));
    for (const launch of base.launches) {
      expect(launch.result).toBe('launched');
      expect(addDirs(launch.args)).toEqual([...REPOSITORIES.slice(1).map(worktree), ...EXTRA_FOLDERS]);
      expect(launch.trustWrites).toEqual([]);
    }
  });

  it("leaves off a Claude Code tab only the folders the person declined, and changes nothing else in any launch", () => {
    for (const { before, after } of pairs()) {
      const dropped = leftOff(before);
      const where = `${before.shape} with ${before.answers}`;
      expect([after.shape, after.answers, after.result], where).toEqual([before.shape, before.answers, 'launched']);
      expect(after.cwd, where).toBe(before.cwd);
      expect(addDirs(after.args), where).toEqual(addDirs(before.args).filter((folder) => !dropped.includes(folder)));
      expect(withoutAddDirs(after.args), where).toEqual(withoutAddDirs(before.args));
      expect(after.row?.extra_dirs, where).toEqual(before.row?.extra_dirs.filter((folder) => !dropped.includes(folder)));
      expect(after.rulesExtraDirs, where).toEqual(before.rulesExtraDirs);
    }
  });

  it("records trust only for the roots of folders the person trusted, in the tab's own config file", () => {
    for (const { after } of pairs()) {
      const roots = trustedRoots(after);
      const where = `${after.shape} with ${after.answers}`;
      expect(after.trustWrites, where).toEqual(roots.length === 0 ? [] : [{ configFile: '<root>/home/.claude.json', roots }]);
    }
  });

  /* The run in numbers: of the 432 folders the 24 launches name, the head
     leaves off the 8 the person declined where a Claude Code tab can go
     without them, and no other. */
  it('drops 8 of 432 folders, every one of them declined, and writes 57 roots, every one of them trusted', () => {
    const named = pairs().reduce((sum, { before }) => sum + addDirs(before.args).length, 0);
    const dropped = pairs().reduce((sum, { before, after }) => sum + addDirs(before.args).length - addDirs(after.args).length, 0);
    const roots = head.launches.reduce((sum, launch) => sum + launch.trustWrites.reduce((count, write) => count + write.roots.length, 0), 0);
    expect({ named, dropped, roots }).toEqual({ named: 432, dropped: 8, roots: 57 });
  });
});
