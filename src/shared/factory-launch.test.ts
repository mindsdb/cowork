import { describe, expect, it } from 'vitest';
import { isHeldRefusal, type LaunchRefusal } from './factory-launch';

/* The coordinator's panel and ProposalStart both freeze their picks on a held
   refusal and launch the same ask again on the next click. */
describe('a held launch refusal', () => {
  it.each<LaunchRefusal>([
    { code: 'setup_failed', output: 'npm ci failed', timedOut: false },
    { code: 'row_pending', sessionId: 's1' },
    { code: 'anton_start_unconfirmed' },
    { code: 'checks', checks: [{ code: 'cli_missing', level: 'refusal' }] },
  ])('holds the go after $code', refusal => {
    expect(isHeldRefusal(refusal)).toBe(true);
  });

  it.each<LaunchRefusal>([
    { code: 'not_main_frame' },
    { code: 'launch_running' },
    { code: 'go_refused', go: 'go_used' },
    { code: 'go_refused', go: 'coordinator_running' },
    { code: 'go_unanswered' },
    { code: 'launch_failed', reason: 'spawn_failed' },
    { code: 'extra_folder_unavailable', folder: '/Users/me/notes' },
  ])('lets the next click start afresh after $code', refusal => {
    expect(isHeldRefusal(refusal)).toBe(false);
  });
});
