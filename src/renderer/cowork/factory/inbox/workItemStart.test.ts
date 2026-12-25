import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import type { FactoryAsk } from '../asks/types';
import { ask, workItemUuid } from './inboxFixtures';
import { gateOpenAsk, openSkillStop, readDraftStart, requestSignOff, startNextAgent, WorkItemStartFailed } from './workItemStart';

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://127.0.0.1:26866/api/v1' }));

const ID = workItemUuid(12);
const ROUTE = `http://127.0.0.1:26866/api/v1/factory/work-items/${ID}`;
const signal = new AbortController().signal;

function answer(status: number, body: unknown) {
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json(body, { status }));
}

beforeEach(() => { vi.mocked(authFetch).mockReset(); });

describe('startNextAgent', () => {
  it('posts the agent to the next-agent route and answers the ask it opened or found open', async () => {
    answer(201, { ask_id: 'ask-1' });
    expect(await startNextAgent(ID, 'review', true, signal)).toEqual({ kind: 'ask', ask_id: 'ask-1', opened: true });
    const [url, init] = vi.mocked(authFetch).mock.lastCall!;
    expect(url).toBe(ROUTE + '/next-agent');
    expect(init).toMatchObject({ method: 'POST', headers: { 'Content-Type': 'application/json' }, signal });
    expect(JSON.parse(String(init?.body))).toEqual({ flow_agent: 'review' });

    answer(200, { ask_id: 'ask-2' });
    expect(await startNextAgent(ID, 'review', true, signal)).toEqual({ kind: 'ask', ask_id: 'ask-2', opened: false });
  });

  it('sends a note to Debug only with the denied draft opening that the user saw', async () => {
    const denial = { ask_id: 'draft-5', opened_seq: 42, note: 'Recheck the failure.' };
    expect(await startNextAgent(ID, 'debug', false, signal, denial)).toEqual({ kind: 'reconnecting' });
    expect(authFetch).not.toHaveBeenCalled();
    answer(201, { ask_id: 'redo' });
    expect(await startNextAgent(ID, 'debug', true, signal, denial)).toEqual({ kind: 'ask', ask_id: 'redo', opened: true });
    const [url, init] = vi.mocked(authFetch).mock.lastCall!;
    expect(url).toBe(ROUTE + '/next-agent');
    expect(JSON.parse(String(init?.body))).toEqual({ flow_agent: 'debug', denied_draft_pr: denial });
  });

  it('answers the blocking ask on ask_open, and each other refusal by its code', async () => {
    answer(409, { error: 'ask_open', ask_id: 'ask-9' });
    expect(await startNextAgent(ID, 'review', true, signal)).toEqual({ kind: 'ask_open', ask_id: 'ask-9' });
    for (const code of ['not_open', 'go_pending', 'agent_running', 'wrong_agent', 'redo_session_unavailable', 'sign_off_required',
      'draft_pr_due', 'linear_ticket_due', 'skill_stop_due'] as const) {
      answer(409, { error: code });
      expect(await startNextAgent(ID, 'build', true, signal)).toEqual({ kind: 'refused', code });
    }
    answer(422, { error: 'invalid_agent' });
    expect(await startNextAgent(ID, 'coordinator', true, signal)).toEqual({ kind: 'refused', code: 'invalid_agent' });
    answer(404, { detail: 'work_item_not_found' });
    expect(await startNextAgent(ID, 'review', true, signal)).toEqual({ kind: 'refused', code: 'work_item_not_found' });
  });

  /* open_next_agent passes on the gate's HandoffError codes as 409s and the
     ended card's AskError reasons with their own statuses. */
  it("answers other for a code the route passes on from the gate or the ended card", async () => {
    answer(409, { error: 'go_changed' });
    expect(await startNextAgent(ID, 'review', true, signal)).toEqual({ kind: 'refused', code: 'other' });
    answer(422, { error: 'invalid_argument' });
    expect(await startNextAgent(ID, 'review', true, signal)).toEqual({ kind: 'refused', code: 'other' });
  });

  it('posts nothing while the stream is down, and says it waits for Cowork to reconnect', async () => {
    expect(await startNextAgent(ID, 'review', false, signal)).toEqual({ kind: 'reconnecting' });
    expect(authFetch).not.toHaveBeenCalled();
  });

  it.each([
    ['an ask_open with no ask', 409, { error: 'ask_open' }],
    ['a 422 of a 409 code', 422, { error: 'not_open' }],
    ['a 409 of the 422 code', 409, { error: 'invalid_agent' }],
    ["the framework's 422 for a body off the contract", 422, { detail: [{ type: 'extra_forbidden', loc: ['body', 'x'] }] }],
    ['a code on a status no refusal takes', 400, { error: 'busy' }],
    ['an empty code', 409, { error: '' }],
    ["the gate's refusal shape", 409, { detail: 'not_open' }],
    ['another 404', 404, { detail: 'Not Found' }],
    ['a 201 with no ask', 201, {}],
    ['a server failure', 500, { detail: 'Internal Server Error' }],
  ])('throws on %s', async (_name, status, body) => {
    answer(status, body);
    await expect(startNextAgent(ID, 'review', true, signal)).rejects.toBeInstanceOf(WorkItemStartFailed);
  });

  it('throws on a body that is not JSON', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(new Response('Bad gateway', { status: 502 }));
    await expect(startNextAgent(ID, 'review', true, signal)).rejects.toBeInstanceOf(WorkItemStartFailed);
  });
});

