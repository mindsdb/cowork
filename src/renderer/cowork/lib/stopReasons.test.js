import { describe, expect, it } from 'vitest';
import { keepsTurnWithoutText, shownStopReason, stoppedUnfinished } from './stopReasons';

const INTERNAL = ['handback_stuck', 'handback_verifier_failure', 'handback_budget', 'retry_exhausted'];
const SHOWN = ['spend_ceiling', 'round_cap', 'time_limit', 'question_unanswered', 'task_refused', 'partial_refusal', 'content_filter', 'user_stopped'];

describe('shownStopReason', () => {
  it.each(SHOWN)('shows %s', (reason) => {
    expect(shownStopReason(reason)).toBe(reason);
  });

  it.each([...INTERNAL, 'something_new'])('keeps %s internal', (reason) => {
    expect(shownStopReason(reason)).toBeNull();
  });

  it('shows nothing for an answer that finished', () => {
    expect(shownStopReason(null)).toBeNull();
    expect(shownStopReason(undefined)).toBeNull();
  });
});

describe('stoppedUnfinished', () => {
  it.each([...SHOWN, 'handback_stuck', 'handback_budget', 'retry_exhausted'])('%s says the work is not done', (reason) => {
    expect(stoppedUnfinished(reason)).toBe(true);
  });

  it.each(['handback_verifier_failure', 'something_new', null])('%s reads as finished', (reason) => {
    expect(stoppedUnfinished(reason)).toBe(false);
  });
});

describe('keepsTurnWithoutText', () => {
  it.each(SHOWN.filter((r) => r !== 'user_stopped'))('keeps a turn that ended on %s, with or without steps', (reason) => {
    expect(keepsTurnWithoutText(reason, [{}])).toBe(true);
    expect(keepsTurnWithoutText(reason, [])).toBe(true);
  });

  it('keeps a Stop only when some work had run', () => {
    expect(keepsTurnWithoutText('user_stopped', [{}])).toBe(true);
    expect(keepsTurnWithoutText('user_stopped', [])).toBe(false);
  });

  it.each([...INTERNAL, 'something_new', null])('drops a turn that ended on %s', (reason) => {
    expect(keepsTurnWithoutText(reason, [{}])).toBe(false);
  });

  it.each([...INTERNAL, 'something_new', null])('keeps a turn that made an artifact and ended on %s', (reason) => {
    expect(keepsTurnWithoutText(reason, [{}, { badge: 'Artifact' }])).toBe(true);
  });
});
