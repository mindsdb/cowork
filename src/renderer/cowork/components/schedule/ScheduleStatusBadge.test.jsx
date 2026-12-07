import { describe, expect, it } from 'vitest';
import { scheduleStatusBadge } from './ScheduleStatusBadge';

const failedRun = { status: 'failed', outcome: 'failed_during_execution', error: 'boom' };

describe('scheduleStatusBadge', () => {
  it.each([
    [{ running: true, state: 'active' }, { label: 'Running', variant: 'accent' }],
    [{ running: true, state: 'paused' }, { label: 'Paused · finishing run', variant: 'accent' }],
    [{ running: false, state: 'paused' }, { label: 'Paused', variant: 'muted' }],
    [{ running: false, state: 'auto_paused', lastRun: failedRun }, { label: 'Auto-paused', variant: 'danger' }],
    [{ running: false, state: 'missed', cadence: 'once' }, { label: 'Missed', variant: 'warning' }],
    [{ running: false, state: 'disabled', lastRun: failedRun }, { label: 'Can’t run', variant: 'danger' }],
    [{ running: false, state: 'active', lastRun: failedRun }, { label: 'Last failed', variant: 'danger' }],
    [
      { running: false, state: 'active', lastRun: { status: 'failed', outcome: 'stopped_at_limit', error: 'limit' } },
      { label: 'Stopped at a limit', variant: 'warning' },
    ],
    [
      { running: false, state: 'active', lastRun: { status: 'failed', outcome: 'writes_refused', error: 'approval' } },
      { label: 'Needs approval', variant: 'warning' },
    ],
    // A one-off is disabled by its own run; its failure still shows.
    [{ running: false, state: 'done', cadence: 'once', lastRun: failedRun }, { label: 'Last failed', variant: 'danger' }],
    [{ running: false, state: 'done', cadence: 'once', lastRun: { status: 'success' } }, { label: 'Done', variant: 'muted' }],
    [{ running: false, state: 'active', lastRun: { status: 'success' }, lastError: null }, { label: 'Active', variant: 'success' }],
  ])('maps task state %o to %o', (task, expected) => {
    expect(scheduleStatusBadge(task)).toEqual(expected);
  });

  it('shows a failure whose run gave its slot back, so there is no last run', () => {
    expect(scheduleStatusBadge({ state: 'active', lastRun: null, lastError: 'failed' }))
      .toEqual({ label: 'Last failed', variant: 'danger' });
  });

  it('uses the caller label for a failed run', () => {
    expect(scheduleStatusBadge({ state: 'active', lastRun: failedRun }, 'Last run failed').label).toBe('Last run failed');
  });
});
