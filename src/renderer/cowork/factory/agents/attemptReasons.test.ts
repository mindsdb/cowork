import { describe, expect, it } from 'vitest';
import type { FactoryAsk } from '../asks/types';
import { ask, minutesAgo } from '../inbox/inboxFixtures';
import { attemptEnd, reasonsNeedMore } from './attemptReasons';

type Handoff = NonNullable<FactoryAsk['handoff']>;

function handoff(id: string, sessionId: string, seq: number, kind: Handoff['kind'], fields: Partial<FactoryAsk> = {}, extra: Partial<Handoff> = {}): FactoryAsk {
  return ask(id, {
    kind: kind === 'sign_off' ? 'sign_off' : 'next_agent', session_id: sessionId, state: 'answered', opened_seq: seq,
    opened_at: minutesAgo(100 - seq), handoff: { kind, flow_agent: 'build', report_written: true, ...extra }, ...fields,
  });
}

/* Build ran three times on one work item. build-1 ended with no hand-off and
   the user ran it again. Review sent build-2's work back with a note, which
   opened build-3. Review itself signed off earlier, once. */
const history: FactoryAsk[] = [
  handoff('ended-1', 'build-1', 1, 'ended', { decision: 'rerun' }),
  handoff('next-1', 'build-1', 2, 'next', { decision: 'start' }, { redo_of: 'build-1' }),
  handoff('sign-2', 'build-2', 3, 'sign_off', { decision: 'sign_off' }),
  handoff('review-early', 'review-1', 4, 'sign_off', { decision: 'send_back' }, { note: 'An older note.' }),
  handoff('review-early-next', 'review-1', 5, 'next', { decision: 'not_now' }, { redo_of: 'build-0' }),
  handoff('review-sign', 'review-1', 6, 'sign_off', { decision: 'send_back' }, { note: ' Keep the slow tests in their own job. ' }),
  handoff('review-next', 'review-1', 7, 'next', { decision: 'start' }, { redo_of: 'build-2' }),
];

describe('attemptEnd', () => {
  it('reads Sent back with its note for an attempt that a later agent\'s Send back redid', () => {
    expect(attemptEnd('build-2', history, true)).toEqual({ reason: 'sent_back', note: 'Keep the slow tests in their own job.' });
  });

  it('takes the note of the Send back that opened the redo, not of an older one by the same agent', () => {
    expect(attemptEnd('build-0', history, true)).toEqual({ reason: 'sent_back', note: 'An older note.' });
  });

  it('reads Sent back for an agent whose own sign-off was sent back, which redid that agent', () => {
    const startWork = [handoff('sw-sign', 'start-1', 1, 'sign_off', { decision: 'send_back' }, { note: 'Smaller scope.' }),
      handoff('sw-next', 'start-1', 2, 'next', { decision: 'start' }, { redo_of: 'start-1' })];
    expect(attemptEnd('start-1', startWork, true)).toEqual({ reason: 'sent_back', note: 'Smaller scope.' });
    const build = [handoff('b-sign', 'build-7', 1, 'sign_off', { decision: 'send_back' }, { note: 'Split the migration.' }),
      handoff('b-next', 'build-7', 2, 'next', { decision: 'start' }, { redo_of: 'build-7' })];
    expect(attemptEnd('build-7', build, true)).toEqual({ reason: 'sent_back', note: 'Split the migration.' });
  });

  it('reads Run again, not Sent back, for a Review whose own Send back redid Build', () => {
    /* The sidecar keeps the send_back on Review's own sign-off, and the redo's redo_of names Build. */
    expect(attemptEnd('review-1', history, true)).toEqual({ reason: 'run_again', note: null });
    expect(attemptEnd('review-1', history, false)).toEqual({ reason: 'run_again', note: null });
  });

  it('reads No hand-off for an attempt whose ended card the user ran again', () => {
    expect(attemptEnd('build-1', history, true)).toEqual({ reason: 'no_handoff', note: null });
    expect(attemptEnd('build-1', history, false)).toEqual({ reason: 'no_handoff', note: null });
  });

  it('reads Run again for an attempt that signed off and was neither sent back nor ended without a hand-off', () => {
    const ranAgain = [handoff('sign', 'build-5', 1, 'sign_off', { decision: 'sign_off' })];
    expect(attemptEnd('build-5', ranAgain, true)).toEqual({ reason: 'run_again', note: null });
  });

  it('reads No hand-off for an attempt the whole history never names, and nothing while a later page could name it', () => {
    expect(attemptEnd('build-9', history, true)).toEqual({ reason: 'no_handoff', note: null });
    expect(attemptEnd('build-9', history, false)).toBeNull();
  });

  it('ignores an ask with no hand-off, such as a permission ask of the same agent', () => {
    const permission = ask('perm', { session_id: 'build-9', state: 'answered', decision: 'allow_once' });
    expect(attemptEnd('build-9', [permission], false)).toBeNull();
  });
});

describe('reasonsNeedMore', () => {
  it('asks for a later page only while one attempt\'s reason is still unknown', () => {
    expect(reasonsNeedMore(['build-1', 'build-2'], history)).toBe(false);
    expect(reasonsNeedMore(['build-1', 'build-9'], history)).toBe(true);
    expect(reasonsNeedMore([], history)).toBe(false);
  });
});
