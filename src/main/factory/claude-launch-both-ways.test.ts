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
     (COWORK_SESSION_FOLDER_ENV), so the head's launches add that one key and
     nothing else. */
  it('gives each launch the base’s arguments, environment keys and checks, plus the session folder', async () => {
    const head = await captureClaudeLaunches('head');
    for (const [at, launch] of head.launches.entries()) {
      if (launch.envKeys !== null) expect(launch.envKeys).toContain('COWORK_SESSION_FOLDER');
      const envKeys = launch.envKeys && launch.envKeys.filter((key) => key !== 'COWORK_SESSION_FOLDER');
      expect({ ...launch, envKeys }).toEqual(base.launches[at]);
    }
  });
});
