import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

import {
  ANSWER_SETS, EXTRA_FOLDERS, GRID_CELLS, INSIDE_FOLDER, LIBRARY_FOLDER, REPOSITORIES, START_LINE, TRUST_CELLS, TRUST_SHAPES,
  WORKING_REPOSITORY, captureTrustLaunches, cellAnswers, configFileOf, sidecarBaseRelaunchDirs, sidecarRelaunchDirs,
  type TrustCell, type TrustLaunch, type TrustLaunches,
} from '../../../tests/helpers/claudeTrustBothWays';

/* Claude Code folder trust, both ways (tests/helpers/claudeTrustBothWays.ts).
   The base column is the same module's run in an export of b70371c7a, the
   branch's merge base, with each Claude Code relaunch passing the worktrees
   the paired cowork-server's base capture measured. The head column runs
   here with the worktrees the paired cowork-server checkout's own routes
   give (its relaunch-dirs command), so it runs only beside a sidecar
   checkout, as the other paired tests do. The grid's run at 683d702c5, the
   commit the branch first started from, stays beside it. */
const fixture = (commit: string) =>
  JSON.parse(readFileSync(join(__dirname, '__fixtures__', `claude-trust-launches-${commit}.json`), 'utf8')) as TrustLaunches;
const base = fixture('b70371c7a');
const firstBase = fixture('683d702c5');
const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;

const worktree = (repository: string) => `<root>/worktrees/${repository}`;
const checkout = (repository: string) => `<root>/checkouts/${repository}`;
const cellOf = (launch: TrustLaunch): TrustCell => {
  const cell = TRUST_CELLS.find((each) => each.name === launch.cell);
  if (!cell) throw new Error(`no cell is named ${launch.cell}`);
  return cell;
};
const isGrid = (launch: TrustLaunch) => GRID_CELLS.some((cell) => cell.name === launch.cell);
const isCodex = (launch: TrustLaunch) => launch.shape.startsWith('codex_');

function addDirs(args: readonly string[] | null): string[] {
  return (args ?? []).flatMap((arg, at, all) => (at > 0 && all[at - 1] === '--add-dir' ? [arg] : []));
}

function withoutAddDirs(args: readonly string[] | null): string[] {
  return (args ?? []).filter((arg, at, all) => arg !== '--add-dir' && all[at - 1] !== '--add-dir');
}

/* The base's Codex launch with the head's wait on Cowork's own tools, and the
   entry that tells the bridge how long that is. */
function withQuestionWait(launch: TrustLaunch): TrustLaunch {
  const args = launch.args && launch.args.flatMap((arg) => (arg === 'mcp_servers.cowork.tool_timeout_sec=600'
    ? ['mcp_servers.cowork.tool_timeout_sec=86400', '-c', 'mcp_servers.cowork.env.COWORK_MCP_TOOL_TIMEOUT="86400"'] : [arg]));
  return { ...launch, args };
}

/* The folders a Claude Code tab goes without, at a go and at a relaunch:
   each declined repository's worktree but the one it works in, and each
   declined extra folder. */
function leftOff(launch: TrustLaunch): string[] {
  if (isCodex(launch)) return [];
  const answers = cellAnswers(cellOf(launch));
  const repositories = answers.declined_resources.filter((repository) => repository !== WORKING_REPOSITORY).map(worktree);
  return [...repositories, ...answers.declined_folders];
}

/* The roots a Claude Code launch records trust for, at the go and at a
   relaunch alike, whose answer names each worktree's repository
   (worktree_resources): each trusted repository's main checkout and each
   trusted extra folder, but a folder inside a repository, which gets no
   lasting trust of its own. */
function trustedRoots(launch: TrustLaunch): string[] {
  if (isCodex(launch)) return [];
  const answers = cellAnswers(cellOf(launch));
  return [...answers.trusted_resources.map(checkout), ...answers.trusted_folders.filter((folder) => folder !== INSIDE_FOLDER)];
}

