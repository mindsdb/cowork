import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ResumeTarget } from '../../shared/factory-resume';
import { FACTORY_SIGNED_IN_HEADER } from '../../shared/server-launch';
import type { StopConnection } from './agent-stop';
import { deliverNonterminalResume } from './resume-nonterminal';

const sessionId = '07edfa18-7f41-4ffc-b55d-02c55e59cacf';
const project = '7020adcf-e361-471e-8adc-c421af84c295';
const connection: StopConnection = { origin: 'http://127.0.0.1:26866', headers: {
  Authorization: 'Bearer example', 'X-Cowork-Window-Proof': 'window' }, generation: '1', current: () => true };
const target: ResumeTarget = {
  session_id: sessionId, project_id: project, flow_agent: 'build', work_item_id: 'retry', name: 'Build',
  harness: 'codex_engine', state: 'stopped', launch_seq: 1, turn_seq: 2, hook_ready: false, harness_session_id: null,
  stopped_at: '2026-12-09T20:00:00Z', pid: null, launch_mode: null, conversation_empty: false, note: null, input: 'continue',
};
const coding = () => Response.json({ id: sessionId, project_id: project, factory_owned: true });
const chat = () => Response.json({ id: sessionId, projectId: project, model: 'test-model', reasoningEffort: 'high' });

afterEach(() => vi.unstubAllGlobals());

describe('resuming the agent in its existing conversation', () => {
  it('takes the ordinary Code turn route with window proof and respects a deleted-thread refusal', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValueOnce(coding()).mockResolvedValueOnce(new Response(null, { status: 409 }))
      .mockResolvedValueOnce(coding()).mockResolvedValueOnce(Response.json({ id: sessionId }));
    vi.stubGlobal('fetch', send);
    expect(await deliverNonterminalResume(connection, target)).toBeNull();
    expect(await deliverNonterminalResume(connection, { ...target, input: 'Continue from your resume card.' })).toEqual({});
    expect(send.mock.calls[3][0]).toBe(connection.origin + '/api/v1/coding/sessions/' + sessionId + '/turns');
    expect(send.mock.calls[3][1]).toMatchObject({ method: 'POST', headers: { ...connection.headers, [FACTORY_SIGNED_IN_HEADER]: '1' },
      body: JSON.stringify({ prompt: 'Continue from your resume card.', attachments: [], factory_input: { spans: [] } }) });
  });

  it('preserves the Anton chat picks and leaves the turn running when the preview stops reading', async () => {
    const cancelled = vi.fn();
    const runId = '0e02b340-ac5e-41fd-a96c-5e12c64dd4aa';
    const payload = { type: 'response.created', conversation_id: sessionId, run_id: runId, response: { id: 'different-id' } };
    const encode = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encode.encode(': keep-alive\r\n\r\nevent: response.created\r\n'));
        controller.enqueue(encode.encode('data: ' + JSON.stringify(payload) + '\r'));
        controller.enqueue(encode.encode('\n\r\n'));
      },
      cancel: cancelled,
    });
    const send = vi.fn<typeof fetch>().mockResolvedValueOnce(chat()).mockResolvedValueOnce(new Response(stream,
      { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } }));
    vi.stubGlobal('fetch', send);
    expect(await deliverNonterminalResume(connection, { ...target, harness: 'anton' })).toEqual({ nativeTurnId: runId });
    expect(send.mock.calls[0][0]).toBe(connection.origin + '/api/v1/conversations/' + sessionId);
    expect(send.mock.calls[1][0]).toBe(connection.origin + '/api/v1/responses/');
    expect(JSON.parse(String(send.mock.calls[1][1]?.body))).toEqual({ conversation: sessionId, harness: 'anton', input: 'continue',
      model: 'test-model', reasoning_effort: 'high', browser: 'off', stream: true, cancel_on_disconnect: false });
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it.each([
    ['codex_engine', { id: sessionId, project_id: project, factory_owned: false }],
    ['codex_engine', { id: sessionId, project_id: 'other', factory_owned: true }],
    ['anton', { id: 'other', projectId: project, model: null, reasoningEffort: null }],
    ['anton', { id: sessionId, projectId: 'other', model: null, reasoningEffort: null }],
  ] as const)('refuses a different %s conversation before sending', async (harness, stored) => {
    const send = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(stored));
    vi.stubGlobal('fetch', send);
    expect(await deliverNonterminalResume(connection, { ...target, harness })).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each([
    { type: 'response.created', conversation_id: 'other', run_id: 'not-ours' },
    { type: 'response.created', conversation_id: sessionId, response: { id: 'not-the-run' } },
    { type: 'response.completed', conversation_id: sessionId, run_id: 'too-late' },
  ])('does not assign another conversation, response id or terminal frame as the native run: %j', async event => {
    const response = new Response('data: ' + JSON.stringify(event) + '\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValueOnce(chat()).mockResolvedValueOnce(response));
    expect(await deliverNonterminalResume(connection, { ...target, harness: 'anton' })).toEqual({ uncertain: true });
  });

  it('treats lost POST responses as indeterminate without resubmitting or polling another active turn', async () => {
    const send = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error('read failed'))
      .mockResolvedValueOnce(coding()).mockRejectedValueOnce(new Error('lost acknowledgement'));
    vi.stubGlobal('fetch', send);
    expect(await deliverNonterminalResume(connection, target)).toBeNull();
    expect(await deliverNonterminalResume(connection, target)).toEqual({ uncertain: true });
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('keeps a missing chat missing and sends nothing after a store switch during a read', async () => {
    let current = true;
    const send = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockImplementationOnce(async () => { current = false; return chat(); });
    vi.stubGlobal('fetch', send);
    const changed = { ...connection, current: () => current };
    expect(await deliverNonterminalResume(changed, { ...target, harness: 'anton' })).toBeNull();
    expect(await deliverNonterminalResume(changed, { ...target, harness: 'anton' })).toBeNull();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('refuses a terminal, an ended agent, an old store and any free-form input', async () => {
    const send = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', send);
    expect(await deliverNonterminalResume(connection, { ...target, harness: 'codex_tab' })).toBeNull();
    expect(await deliverNonterminalResume(connection, { ...target, state: 'done' })).toBeNull();
    expect(await deliverNonterminalResume({ ...connection, current: () => false }, target)).toBeNull();
    // @ts-expect-error a malformed sidecar response still cannot supply prompt text.
    expect(await deliverNonterminalResume(connection, { ...target, input: 'arbitrary' })).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });
});
