import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { CLAUDE_LAUNCH_SHAPES, captureClaudeLaunches, type ClaudeLaunchesCapture } from '../../../tests/helpers/claudeLaunchBothWays';

/* Six Claude Code launches, both ways (tests/helpers/claudeLaunchBothWays.ts).
   The base column is the same module's run at 3cb4130c, the base the Codex
   tab's launch paths branched from, in the fixture below. */
describe('six Claude Code launches, both ways', () => {
  /* Captured by captureClaudeLaunches() in an export of that commit (git
     archive), with the helper copied in. */
  const base = JSON.parse(readFileSync(join(__dirname, '__fixtures__', 'claude-launches-3cb4130c.json'), 'utf8')) as ClaudeLaunchesCapture;

  it('holds every shape at the base, five launched and one refused on its version checks', () => {
    expect(base.commit).toBe('3cb4130c');
    expect(base.launches.map((launch) => [launch.shape, launch.result]))
      .toEqual(CLAUDE_LAUNCH_SHAPES.map((shape) => [shape, shape === 'old_claude_code' ? 'checks' : 'launched']));
  });

  /* ENG-4793 names the session folder in every Claude Code tab
     (COWORK_SESSION_FOLDER_ENV), and ENG-5311 turns off Claude Code's
     alternate screen so the tab's buffer keeps its lines. The tab also
     forces Claude Code's synchronized output, so the pty host reads its
     screen only at a frame's end (launch-env.ts). So the head's launches
     add those three keys and nothing else. */
  it('gives each launch the base’s arguments, environment keys and checks, plus the session folder, the alternate-screen switch and synchronized output', async () => {
    const head = await captureClaudeLaunches('head');
    for (const [at, launch] of head.launches.entries()) {
      const added = ['COWORK_SESSION_FOLDER', 'CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN', 'CLAUDE_CODE_FORCE_SYNC_OUTPUT'];
      if (launch.envKeys !== null) expect(launch.envKeys).toEqual(expect.arrayContaining(added));
      const envKeys = launch.envKeys && launch.envKeys.filter((key) => !added.includes(key));
      expect({ ...launch, envKeys }).toEqual(base.launches[at]);
    }
  });
});
