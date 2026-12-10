import { describe, expect, it } from 'vitest';
import { scheduleStatus } from './scheduleStatus';

const now = Date.parse('2026-10-14T09:00:00Z');
const past = '2026-10-14T08:00:00Z';
const future = '2026-10-14T10:00:00Z';
const failed = (outcome) => ({ status: 'failed', outcome });

describe('scheduleStatus', () => {
  it.each([
    ['active recurring', { state: 'active', cadence: 'daily' }, { canPause: true, canResume: false }],
    ['paused recurring', { state: 'paused', cadence: 'daily', nextRunAt: past }, { canPause: false, canResume: true }],
    ['auto-paused recurring', { state: 'auto_paused', cadence: 'daily' }, { canPause: false, canResume: true }],
    ['active one-off', { state: 'active', cadence: 'once', nextRunAt: future }, { canPause: true, canResume: false }],
    ['paused one-off still to come', { state: 'paused', cadence: 'once', nextRunAt: future }, { canPause: false, canResume: true }],
    ['paused one-off past its time', { state: 'paused', cadence: 'once', nextRunAt: past }, { canPause: false, canResume: false }],
    ['auto-paused one-off past its time', { state: 'auto_paused', cadence: 'once', nextRunAt: past }, { canPause: false, canResume: false }],
    ['missed one-off', { state: 'missed', cadence: 'once', nextRunAt: past }, { canPause: false, canResume: false }],
    ['done one-off', { state: 'done', cadence: 'once', nextRunAt: past }, { canPause: false, canResume: false }],
  ])('%s', (_name, task, expected) => {
    expect(scheduleStatus(task, now)).toMatchObject(expected);
  });

  it.each([
    ['no runs', {}, null],
    ['a success', { lastRun: { status: 'success' } }, null],
    ['a run still going', { lastRun: { status: 'running' } }, null],
    ['a stop at a limit', { lastRun: failed('stopped_at_limit') }, 'limit'],
    ['unapproved changes', { lastRun: failed('writes_refused') }, 'approval'],
    ['a failure after acting', { lastRun: failed('failed_during_execution') }, 'partial'],
    ['an interruption', { lastRun: failed('interrupted') }, 'partial'],
    ['an uncertain ending', { lastRun: failed('uncertain') }, 'partial'],
    ['a failure before acting', { lastRun: failed('failed_before_execution') }, 'failed'],
    ['a failure with no outcome', { lastRun: { status: 'failed' } }, 'failed'],
    ['only an error, its run gave the slot back', { lastRun: null, lastError: 'boom' }, 'failed'],
    ['a stale error under a later success', { lastRun: { status: 'success' }, lastError: 'boom' }, null],
  ])('last ending after %s', (_name, fields, expected) => {
    expect(scheduleStatus({ state: 'active', ...fields }, now).lastEnding).toBe(expected);
  });

  it.each([
    [['pause'], { canPause: true, canResume: false }],
    [['resume'], { canPause: false, canResume: true }],
    [[], { canPause: false, canResume: false }],
  ])('follows the actions the server sends: %o', (actions, expected) => {
    // The server's list wins over what the state alone would allow.
    expect(scheduleStatus({ state: 'paused', cadence: 'daily', actions }, now)).toMatchObject(expected);
  });

  it('allows nothing on a task that can never run', () => {
    expect(scheduleStatus({ state: 'disabled', cadence: 'daily' }, now)).toMatchObject({ canPause: false, canResume: false, canRun: false });
    expect(scheduleStatus({ state: 'paused', cadence: 'daily' }, now).canRun).toBe(true);
  });

  it('passes the server state and running flag through', () => {
    expect(scheduleStatus({ state: 'paused', running: 1 }, now)).toMatchObject({ state: 'paused', running: true });
  });
});
