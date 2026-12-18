import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ask } from '../inbox/inboxFixtures';
import {
  dropSignOffStart, forgetSignOffStarts, requestSignOffStart, SIGN_OFF_START_MAX_AGE_MS, signOffStartFor, useSignOffStart,
  type SignOffStartRequest,
} from './signOffStarts';
import type { AskProposal, FactoryAsk } from './types';

afterEach(() => { forgetSignOffStarts(); vi.useRealTimers(); });

const WORK_ITEM = '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f';
const SUBJECT = 'sess-start-work';

/* The click on "Start build" on Start work's sign-off. */
const REQUEST: SignOffStartRequest = {
  ask_id: 'sign-1', project_id: 'p1', work_item_id: WORK_ITEM, session_id: SUBJECT, next_agent: 'build',
  pick: { model: 'claude-opus-5-5', effort: 'max', ultracode: false },
};

const proposal: AskProposal = {
  flow_agent: 'build', work_kind: 'feature', harness: 'claude_code', launch_mode: null, model: 'claude-sonnet-5-5', effort: 'high',
  ultracode: true, start_line: 'Build the export.', proposed_by_session_id: null, proposed_by_name: null,
};

/* The next-agent ask the sign-off's Sign off opens: same project, work item
   and subject session (open_next_in_transaction's `_open`). */
function opened(fields: Partial<FactoryAsk> = {}): FactoryAsk {
  return ask('next', {
    kind: 'next_agent', session_id: SUBJECT, work_item_id: WORK_ITEM, opened_seq: 12, proposal,
    handoff: { kind: 'next', flow_agent: 'start_work', report_written: true }, ...fields,
  });
}

describe('the start a sign-off click asked for', () => {
  it('belongs to the next-agent ask its Sign off opened, for the agent the button named, with its pick', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
    requestSignOffStart(REQUEST);
    expect(signOffStartFor(opened())).toEqual({ ...REQUEST, asked_at: 1_000_000 });
  });

  it("belongs to no other subject's ask, and still waits for its own one", () => {
    requestSignOffStart(REQUEST);
    const others = [
      opened({ work_item_id: '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23' }),
      opened({ session_id: 'sess-other' }),
      opened({ project_id: 'p2' }),
      opened({ state: 'answered' }),
      opened({ kind: 'sign_off', handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: true } }),
      opened({ handoff: { kind: 'ended', flow_agent: 'start_work', report_written: true } }),
    ];
    expect(others.map(signOffStartFor)).toEqual(others.map(() => null));
    expect(signOffStartFor(opened())?.ask_id).toBe('sign-1');
  });

  it.each([
    ['proposes another agent than the button named', opened({ proposal: { ...proposal, flow_agent: 'debug' } })],
    ["is a Send back's redo that starts", opened({ handoff: { kind: 'next', flow_agent: 'start_work', report_written: true, sent_back: 'starts' } })],
    ["is a Send back's redo that waits", opened({ handoff: { kind: 'next', flow_agent: 'start_work', report_written: true, sent_back: 'waits' } })],
  ])('drops the start when its own hand-off opens an ask that %s, so no later ask starts by it', (_case, row) => {
    requestSignOffStart(REQUEST);
    expect(signOffStartFor(row)).toBeNull();
    expect(signOffStartFor(opened())).toBeNull();
  });

  it('matches until the bound and never after it, and drops a start past the bound', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
    requestSignOffStart(REQUEST);
    vi.setSystemTime(1_000_000 + SIGN_OFF_START_MAX_AGE_MS);
    expect(signOffStartFor(opened())).not.toBeNull();
    vi.setSystemTime(1_000_000 + SIGN_OFF_START_MAX_AGE_MS + 1);
    expect(signOffStartFor(opened())).toBeNull();
    /* The clock can't bring it back. */
    vi.setSystemTime(1_000_000);
    expect(signOffStartFor(opened())).toBeNull();
  });

  it('starts nothing once the button dropped it, as after a Sign off that failed', () => {
    requestSignOffStart(REQUEST);
    dropSignOffStart('sign-1');
    expect(signOffStartFor(opened())).toBeNull();
  });

  it('serves every copy of the sign-off card the same record, and clears each when it is dropped', () => {
    const first = renderHook(() => useSignOffStart('sign-1'));
    const second = renderHook(() => useSignOffStart('sign-1'));
    const other = renderHook(() => useSignOffStart('sign-2'));
    act(() => { requestSignOffStart(REQUEST); });
    expect(first.result.current?.next_agent).toBe('build');
    expect(second.result.current).toBe(first.result.current);
    expect(other.result.current).toBeNull();
    /* The sender found another agent's ask on the same hand-off. */
    act(() => { signOffStartFor(opened({ proposal: { ...proposal, flow_agent: 'debug' } })); });
    expect([first.result.current, second.result.current]).toEqual([null, null]);
  });
});