describe.skipIf(!sidecar)('Claude Code folder trust, both ways', () => {
  let head: TrustLaunches;
  beforeAll(async () => { head = await captureTrustLaunches('head', await sidecarRelaunchDirs(sidecar!)); }, 600_000);
  const pairs = () => base.launches.map((before, at) => ({ before, after: head.launches[at] }));
  const named = (cell: string) => {
    const at = base.launches.findIndex((launch) => launch.cell === cell);
    return { before: base.launches[at], after: head.launches[at] };
  };

  it("captures the base with the paired sidecar's base relaunches, in the run's order of cells", async () => {
    expect(base.commit).toBe('b70371c7a');
    expect(base.relaunchDirs).toEqual(await sidecarBaseRelaunchDirs(sidecar!));
    expect(base.launches.map((launch) => launch.cell)).toEqual(TRUST_CELLS.map((cell) => cell.name));
    expect(head.launches.map((launch) => launch.cell)).toEqual(TRUST_CELLS.map((cell) => cell.name));
  });

  it('holds every grid launch at the base, each with all seventeen repositories and both extra folders, no trust written, and every folder asked', () => {
    const grid = base.launches.filter(isGrid);
    expect(grid.map((launch) => [launch.shape, launch.answers])).toEqual(ANSWER_SETS.flatMap((set) => TRUST_SHAPES.map((shape) => [shape, set])));
    for (const launch of grid) {
      expect(launch.result).toBe('launched');
      expect(addDirs(launch.args)).toEqual([...REPOSITORIES.slice(1).map(worktree), ...EXTRA_FOLDERS]);
      expect(launch.trustWrites).toEqual([]);
      expect(launch.trustWait).toBeNull();
      expect(launch.claudeAsks).toEqual(isCodex(launch) ? null : [launch.cwd, ...addDirs(launch.args)]);
    }
  });

  it('launches the grid at the merge base as at the commit the branch first started from', () => {
    expect(firstBase.commit).toBe('683d702c5');
    expect(firstBase.launches).toEqual(base.launches.filter(isGrid).map(({ cell: _cell, trustWait: _wait, claudeAsks: _asks, ...launch }) => launch));
  });

  it('holds every edge cell at the base with no trust written and no wait list, and refuses Start again on a Claude Code tab', () => {
    const all = (launch: TrustLaunch) => [launch.cwd, ...addDirs(launch.args)];
    for (const launch of base.launches.filter((each) => !isGrid(each))) {
      expect(launch.trustWrites, launch.cell).toEqual([]);
      expect(launch.trustWait, launch.cell).toBeNull();
    }
    expect(named('start_again').before).toMatchObject({ result: 'refused: not_found', args: null, row: null, claudeAsks: null });
    expect(named('parent_trusted').before.claudeAsks).toEqual(REPOSITORIES.map(worktree));
    const checkoutTrusted = named('checkout_trusted').before;
    expect(checkoutTrusted.claudeAsks).toEqual(all(checkoutTrusted).filter((folder) => folder !== worktree('repo_03')));
    for (const cell of ['folder_inside_repository', 'library', 'restore_after_change', 'claude_config_dir']) {
      const { before } = named(cell);
      expect(before.result, cell).toBe('launched');
      expect(before.claudeAsks, cell).toEqual(all(before));
    }
  });

  /* The older go in this grid did not ask first. Its restore still starts
     read-only and replaces any saved grants with the same ordered folders
     the base passed one by one. Compare every other argument as before. */
  it('keeps the Codex launch and restores its folders under an explicit read-only sandbox', () => {
    for (const { before, after } of pairs().filter((pair) => isCodex(pair.before))) {
      const args = withoutAddDirs(before.args);
      if (before.shape === 'codex_restore') {
        expect(args[0]).toBe('resume');
        args.splice(1, 0, '--sandbox', 'read-only', '--ask-for-approval', 'on-request',
          '-c', `sandbox_workspace_write.writable_roots=${JSON.stringify(addDirs(before.args))}`);
      }
      expect(after, before.cell).toEqual(withQuestionWait({ ...before, args }));
    }
  });

  it('leaves off a Claude Code tab only the folders the person declined, and changes nothing else in any launch the base starts', () => {
    for (const { before, after } of pairs().filter((pair) => pair.before.result === 'launched' && !isCodex(pair.before))) {
      const dropped = leftOff(before);
      const where = before.cell;
      expect([after.cell, after.result], where).toEqual([before.cell, 'launched']);
      expect(after.cwd, where).toBe(before.cwd);
      expect(addDirs(after.args), where).toEqual(addDirs(before.args).filter((folder) => !dropped.includes(folder)));
      expect(withoutAddDirs(after.args), where).toEqual(withoutAddDirs(isCodex(before) ? withQuestionWait(before).args : before.args));
      expect(after.row?.extra_dirs, where).toEqual(before.row?.extra_dirs.filter((folder) => !dropped.includes(folder)));
      expect(after.rulesExtraDirs, where).toEqual(before.rulesExtraDirs);
    }
  });

  it("records trust only for the roots of folders the person trusted, in the tab's own config file", () => {
    for (const after of head.launches) {
      const roots = trustedRoots(after);
      expect(after.trustWrites, after.cell).toEqual(roots.length === 0 ? [] : [{ configFile: configFileOf(cellOf(after)), roots }]);
    }
  });

  it('names, on each Claude Code spawn, exactly the folders Claude Code is left to ask about, in its order, none of them new', () => {
    for (const { before, after } of pairs().filter((pair) => !isCodex(pair.after))) {
      expect(after.trustWait, after.cell).toEqual(after.claudeAsks);
      if (before.claudeAsks !== null) expect(after.claudeAsks?.filter((folder) => !before.claudeAsks?.includes(folder)), after.cell).toEqual([]);
    }
  });

  it('still names every repository as waiting under a trusted parent folder, and only those', () => {
    const { after } = named('parent_trusted');
    expect(after.trustWait).toEqual(REPOSITORIES.map(worktree));
    expect(after.trustWrites).toEqual([]);
  });

  it("leaves a repository whose main checkout the config file trusts off the wait list, and writes nothing for it", () => {
    const { after } = named('checkout_trusted');
    expect(after.trustWait).toEqual([...REPOSITORIES.filter((repository) => repository !== 'repo_03').map(worktree), ...EXTRA_FOLDERS]);
    expect(after.trustWrites).toEqual([]);
  });

  it('waits on a trusted folder inside a repository with no answer, names the checkout it sits in, and never writes it', () => {
    const { before, after } = named('folder_inside_repository');
    expect(addDirs(before.args)).toContain(INSIDE_FOLDER);
    expect(after.row?.trust_folders?.find((folder) => folder.folder === INSIDE_FOLDER)).toEqual({
      kind: 'extra_folder', target: INSIDE_FOLDER, name: 'docs', folder: INSIDE_FOLDER, library: false, working: false, answerable: false,
      inside: checkout('repo_02'),
    });
    expect(after.trustWrites).toEqual([]);
  });

  it("passes the Project's Library folder at both commits, and waits on it as the Library while the person hasn't answered it", () => {
    const { before, after } = named('library');
    expect(addDirs(before.args).at(-1)).toBe(LIBRARY_FOLDER);
    expect(addDirs(after.args).at(-1)).toBe(LIBRARY_FOLDER);
    expect(after.row?.trust_folders).toEqual([{
      kind: 'extra_folder', target: LIBRARY_FOLDER, name: 'library', folder: LIBRARY_FOLDER, library: true, working: false, answerable: true,
    }]);
    expect(after.trustWrites.flatMap((write) => write.roots)).not.toContain(LIBRARY_FOLDER);
  });

  it("starts a Claude Code tab again after the person answers, on a fresh session with the go's start line and the new answers' trust", () => {
    const { after } = named('start_again');
    expect(after.result).toBe('launched');
    expect(after.args).toContain('--session-id');
    expect(after.args).not.toContain('--resume');
    expect(after.args?.slice(-2)).toEqual(['--', START_LINE]);
    expect(addDirs(after.args)).toEqual([...REPOSITORIES.slice(1).map(worktree), ...EXTRA_FOLDERS]);
    expect(after.trustWrites).toEqual([{ configFile: '<root>/home/.claude.json', roots: [...REPOSITORIES.map(checkout), ...EXTRA_FOLDERS] }]);
    expect(after.trustWait).toEqual([]);
  });

  it('restores without a worktree the person declined since the go, and leaves nothing to ask', () => {
    const { before, after } = named('restore_after_change');
    expect(addDirs(before.args)).toContain(worktree('repo_05'));
    expect(addDirs(after.args)).not.toContain(worktree('repo_05'));
    expect(after.trustWait).toEqual([]);
  });

  it("writes trust into the config file the login shell's CLAUDE_CONFIG_DIR names", () => {
    const { after } = named('claude_config_dir');
    expect(after.row?.claude_config_dir).toBe('<root>/claude-config');
    expect(after.trustWrites.map((write) => write.configFile)).toEqual(['<root>/claude-config/.claude.json']);
  });

  /* The Claude Code launches in numbers: the base starts 18 of the 19, all
     but Start again. Of the 326 folders those 18 name (216 in the grid's
     12), the head leaves off the 13 the person declined where the tab can go
     without them (12 in the grid), and no other. The head's 19 launches
     write 179 roots (104 in the grid), a grid restore the same roots as its
     go. Of the 341 folders Claude Code asks about at the base (228 in the
     grid), 168 are left at the head (112 in the grid). */
  it('drops 13 of 326 folders, every one of them declined, writes 179 roots, every one of them trusted, and leaves 168 of 341 asks', () => {
    const started = pairs().filter(({ before }) => before.result === 'launched' && !isCodex(before));
    const namedFolders = started.reduce((sum, { before }) => sum + addDirs(before.args).length, 0);
    const dropped = started.reduce((sum, { before, after }) => sum + addDirs(before.args).length - addDirs(after.args).length, 0);
    const roots = head.launches.reduce((sum, launch) => sum + launch.trustWrites.reduce((count, write) => count + write.roots.length, 0), 0);
    const asked = (launches: readonly TrustLaunch[]) => launches.reduce((sum, launch) => sum + (launch.claudeAsks?.length ?? 0), 0);
    expect({ started: started.length, named: namedFolders, dropped, roots, asksBefore: asked(base.launches), asksAfter: asked(head.launches) })
      .toEqual({ started: 18, named: 326, dropped: 13, roots: 179, asksBefore: 341, asksAfter: 168 });
  });
});