describe('requestSignOff', () => {
  it('posts sign_off to the manual gate and answers the sign-off ask it opened', async () => {
    answer(201, { gate_ask_id: 'gate-1' });
    expect(await requestSignOff(ID, true, signal)).toEqual({ kind: 'ask', ask_id: 'gate-1' });
    const [url, init] = vi.mocked(authFetch).mock.lastCall!;
    expect(url).toBe(ROUTE + '/gate');
    expect(init).toMatchObject({ method: 'POST', signal });
    expect(JSON.parse(String(init?.body))).toEqual({ kind: 'sign_off' });
  });

  it('answers gate_open for the snapshot to settle, and each refusal by its code', async () => {
    answer(409, { detail: 'gate_open' });
    expect(await requestSignOff(ID, true, signal)).toEqual({ kind: 'gate_open' });
    for (const code of ['signed_off', 'not_open', 'wrong_agent', 'skill_stop_due'] as const) {
      answer(409, { detail: code });
      expect(await requestSignOff(ID, true, signal)).toEqual({ kind: 'refused', code });
    }
    answer(422, { detail: 'invalid_argument' });
    expect(await requestSignOff(ID, true, signal)).toEqual({ kind: 'refused', code: 'invalid_argument' });
    answer(404, { detail: 'work_item_not_found' });
    expect(await requestSignOff(ID, true, signal)).toEqual({ kind: 'refused', code: 'work_item_not_found' });
  });

  it('posts nothing while the stream is down, and says it waits for Cowork to reconnect', async () => {
    expect(await requestSignOff(ID, false, signal)).toEqual({ kind: 'reconnecting' });
    expect(authFetch).not.toHaveBeenCalled();
  });

  it.each([
    ['a 409 of the 422 code', 409, { detail: 'invalid_argument' }],
    ['a 422 of a 409 code', 422, { detail: 'gate_open' }],
    ["the next-agent route's refusal shape", 409, { error: 'gate_open' }],
    ['a 201 that names no ask', 201, { ask_id: 'gate-1' }],
    ['a server failure', 500, null],
  ])('throws on %s', async (_name, status, body) => {
    answer(status, body);
    await expect(requestSignOff(ID, true, signal)).rejects.toBeInstanceOf(WorkItemStartFailed);
  });
});

