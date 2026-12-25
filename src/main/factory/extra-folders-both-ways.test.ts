import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  EXTRA_FOLDER_SHAPES, EXTRA_FOLDERS, captureExtraFolderLaunches, type ExtraFolderLaunch, type ExtraFolderLaunches,
} from '../../../tests/helpers/extraFoldersBothWays';

/* A Project's extra folders, both ways (tests/helpers/extraFoldersBothWays.ts).
   The base column is the same module's run at e60f7004e, a factory-m0
   commit this branch holds, in the fixture below. That commit's
   sidecar answers carry no extra_folders field. Later work changes other
   parts of a launch (the trust step's hooks server, a Codex row's
   codex_home), so the base is compared on what the folders can change
   (folderView), and each head run is compared byte for byte with the
   head's own run for a sidecar that sends no field. */
const base = JSON.parse(
  readFileSync(join(__dirname, '__fixtures__', 'extra-folders-launches-e60f7004e.json'), 'utf8'),
) as ExtraFolderLaunches;

/* The start of the `-c` value a Codex tab's folders go in at the head
   (folderArgs() in codex-args.ts). */
const CODEX_ROOTS = 'sandbox_workspace_write.writable_roots=';

/* The folders a launch adds past its working one, in order: each --add-dir
   value, which the base's Codex tabs pass too, then the head's Codex list,
   whose TOML is JSON for these paths. */
function addDirs(args: readonly string[]): string[] {
  return args.flatMap((arg, at) => {
    if (arg === '--add-dir') return [args[at + 1]];
    return arg.startsWith(CODEX_ROOTS) ? JSON.parse(arg.slice(CODEX_ROOTS.length)) as string[] : [];
  });
}

/* A launch with the two folders added as the head adds them. A Codex tab's
   folders are one list, each shape's with its other worktree in it. A Claude
   Code launch's --add-dir pairs sit right before `--` and the start line, and
   last on a relaunch (codex-args.ts, launch-args.ts and resume-args.ts), so
   the folders' pairs go in there, after the worktrees'. cowork.rules names them
   after the worktrees too. The trust step passes no folder, and the hosted tab
   row keeps the worktrees only. */
function withTwoFolders(launch: ExtraFolderLaunch): ExtraFolderLaunch {
  const rules = launch.rules && { ...launch.rules, extraDirs: [...launch.rules.extraDirs, ...EXTRA_FOLDERS] };
  if (launch.args === null || launch.shape === 'codex_trust_step') return { ...launch, rules };
  const args = [...launch.args];
  const roots = args.findIndex((arg) => arg.startsWith(CODEX_ROOTS));
  const startLine = args.indexOf('--');
  if (roots !== -1) args[roots] = CODEX_ROOTS + JSON.stringify([...addDirs([args[roots]]), ...EXTRA_FOLDERS]);
  else args.splice(startLine !== -1 ? startLine : args.length, 0, ...EXTRA_FOLDERS.flatMap((folder) => ['--add-dir', folder]));
  return { ...launch, args, rules };
}

/* What a Project's extra folders can change in a launch: its working
   folder, its added folders, the hosted tab row's folders, and the
   folders cowork.rules names. */
function folderView(launch: ExtraFolderLaunch) {
  const { shape, result, cwd, row, rules } = launch;
  return {
    shape, result, cwd, addDirs: launch.args && addDirs(launch.args),
    row: row && { cwd: row.cwd, worktree: row.worktree, extra_dirs: row.extra_dirs }, rules,
  };
}

describe('a Project’s extra folders, both ways', () => {
  it('holds every shape at the base, each launched from a sidecar that sends no extra_folders', () => {
    expect([base.commit, base.sidecar]).toEqual(['e60f7004e', 'absent']);
    expect(base.launches.map((launch) => [launch.shape, launch.result]))
      .toEqual(EXTRA_FOLDER_SHAPES.map((shape) => [shape, 'launched']));
  });

  it('gives each launch the base’s folders, row folders and rules when the Project lists no folder', async () => {
    const head = await captureExtraFolderLaunches('head', 'none');
    expect(head.launches.map(folderView)).toEqual(base.launches.map(folderView));
  });

  /* The head's parser reads a missing field as an empty list. */
  it('launches from a sidecar that predates the field exactly as from one that lists no folder', async () => {
    const none = await captureExtraFolderLaunches('head', 'none');
    const absent = await captureExtraFolderLaunches('head', 'absent');
    expect(absent.launches).toEqual(none.launches);
    expect(absent.launches.map(folderView)).toEqual(base.launches.map(folderView));
  });

  it('adds only the two folders, after the worktrees’, when the Project lists two', async () => {
    const none = await captureExtraFolderLaunches('head', 'none');
    const head = await captureExtraFolderLaunches('head', 'two');
    for (const [at, launch] of head.launches.entries()) {
      const before = base.launches[at];
      expect(launch).toEqual(withTwoFolders(none.launches[at]));
      expect(folderView(launch)).toEqual(folderView(withTwoFolders(before)));
      if (launch.args === null || before.args === null) continue;
      const added = launch.shape === 'codex_trust_step' ? [] : EXTRA_FOLDERS;
      expect(addDirs(launch.args)).toEqual([...addDirs(before.args), ...added]);
    }
  });
});
