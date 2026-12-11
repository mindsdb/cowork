import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  EXTRA_FOLDER_SHAPES, EXTRA_FOLDERS, captureExtraFolderLaunches, type ExtraFolderLaunch, type ExtraFolderLaunches,
} from '../../../tests/helpers/extraFoldersBothWays';

/* A Project's extra folders, both ways (tests/helpers/extraFoldersBothWays.ts).
   The base column is the same module's run at e60f7004e, a factory-m0
   commit this branch holds, in the fixture below. That commit's
   sidecar answers carry no extra_folders field. */
const base = JSON.parse(
  readFileSync(join(__dirname, '__fixtures__', 'extra-folders-launches-e60f7004e.json'), 'utf8'),
) as ExtraFolderLaunches;

/* The values of each --add-dir pair, in order. */
function addDirs(args: readonly string[]): string[] {
  return args.flatMap((arg, at) => (arg === '--add-dir' ? [args[at + 1]] : []));
}

/* The base's launch with the two folders added as the change adds them. A
   launch's --add-dir pairs sit right before --no-daemon on a Codex tab, right
   before `--` and the start line on a Claude Code launch, and last on a Claude
   Code relaunch (codex-args.ts, launch-args.ts and resume-args.ts), so the
   folders' pairs go in there, after the worktrees'. cowork.rules names them
   after the worktrees too. The trust step passes no folder, and the hosted tab
   row keeps the worktrees only. */
function withTwoFolders(launch: ExtraFolderLaunch): ExtraFolderLaunch {
  const rules = launch.rules && { ...launch.rules, extraDirs: [...launch.rules.extraDirs, ...EXTRA_FOLDERS] };
  if (launch.args === null || launch.shape === 'codex_trust_step') return { ...launch, rules };
  const args = [...launch.args];
  const daemon = args.indexOf('--no-daemon');
  const startLine = args.indexOf('--');
  const at = daemon !== -1 ? daemon : startLine !== -1 ? startLine : args.length;
  args.splice(at, 0, ...EXTRA_FOLDERS.flatMap((folder) => ['--add-dir', folder]));
  return { ...launch, args, rules };
}

/* Every hosted tab also starts with Claude Code's synchronized output forced,
   so the pty host reads a Claude Code screen only at a frame's end
   (launch-env.ts). The base predates that key, so each head launch is
   compared without it, and each launch with an environment must carry it. */
const SYNC_OUTPUT = 'CLAUDE_CODE_FORCE_SYNC_OUTPUT';

function withoutSyncOutput(launches: readonly ExtraFolderLaunch[]): ExtraFolderLaunch[] {
  return launches.map((launch) => {
    if (launch.envKeys === null) return launch;
    expect(launch.envKeys, launch.shape).toContain(SYNC_OUTPUT);
    return { ...launch, envKeys: launch.envKeys.filter((key) => key !== SYNC_OUTPUT) };
  });
}

describe('a Project’s extra folders, both ways', () => {
  it('holds every shape at the base, each launched from a sidecar that sends no extra_folders', () => {
    expect([base.commit, base.sidecar]).toEqual(['e60f7004e', 'absent']);
    expect(base.launches.map((launch) => [launch.shape, launch.result]))
      .toEqual(EXTRA_FOLDER_SHAPES.map((shape) => [shape, 'launched']));
  });

  it('gives each launch the base’s arguments, row and rules, byte for byte, when the Project lists no folder', async () => {
    const head = await captureExtraFolderLaunches('head', 'none');
    expect(withoutSyncOutput(head.launches)).toEqual(base.launches);
  });

  /* The head's parser reads a missing field as an empty list. */
  it('gives each launch the base’s arguments, row and rules from a sidecar that predates the field', async () => {
    const head = await captureExtraFolderLaunches('head', 'absent');
    expect(withoutSyncOutput(head.launches)).toEqual(base.launches);
  });

  it('adds only the two folders’ --add-dir pairs, after the worktrees’, when the Project lists two', async () => {
    const head = await captureExtraFolderLaunches('head', 'two');
    for (const [at, launch] of withoutSyncOutput(head.launches).entries()) {
      const before = base.launches[at];
      expect(launch).toEqual(withTwoFolders(before));
      if (launch.args === null || before.args === null) continue;
      const added = launch.shape === 'codex_trust_step' ? [] : EXTRA_FOLDERS;
      expect(addDirs(launch.args)).toEqual([...addDirs(before.args), ...added]);
    }
  });
});