describe('gateOpenAsk', () => {
  const handoff = (kind: 'sign_off' | 'next' | 'plan') => ({ kind, flow_agent: 'build' as const, report_written: false });

  it("finds the current agent's oldest open hand-off ask on the work item", () => {
    const plan = ask('plan', { session_id: 'build-1', work_item_id: ID, kind: 'plan_review', handoff: handoff('plan'), opened_at: '2026-12-04T11:50:00Z' });
    const asks = [
      ask('permission', { session_id: 'build-1', work_item_id: ID, opened_at: '2026-12-04T11:00:00Z' }),
      ask('answered', { session_id: 'build-1', work_item_id: ID, handoff: handoff('sign_off'), state: 'answered', opened_at: '2026-12-04T11:10:00Z' }),
      ask('other-agent', { session_id: 'build-0', work_item_id: ID, handoff: handoff('next'), opened_at: '2026-12-04T11:20:00Z' }),
      ask('other-item', { session_id: 'build-1', work_item_id: workItemUuid(13), handoff: handoff('next'), opened_at: '2026-12-04T11:30:00Z' }),
      ask('sign-off', { session_id: 'build-1', work_item_id: ID, kind: 'sign_off', handoff: handoff('sign_off'), opened_at: '2026-12-04T11:55:00Z' }),
      plan,
    ];
    expect(gateOpenAsk(asks, ID, 'build-1')).toBe(plan);
  });

  it('finds none while a recorded go waits for its tab, which leaves no open hand-off ask', () => {
    expect(gateOpenAsk([ask('permission', { session_id: 'build-1', work_item_id: ID })], ID, 'build-1')).toBeUndefined();
  });
});

describe('openSkillStop', () => {
  const stop = (id: string, fields: Partial<FactoryAsk> = {}) => ask(id, { session_id: 'build-1', work_item_id: ID, kind: 'skill_stop',
    skill_step_id: 'ux', opened_at: '2026-12-04T11:30:00Z', ...fields });

  it("finds the current agent's open stop on the work item, and the newest while one replaces another", () => {
    const old = stop('old');
    const revised = stop('revised', { opened_at: '2026-12-04T11:40:00Z' });
    const asks = [
      ask('permission', { session_id: 'build-1', work_item_id: ID, opened_at: '2026-12-04T11:50:00Z' }),
      stop('other-agent', { session_id: 'build-0', opened_at: '2026-12-04T11:55:00Z' }),
      stop('other-item', { work_item_id: workItemUuid(13), opened_at: '2026-12-04T11:55:00Z' }),
      revised, old,
    ];
    expect(openSkillStop(asks, ID, 'build-1')).toBe(revised);
    expect(openSkillStop([old], ID, 'build-1')).toBe(old);
  });

  it('finds none before the agent reports the step, and none once the user approved it', () => {
    expect(openSkillStop([ask('permission', { session_id: 'build-1', work_item_id: ID })], ID, 'build-1')).toBeUndefined();
    expect(openSkillStop([stop('approved', { state: 'answered', decision: 'continue_step' })], ID, 'build-1')).toBeUndefined();
  });
});

describe('readDraftStart', () => {
  const opening = {
    work_item_id: ID, ask_id: 'first-1', opened_seq: 4, original_opening: true, work_kind: 'general', flow_agent: 'start_work',
    pick: { model: null, effort: null, ultracode: false }, session_id: null,
  };

  it("reads the work item's first-start ask and says what its Start does", async () => {
    answer(200, { ...opening, state: 'open' });
    expect(await readDraftStart(ID, signal)).toEqual({ kind: 'ask', ask_id: 'first-1' });
    expect(vi.mocked(authFetch).mock.lastCall![0]).toBe(ROUTE + '/first-start');

    answer(200, { ...opening, state: 'approved' });
    expect(await readDraftStart(ID, signal)).toEqual({ kind: 'approved', opening: { ...opening, state: 'approved' } });

    const used = { ...opening, state: 'used', session_id: 'start-1' };
    answer(200, used);
    expect(await readDraftStart(ID, signal)).toEqual({ kind: 'used', opening: used });

    answer(404, { detail: 'first_start_not_found' });
    expect(await readDraftStart(ID, signal)).toEqual({ kind: 'none' });
  });

  it('rejects a first-start record off the contract, as readFirstStart does', async () => {
    answer(200, { ...opening, state: 'used' });
    await expect(readDraftStart(ID, signal)).rejects.toThrow();
  });
});
